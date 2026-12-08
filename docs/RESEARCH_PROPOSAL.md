# DEBATE AI: Collaborative Intelligence Through Adaptive Multi-Agent Debate & Structured Reasoning

**Status:** Finalized Research Proposal & Implementation Blueprint  
**Target Hardware Baseline:** NVIDIA GeForce RTX 2050 (4 GB VRAM) + Optional Hybrid API Models  
**Selected Direction:** Hybrid Debate & Collaboration with Adaptive Agent Selection  
**Primary Objectives:** Accuracy + Computational Efficiency, Reasoning Quality & Logical Correctness, and Hallucination / Factual Error Reduction

---

## 1. Central Research Question & Hypotheses

### Central Research Question
> *Can adaptive agent selection, structured argument criticism, and evidence-gated stopping improve reasoning accuracy and factual verification quality while reducing token consumption, model calls, and latency compared with fixed multi-agent debate and single-agent reasoning?*

### Core Hypotheses
- **H1 (Efficiency via Adaptive Selection):** Dynamically routing problems by domain (mathematical, technical, coding, scientific, subjective) and compute budget reduces total model calls and tokens by 30–50% relative to full fixed-round debate (`E3`), without sacrificing accuracy.
- **H2 (Verification & Hallucination Reduction via Structured Criticism):** Enforcing typed argument schemas (`claim`, `reasoning`, `evidence`, `assumptions`, `limitations`, `confidence`) paired with targeted critic rebuttals lowers unsupported-claim rates compared with single-LLM (`E1`) and unstructured independent ensembles (`E2`).
- **H3 (Early Convergence via Intelligent Stopping):** Monitoring claim convergence, evidence novelty decay, and judge-delta saturation stops unproductive debate rounds early while preserving compute for genuinely contested questions.
- **H4 (Truth vs. Consensus Separation):** An evidence-based judge that penalizes unsupported agreement and explicitly preserves unresolved disagreements improves calibration and avoids groupthink failures common in naive majority-vote debate.

---

## 2. System Architecture & Research Mechanisms

### 2.1 Specialized Agent Roster
| Agent | Role ID | Core Responsibility |
| :--- | :--- | :--- |
| **Agent A — Proposer** | `proposer` | Generates initial structured hypothesis/solution with explicit assumptions. |
| **Agent B — Critic** | `critic` | Identifies logical gaps, edge cases, hidden assumptions, and unsupported jumps. |
| **Agent C — Researcher** | `researcher` | Supplies domain evidence, constraints, empirical facts, and verification checks. |
| **Agent D — Alternative** | `alternative` | Proposes competing paradigms/architectures to prevent premature lock-in. |
| **Agent E — Judge** | `judge` | Scores arguments across 6 verification criteria; flags consensus without evidence. |
| **Agent F — Synthesizer** | `synthesizer` | Produces final conclusion, supporting rationale, confidence, and unresolved disagreements. |

### 2.2 Four Core Research Contributions

#### A. Adaptive Agent Selection (`backend/app/engine/classifier.py`)
1. **Problem Classification:** Classifies queries into `mathematical`, `coding`, `technical`, `scientific`, or `subjective`, alongside estimated difficulty (`low`, `medium`, `high`).
2. **Dynamic Subset Routing:**
   - *Mathematical:* `proposer`, `critic` (verifier), `judge`, `synthesizer` (adds `researcher` on high difficulty).
   - *Technical / Engineering:* `proposer`, `researcher`, `critic`, `alternative`, `judge`, `synthesizer`.
   - *Coding:* `proposer`, `critic` (edge-case/test verifier), `researcher`, `judge`, `synthesizer`.
   - *Scientific (GPQA-style):* `proposer`, `researcher`, `critic`, `alternative`, `judge`, `synthesizer`.
   - *Subjective / Tradeoff:* `proposer`, `alternative`, `critic`, `judge`, `synthesizer`.
3. **Adaptive Policy Learning:** Tracks empirical utility (accuracy gain per token cost) across `(problem_type, agent_subset)` arms using Upper Confidence Bound (UCB1) updates so the router learns which agents add genuine marginal value.

#### B. Structured Argument Representation (`backend/app/schemas.py`)
Every debate contribution adheres to a strict JSON schema:
```json
{
  "claim": "A hybrid CNN-ViT backbone with multi-scale feature pyramid is preferable on RTX 2050.",
  "reasoning": "Convolutional stems capture local edges for small objects while shallow attention models global context within 4 GB VRAM.",
  "evidence": ["FP16 MobileViT/ConvNeXt-Tiny variants fit under 4 GB VRAM at 640x640 input."],
  "assumptions": ["Inference latency target is <= 35 ms/frame on FP16 TensorRT."],
  "limitations": ["Pure ViT backbones suffer quadratic token cost on high-res inputs."],
  "confidence": 0.82
}
```
This enables deterministic diffing across rounds, targeted rebuttal linking (`target_claim_id`), and quantitative novelty/convergence measurement.

#### C. Intelligent Stopping Mechanism (`backend/app/engine/stopping.py`)
Debate terminates when any of four conditions triggers:
1. **Claim Convergence:** Pairwise overlap of normalized active claims/answers exceeds `convergence_threshold` (default `0.85`) and confidence variance is low.
2. **Evidence Saturation (No Novelty):** New non-duplicate evidence/rebuttal ratio falls below `min_novelty_ratio` (default `0.15`).
3. **Diminishing Utility:** Round-over-round judge quality delta is `< min_quality_delta` across consecutive rounds.
4. **Budget Exhaustion:** Max rounds, max tokens, or max model calls reached.

#### D. Evidence-Based Judging & Disagreement Preservation (`backend/app/engine/judge.py`)
Rather than picking the loudest or most agreeable agent, the Judge scores:
1. `factual_correctness`
2. `logical_consistency`
3. `evidence_quality`
4. `counterargument_handling`
5. `uncertainty_calibration`
6. `claim_support_ratio`

**Anti-Groupthink Rule:** Agreement between agents does **not** establish truth. If agents converge on a claim with `evidence == []` or unresolved critic objections, the judge emits a `consensus_without_evidence_warning` and propagates explicit `unresolved_disagreements` to the Synthesizer.

---

## 3. Model Strategy (RTX 2050 + Hybrid API)

Because the local GPU has **4 GB VRAM (NVIDIA GeForce RTX 2050)**, the engine implements a unified `ModelAdapter` supporting three configurable strategies:
1. **`shared_local`:** One 1B–3B instruction-tuned model (e.g., `Qwen/Qwen2.5-1.5B-Instruct` or `Qwen/Qwen2.5-3B-Instruct`) loaded in **4-bit NF4 quantization (`bitsandbytes`)**, executed **sequentially** under an `asyncio.Lock` with tight context caps (`max_input_tokens=1536`, `max_new_tokens=384`) and explicit CUDA cache clearing.
2. **`hybrid` (Recommended):** Local quantized 1.5B–3B model handles rapid `proposer`/`critic` turns while an optional external API model (`OpenAICompatibleAdapter` / `OllamaAdapter`) handles `researcher`/`alternative`/`judge`, injecting genuine cross-model diversity.
3. **`api` / `simulator`:** Full external API models or the deterministic offline `SimulatorAdapter` for reproducible CI tests, UI demonstrations, and ablation verification without GPU/network dependency.

Critically, experiments explicitly record `model_diversity_mode` (`same_model` vs `hybrid` vs `diverse_api`) to evaluate whether role-prompting a single model suffers from correlated failure modes compared to heterogeneous model ensembles.

---

## 4. Experimental Evaluation Matrix (E1–E6)

| ID | Configuration | Agents Active | Structured Schema | Debate Rounds | Adaptive Selection | Intelligent Stopping |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| **E1** | Single LLM | Proposer only | Optional | 0 | No | N/A |
| **E2** | Independent Multi-Agent | Proposer, Researcher, Alternative | Yes | 0 (parallel + synth) | No | N/A |
| **E3** | Fixed-Round Debate | All 6 agents | No (free-form) | Fixed (3) | No | No |
| **E4** | Structured Criticism Debate | All 6 agents | Yes | Fixed (3) | No | No |
| **E5** | Adaptive Agent Selection | Dynamic subset | Yes | Fixed (3) | Yes | No |
| **E6** | **Full Proposed System** | Dynamic subset | Yes | Adaptive (1–4) | Yes | Yes |

### Benchmarks & Metrics
- **Datasets:** GSM8K (multi-step arithmetic), MATH (competition math), GPQA (graduate-level science). Curated offline subsets are bundled under `benchmarks/data/`, with full Hugging Face dataset loading supported.
- **Metrics:**
  - `accuracy` (exact/symbolic/choice match)
  - `reasoning_quality` (composite judge verification score)
  - `unsupported_claim_rate` (proxy for hallucination/ungrounded assertions)
  - `total_tokens`, `model_calls`, `latency_ms`
  - **Budget Frontier:** Accuracy and quality evaluated under tight (`1500` tokens), medium (`4000` tokens), and generous (`8000` tokens) compute budgets.

---

## 5. 12-Week Execution Roadmap

| Weeks | Milestone | Deliverable |
| :---: | :--- | :--- |
| **1–2** | Literature & Baselines | Baseline E1/E2 runners on GSM8K, MATH, GPQA; schema design |
| **3–4** | Structured Agents | Typed argument schema, 4-bit RTX 2050 HF adapter + API adapter |
| **5–6** | Debate & Criticism | LangGraph state machine, rebuttal targeting, FastAPI + WebSocket UI |
| **7–8** | Adaptive Selection & Stopping | Domain classifier, UCB policy learner, convergence/novelty stopper |
| **9–10** | Full Benchmarking | Large-scale runs across GSM8K, MATH, GPQA; same-model vs. hybrid comparison |
| **11** | Ablation & Optimization | E1–E6 compute-budget Pareto curves, VRAM/latency profiling |
| **12** | Paper & Release | Final research paper, reproducible benchmark artifacts, live web demo |
