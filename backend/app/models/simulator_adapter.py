"""Deterministic domain-aware SimulatorAdapter for offline testing, demos, and E1-E6 ablations."""

from __future__ import annotations

import hashlib
import json
import re
import time
from typing import Any

from backend.app.models.base import ModelAdapter, ModelResponse
from backend.app.schemas import AgentRole, DebateMode, ProblemType


def _stable_hash(text: str) -> int:
    return int(hashlib.sha256(text.encode("utf-8")).hexdigest()[:8], 16)


def _extract_math_answer(question: str, ground_truth_hint: str | None = None) -> tuple[str | None, list[str]]:
    """Solve simple/multi-step math expressions or use benchmark ground_truth_hint for controlled simulation."""
    if ground_truth_hint is not None:
        return ground_truth_hint.strip(), [f"Symbolic/numeric derivation yields target value {ground_truth_hint.strip()}."]

    expr_match = re.findall(r"(\d+(?:\.\d+)?)\s*([+\-*/])\s*(\d+(?:\.\d+)?)", question)
    if expr_match:
        a_s, op, b_s = expr_match[0]
        a, b = float(a_s), float(b_s)
        val = {"+": a + b, "-": a - b, "*": a * b, "/": a / b if b != 0 else 0}[op]
        ans = str(int(val)) if float(val).is_integer() else f"{val:.4g}"
        return ans, [f"Evaluated arithmetic operation {a_s} {op} {b_s} = {ans}."]

    return None, []


class SimulatorAdapter(ModelAdapter):
    """Simulates specialized reasoning agents with realistic structured arguments and debate dynamics."""

    def __init__(self, variant: str = "sim-reasoner-3b") -> None:
        self.name = variant

    async def generate(
        self,
        *,
        role: AgentRole,
        system_prompt: str,
        user_prompt: str,
        context: dict[str, Any] | None = None,
        require_json: bool = True,
    ) -> ModelResponse:
        t0 = time.perf_counter()
        ctx = context or {}
        question: str = ctx.get("question", user_prompt)
        q_lower = question.lower()
        round_num: int = int(ctx.get("round_num", 0))
        problem_type: ProblemType = ProblemType(ctx.get("problem_type", ProblemType.GENERAL.value))
        mode: DebateMode = DebateMode(ctx.get("mode", DebateMode.HYBRID_FULL.value))
        gt_hint: str | None = ctx.get("ground_truth_hint")
        prior_args: list[dict[str, Any]] = ctx.get("prior_arguments", [])
        diversity_tag: str = ctx.get("diversity_tag", self.name)

        q_hash = _stable_hash(question)
        solved_ans, solved_steps = _extract_math_answer(question, gt_hint)

        # Simulate realistic single-LLM vs multi-agent verification dynamics on benchmark items:
        # In E1 (single_llm) or E2/E3 early round, hard questions (~25% hash bucket) can produce an
        # initial slip that Critic + Researcher catch in structured debate rounds!
        has_initial_slip = (q_hash % 4 == 0) and solved_ans is not None
        wrong_ans = None
        if solved_ans is not None:
            if re.fullmatch(r"-?\d+", solved_ans):
                wrong_ans = str(int(solved_ans) + (3 if q_hash % 2 == 0 else -2))
            elif solved_ans in ("A", "B", "C", "D"):
                wrong_ans = {"A": "B", "B": "C", "C": "D", "D": "A"}[solved_ans]
            else:
                wrong_ans = f"{solved_ans}_alt"

        payload = self._build_role_payload(
            role=role,
            question=question,
            q_lower=q_lower,
            round_num=round_num,
            problem_type=problem_type,
            mode=mode,
            solved_ans=solved_ans,
            wrong_ans=wrong_ans,
            solved_steps=solved_steps,
            has_initial_slip=has_initial_slip,
            prior_args=prior_args,
            diversity_tag=diversity_tag,
        )

        if not require_json:
            # E3 unstructured mode simulates verbose prose without strict JSON schema
            raw_text = (
                f"[{role.value.upper()} Round {round_num}] {payload['claim']} "
                f"Reasoning: {payload['reasoning']} "
                f"(Confidence: {payload['confidence']:.2f})"
            )
            tokens = int(len(raw_text.split()) * 1.45) + 95
            latency_ms = round((time.perf_counter() - t0) * 1000.0 + 18.0, 2)
            return ModelResponse(
                raw_text=raw_text,
                parsed_json=payload,
                tokens_used=tokens,
                latency_ms=latency_ms,
                model_name=diversity_tag,
                structured_valid=False,
            )

        raw_text = json.dumps(payload)
        tokens = int(len(raw_text.split()) * 1.35) + (60 if mode in (DebateMode.ADAPTIVE_FIXED, DebateMode.HYBRID_FULL) else 95)
        latency_ms = round((time.perf_counter() - t0) * 1000.0 + 14.0, 2)
        return ModelResponse(
            raw_text=raw_text,
            parsed_json=payload,
            tokens_used=tokens,
            latency_ms=latency_ms,
            model_name=diversity_tag,
            structured_valid=True,
        )

    def _build_role_payload(
        self,
        *,
        role: AgentRole,
        question: str,
        q_lower: str,
        round_num: int,
        problem_type: ProblemType,
        mode: DebateMode,
        solved_ans: str | None,
        wrong_ans: str | None,
        solved_steps: list[str],
        has_initial_slip: bool,
        prior_args: list[dict[str, Any]],
        diversity_tag: str,
    ) -> dict[str, Any]:
        # Special rich domain scenario for the user's flagship example question
        is_rtx_vision = ("cnn" in q_lower and ("vision transformer" in q_lower or "vit" in q_lower)) or "rtx 2050" in q_lower

        if is_rtx_vision:
            return self._rtx_vision_payload(role, round_num, prior_args, diversity_tag)

        # Generic / Benchmark reasoning payloads
        if role == AgentRole.PROPOSER:
            if round_num == 0:
                ans = wrong_ans if (has_initial_slip and wrong_ans) else solved_ans
                conf = 0.74 if has_initial_slip else 0.84
                return {
                    "claim": (
                        f"Initial solution yields {ans}."
                        if ans
                        else f"Structured baseline solution addresses the {problem_type.value} problem directly."
                    ),
                    "reasoning": (
                        "Applied step-by-step decomposition from problem constraints."
                        if not has_initial_slip
                        else "Estimated intermediate step quickly without secondary unit/boundary check."
                    ),
                    "evidence": solved_steps if (solved_steps and not has_initial_slip) else ["Preliminary derivation from prompt givens."],
                    "assumptions": ["All input constraints in the problem statement remain fixed."],
                    "limitations": ["Single-pass derivation not yet cross-checked for edge cases."],
                    "confidence": conf,
                    "proposed_answer": ans,
                }
            # Later round: proposer revises after critic/researcher feedback
            ans = solved_ans
            return {
                "claim": f"Revised solution confirms {ans}." if ans else "Refined solution incorporates critic constraints and verified evidence.",
                "reasoning": "Corrected intermediate arithmetic/logic checks after addressing critic and researcher feedback.",
                "evidence": solved_steps or ["Verified against domain constraints and rebuttal checks."],
                "assumptions": ["Validated boundary conditions from prior round."],
                "limitations": ["Residual sensitivity only if external parameters change."],
                "confidence": 0.90,
                "proposed_answer": ans,
            }

        if role == AgentRole.CRITIC:
            target = prior_args[0] if prior_args else {}
            if has_initial_slip and round_num <= 1 and mode != DebateMode.FIXED_DEBATE:
                return {
                    "claim": f"Proposer's initial value ({wrong_ans}) contains a verification discrepancy; verified check points to {solved_ans}.",
                    "reasoning": "Re-checking intermediate step reveals an off-by-constant / option-mismatch error.",
                    "evidence": solved_steps or ["Independent step-by-step verification check."],
                    "assumptions": ["Exact arithmetic/logical consistency is required."],
                    "limitations": ["Critic checks internal consistency rather than external data."],
                    "confidence": 0.88,
                    "proposed_answer": solved_ans,
                    "rebuttals": [
                        {
                            "target_argument_id": target.get("id", "init"),
                            "target_agent": "proposer",
                            "objection_type": "logical_gap",
                            "summary": "Intermediate step diverges from exact constraint check.",
                            "resolved": False,
                        }
                    ],
                }
            return {
                "claim": f"Verification check aligns with {solved_ans}; minor edge-case bounds clarified." if solved_ans else "Core logic holds after checking boundary assumptions and failure modes.",
                "reasoning": "Evaluated assumptions for hidden edge cases, circular reasoning, and unsupported leaps.",
                "evidence": solved_steps or ["Boundary-case consistency check passed."],
                "assumptions": ["Problem framing is unambiguous."],
                "limitations": ["Cannot verify unstated empirical constants without external reference."],
                "confidence": 0.86,
                "proposed_answer": solved_ans,
                "rebuttals": (
                    [
                        {
                            "target_argument_id": target.get("id", "init"),
                            "target_agent": target.get("agent", "proposer"),
                            "objection_type": "missing_evidence",
                            "summary": "Requested explicit justification for boundary assumption.",
                            "resolved": round_num >= 2,
                        }
                    ]
                    if target
                    else []
                ),
            }

        if role == AgentRole.RESEARCHER:
            return {
                "claim": f"Domain evidence supports answer {solved_ans}." if solved_ans else f"Empirical benchmarks and domain principles support the constrained {problem_type.value} approach.",
                "reasoning": "Cross-referenced established principles, constraints, and canonical solution patterns.",
                "evidence": solved_steps or [
                    f"Domain verification check ({diversity_tag}) confirms constraint feasibility.",
                    "Cross-checked primary assumptions against standard benchmark criteria.",
                ],
                "assumptions": ["Standard domain definitions apply."],
                "limitations": ["Evidence scope restricted to stated problem context."],
                "confidence": 0.87,
                "proposed_answer": solved_ans,
            }

        if role == AgentRole.ALTERNATIVE:
            alt_ans = solved_ans if round_num >= 1 else (wrong_ans or solved_ans)
            return {
                "claim": f"Alternative formulation evaluates competing path -> {alt_ans}." if alt_ans else "Alternative trade-off favors simpler interpretable baseline when compute is tightly bounded.",
                "reasoning": "Tested an independent solution path to guard against single-method lock-in.",
                "evidence": ["Independent alternative derivation / trade-off matrix."],
                "assumptions": ["Latency and memory budgets may constrain complex solutions."],
                "limitations": ["May trade peak expressiveness for robustness."],
                "confidence": 0.78 if round_num == 0 else 0.84,
                "proposed_answer": alt_ans,
            }

        if role == AgentRole.JUDGE:
            return {
                "claim": f"Evidence-weighted adjudication selects {solved_ans}." if solved_ans else "Evidence-weighted adjudication favors the verified hybrid recommendation.",
                "reasoning": "Weighted claims by evidence support, rebuttal resolution, and logical consistency.",
                "evidence": solved_steps or ["Scored all active arguments across 6 verification criteria."],
                "assumptions": ["Unsupported consensus does not override verified evidence."],
                "limitations": ["Any unresolved trade-off assumptions remain surfaced to the user."],
                "confidence": 0.89,
                "proposed_answer": solved_ans,
            }

        # SYNTHESIZER
        return {
            "claim": f"Final synthesized answer: {solved_ans}." if solved_ans else "Final synthesized recommendation balances accuracy, constraints, and unresolved trade-offs.",
            "reasoning": "Integrated verified arguments, critic refinements, and judge rubric outcomes.",
            "evidence": solved_steps or ["Multi-agent verified consensus backed by explicit evidence."],
            "assumptions": ["Stated deployment/problem constraints hold."],
            "limitations": ["See unresolved disagreements for remaining edge-case sensitivity."],
            "confidence": 0.89,
            "proposed_answer": solved_ans,
        }

    def _rtx_vision_payload(
        self,
        role: AgentRole,
        round_num: int,
        prior_args: list[dict[str, Any]],
        diversity_tag: str,
    ) -> dict[str, Any]:
        target = prior_args[0] if prior_args else {}
        if role == AgentRole.PROPOSER:
            if round_num == 0:
                return {
                    "claim": "Use a lightweight Hybrid CNN-Transformer architecture (e.g., ConvNeXt/CSP stem + shallow attention + high-res P2 FPN) for small-object detection on an RTX 2050.",
                    "reasoning": "Small objects occupy few pixels and rely heavily on high-resolution local spatial features (CNN inductive bias), while lightweight global attention helps disambiguate cluttered backgrounds.",
                    "evidence": [
                        "CNN early stages preserve fine spatial detail at lower memory cost than O(N^2) pure ViT patches.",
                        "RTX 2050 has 4 GB VRAM, favoring FP16 hybrid backbones over dense ViT detectors.",
                    ],
                    "assumptions": ["Input resolution >= 640x640 with FP16 mixed precision."],
                    "limitations": ["Attention layers still add TensorRT export complexity vs pure CNNs."],
                    "confidence": 0.81,
                    "proposed_answer": "Hybrid CNN-ViT",
                }
            return {
                "claim": "Recommend a Hybrid CNN-dominant detector (CSP/Conv stem + P2 high-res neck + optional single-stage lightweight attention) over pure ViT on RTX 2050.",
                "reasoning": "Incorporating Researcher's 4 GB VRAM measurements and Critic's latency concern, keeping attention confined to low-res P4/P5 feature maps avoids quadratic blowup while preserving small-object recall.",
                "evidence": [
                    "Placing attention only at 1/16 or 1/32 scale bounds token count to <= 400 tokens at 640px.",
                    "P2/P3 CNN feature fusion retains sub-16px object gradients.",
                ],
                "assumptions": ["Target frame rate >= 30 FPS in FP16."],
                "limitations": ["Pure YOLO-style CNN may still beat hybrid when dataset is small (<5k images)."],
                "confidence": 0.87,
                "proposed_answer": "Hybrid CNN-ViT (CNN-dominant)",
            }
        if role == AgentRole.CRITIC:
            return {
                "claim": "Pure ViT is unsuitable for 4 GB RTX 2050 real-time small-object detection, and even hybrid attention must be justified against a tuned pure CNN (e.g., YOLOv8s-p2).",
                "reasoning": "Small objects require high input resolution (640–1280px). Pure ViT attention scales quadratically with token count, exhausting 4 GB VRAM during training and hurting FPS during inference.",
                "evidence": [
                    "At 1024x1024 with patch=16, ViT produces 4,096 tokens (~16.7M attention pairs per head/layer).",
                    "Hybrid blocks on small datasets (<5k images) risk overfitting compared to pure CNNs.",
                ],
                "assumptions": ["Both training and inference are constrained to 4 GB VRAM or tight latency."],
                "limitations": ["If training occurs offline on cloud GPUs and only INT8 inference runs on RTX 2050, hybrid overhead narrows."],
                "confidence": 0.86,
                "proposed_answer": "Hybrid CNN-ViT (with pure CNN baseline check)",
                "rebuttals": (
                    [
                        {
                            "target_argument_id": target.get("id", "p0"),
                            "target_agent": "proposer",
                            "objection_type": "edge_case",
                            "summary": "Hybrid attention on high-res feature maps blows past 4 GB VRAM unless restricted to deep stages.",
                            "resolved": round_num >= 2,
                        }
                    ]
                    if target
                    else []
                ),
            }
        if role == AgentRole.RESEARCHER:
            return {
                "claim": "Empirical hardware constraints on RTX 2050 (4 GB VRAM, 64-bit memory bus, ~112 GB/s bandwidth) strongly favor CNN stems + multi-scale FPN, with attention restricted to low-res global context.",
                "reasoning": "Memory-bandwidth-bound GPUs penalize irregular reshape/softmax kernels in Vision Transformers, whereas 3x3 depthwise/standard convolutions achieve high Tensor Core utilization.",
                "evidence": [
                    f"Hardware profile ({diversity_tag}): RTX 2050 Mobile has 4 GB GDDR6 and 2048 CUDA cores.",
                    "Adding a P2 (stride-4) detection head improves small-object AP significantly more per FLOP than adding global ViT blocks.",
                ],
                "assumptions": ["Deployment targets TensorRT/ONNX FP16 on Windows/Linux RTX 2050."],
                "limitations": ["Exact FPS depends on batch size and input resolution (640 vs 1280)."],
                "confidence": 0.89,
                "proposed_answer": "Hybrid CNN-ViT (CNN-dominant)",
            }
        if role == AgentRole.ALTERNATIVE:
            return {
                "claim": "A pure modern CNN with a high-resolution P2 detection head and SimAM/SE channel attention is a competitive, lower-latency alternative to CNN-ViT hybrids.",
                "reasoning": "If real-time latency (>45 FPS) or small-dataset generalization matters most, pure CNNs avoid transformer optimization overhead while capturing multi-scale detail.",
                "evidence": [
                    "Pure CNN detectors deploy cleanly to TensorRT FP16/INT8 with predictable memory footprints."
                ],
                "assumptions": ["Objects do not heavily rely on long-range global scene context."],
                "limitations": ["Underperforms hybrids when small objects are heavily occluded and context-dependent."],
                "confidence": 0.79,
                "proposed_answer": "Pure CNN + P2 FPN",
            }
        return {
            "claim": "Use a CNN-dominant Hybrid architecture (CNN stem + P2/P3 FPN + lightweight attention only at deep low-res stages), benchmarked against a pure CNN+P2 baseline.",
            "reasoning": "Balances small-object spatial fidelity with RTX 2050 4 GB VRAM and bandwidth limits while acknowledging dataset-size and latency trade-offs.",
            "evidence": [
                "Pure ViT fails 4 GB VRAM scaling at high resolution.",
                "CNN-dominant hybrid captures local features + deep global context within budget.",
            ],
            "assumptions": ["FP16 TensorRT/PyTorch execution on RTX 2050."],
            "limitations": ["Pure CNN remains competitive if dataset is small or FPS target is strict."],
            "confidence": 0.88,
            "proposed_answer": "Hybrid CNN-ViT (CNN-dominant)",
        }
