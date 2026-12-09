"""LangGraph-powered multi-agent debate orchestrator."""

from __future__ import annotations

from datetime import datetime, timezone
import operator
from typing import Annotated, Any, Awaitable, Callable, TypedDict

from langgraph.graph import END, START, StateGraph

from backend.app.config import get_settings
from backend.app.engine.classifier import AdaptiveAgentSelector
from backend.app.engine.judge import EvidenceBasedJudge
from backend.app.engine.prompts import build_agent_prompts
from backend.app.engine.stopping import IntelligentStoppingEvaluator
from backend.app.engine.verifier import extract_answer_from_prose, verify_question_math
from backend.app.models.registry import ModelRegistry
from backend.app.models.simulator_adapter import SimulatorAdapter
from backend.app.schemas import (
    AgentRole,
    AgentSelectionDecision,
    DebateMetrics,
    DebateMode,
    DebateRequest,
    DebateSession,
    JudgeEvaluation,
    RebuttalLink,
    RoundRecord,
    StoppingDecision,
    StructuredArgument,
    SynthesizedAnswer,
)
from backend.app.storage import DebateRepository

EventCallback = Callable[[dict[str, Any]], Awaitable[None]]


class DebateGraphState(TypedDict, total=False):
    session_id: str
    request: DebateRequest
    selection: AgentSelectionDecision
    verification_notes: list[str]
    rounds: Annotated[list[RoundRecord], operator.add]
    current_round_num: int
    tokens_spent: int
    calls_spent: int
    total_latency_ms: float
    stopping: StoppingDecision
    judge_arg: StructuredArgument | None
    synth_arg: StructuredArgument | None
    judge_eval: JudgeEvaluation
    synthesis: SynthesizedAnswer


def _parse_confidence(raw: Any, default: float = 0.72) -> float:
    if raw is None:
        return default
    try:
        if isinstance(raw, str):
            cleaned = raw.strip()
            if cleaned.endswith("%"):
                val = float(cleaned[:-1].strip()) / 100.0
            else:
                val = float(cleaned)
        else:
            val = float(raw)
        if 1.0 < val <= 100.0:
            val /= 100.0
        return round(min(1.0, max(0.0, val)), 4)
    except (TypeError, ValueError):
        return default


def _as_str_list(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        return [raw.strip()] if raw.strip() else []
    if isinstance(raw, list):
        return [str(item).strip() for item in raw if str(item).strip()]
    return [str(raw).strip()]


class DebateOrchestrator:
    """Executes DEBATE AI pipelines via LangGraph with optional live WebSocket streaming."""

    def __init__(self, repo: DebateRepository | None = None) -> None:
        settings = get_settings()
        self.repo = repo or DebateRepository()
        self.selector = AdaptiveAgentSelector(repo=self.repo)
        self.stopper = IntelligentStoppingEvaluator(
            convergence_threshold=settings.convergence_threshold,
            min_novelty_ratio=settings.min_novelty_ratio,
            min_quality_delta=settings.min_quality_delta,
        )
        self.judge = EvidenceBasedJudge()
        self.registry = ModelRegistry()

    async def _invoke_agent(
        self,
        *,
        role: AgentRole,
        request: DebateRequest,
        selection: AgentSelectionDecision,
        round_num: int,
        prior_args: list[StructuredArgument],
        verification_notes: list[str],
        adapters: dict[AgentRole, tuple[Any, str]],
        emit_thinking: Callable[[str], Awaitable[None]] | None = None,
        emit_fallback: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
        fallback_log: list[str] | None = None,
    ) -> StructuredArgument:
        adapter, diversity_tag = adapters[role]
        require_json = request.mode != DebateMode.FIXED_DEBATE

        prior_summary = "\n".join(
            f"- [{a.id}] {a.agent.value} (conf={a.confidence:.2f}): {a.claim} | Evidence: {'; '.join(a.evidence[:2])}"
            for a in prior_args[-6:]
        )

        # Inject automated SymPy/AST verification checks for Researcher, Critic, and Judge
        role_notes = (
            verification_notes
            if role in (AgentRole.RESEARCHER, AgentRole.CRITIC, AgentRole.JUDGE)
            else None
        )

        sys_prompt, user_prompt = build_agent_prompts(
            role=role,
            question=request.question,
            constraints=request.constraints,
            expected_output=request.expected_output,
            prior_summary=prior_summary,
            verification_notes=role_notes,
            require_json=require_json,
        )

        if emit_thinking is not None:
            await emit_thinking(adapter.name)

        ctx_payload = {
            "question": request.question,
            "round_num": round_num,
            "problem_type": selection.problem_type.value,
            "mode": request.mode.value,
            "ground_truth_hint": request.ground_truth_hint,
            "prior_arguments": [a.model_dump() for a in prior_args],
            "diversity_tag": diversity_tag,
            "verification_notes": role_notes or [],
        }

        fallback_reason: str | None = None
        try:
            resp = await adapter.generate(
                role=role,
                system_prompt=sys_prompt,
                user_prompt=user_prompt,
                context=ctx_payload,
                require_json=require_json,
            )
            adapter_fb = getattr(adapter, "last_fallback_reason", None)
            if adapter_fb:
                notice = f"[{role.value.upper()} R{round_num}] {adapter_fb}"
                if fallback_log is not None and notice not in fallback_log:
                    fallback_log.append(notice)
                if emit_fallback is not None:
                    await emit_fallback(
                        {
                            "agent": role.value,
                            "round_num": round_num,
                            "from_model": diversity_tag,
                            "to_model": resp.model_name,
                            "reason": adapter_fb,
                            "message": notice,
                        }
                    )
        except Exception as exc:
            if not request.allow_fallback:
                raise
            fb_adapter = SimulatorAdapter(f"sim-fallback-{role.value}")
            fallback_reason = f"{adapter.name} failed ({str(exc)[:140]}); switched to {fb_adapter.name}"
            notice = f"[{role.value.upper()} R{round_num}] {fallback_reason}"
            if fallback_log is not None and notice not in fallback_log:
                fallback_log.append(notice)
            if emit_fallback is not None:
                await emit_fallback(
                    {
                        "agent": role.value,
                        "round_num": round_num,
                        "from_model": adapter.name,
                        "to_model": fb_adapter.name,
                        "reason": str(exc),
                        "message": notice,
                    }
                )
            resp = await fb_adapter.generate(
                role=role,
                system_prompt=sys_prompt,
                user_prompt=user_prompt,
                context=ctx_payload,
                require_json=require_json,
            )

        parsed = resp.parsed_json or {}
        if not parsed:
            prose_ans, prose_conf = extract_answer_from_prose(resp.raw_text)
            lines = [ln.strip() for ln in resp.raw_text.strip().splitlines() if ln.strip()]
            first_sentence = (lines[0] if lines else resp.raw_text.strip())[:280] or "Prose reasoning output"
            prose_meta: dict[str, Any] = {}
            if fallback_reason:
                prose_meta["fallback_reason"] = fallback_reason
            elif require_json:
                prose_meta["fallback_reason"] = "Structured JSON parsing failed; extracted claim and answer from prose."
                if fallback_log is not None:
                    notice = f"[{role.value.upper()} R{round_num}] JSON->prose extraction fallback used."
                    if notice not in fallback_log:
                        fallback_log.append(notice)
            return StructuredArgument(
                agent=role,
                round_num=round_num,
                claim=first_sentence,
                reasoning=resp.raw_text,
                evidence=list(verification_notes[:2]) if role == AgentRole.RESEARCHER and verification_notes else [],
                assumptions=[],
                limitations=[],
                confidence=prose_conf,
                proposed_answer=prose_ans,
                rebuttals=[],
                model_used=resp.model_name,
                tokens_used=resp.tokens_used,
                latency_ms=resp.latency_ms,
                structured_valid=False,
                metadata=prose_meta,
            )

        raw_rebuttals = parsed.get("rebuttals") or []
        rebuttals: list[RebuttalLink] = []
        for r in raw_rebuttals:
            if isinstance(r, dict) and "summary" in r:
                target_agent_val = r.get("target_agent", "proposer")
                if target_agent_val not in {a.value for a in AgentRole}:
                    target_agent_val = "proposer"
                obj_type = r.get("objection_type", "logical_gap")
                if obj_type not in {
                    "logical_gap",
                    "missing_evidence",
                    "edge_case",
                    "alternative_tradeoff",
                    "factual_error",
                }:
                    obj_type = "logical_gap"
                rebuttals.append(
                    RebuttalLink(
                        target_argument_id=str(r.get("target_argument_id", "init")),
                        target_agent=AgentRole(target_agent_val),
                        objection_type=obj_type,  # type: ignore[arg-type]
                        summary=str(r["summary"]),
                        resolved=bool(r.get("resolved", False)),
                    )
                )

        # Preserve extra structured fields from Judge / Synthesizer (rubric, caveats, unresolved_disagreements)
        metadata: dict[str, Any] = {}
        if fallback_reason:
            metadata["fallback_reason"] = fallback_reason
        for extra_key in (
            "rubric",
            "preferred_agent",
            "consensus_without_evidence_warning",
            "unsupported_claims",
            "unresolved_disagreements",
            "caveats",
        ):
            if extra_key in parsed:
                metadata[extra_key] = parsed[extra_key]

        evidence_list = _as_str_list(parsed.get("evidence"))
        if role == AgentRole.RESEARCHER and verification_notes and require_json:
            for vn in verification_notes[:2]:
                if vn not in evidence_list:
                    evidence_list.append(vn)

        raw_proposed = parsed.get("proposed_answer")
        proposed_answer = str(raw_proposed).strip() if raw_proposed is not None and str(raw_proposed).strip() else None

        return StructuredArgument(
            agent=role,
            round_num=round_num,
            claim=str(parsed.get("claim") or resp.raw_text[:280]),
            reasoning=str(parsed.get("reasoning") or resp.raw_text),
            evidence=evidence_list,
            assumptions=_as_str_list(parsed.get("assumptions")),
            limitations=_as_str_list(parsed.get("limitations")),
            confidence=_parse_confidence(parsed.get("confidence"), 0.72),
            proposed_answer=proposed_answer,
            rebuttals=rebuttals,
            model_used=resp.model_name,
            tokens_used=resp.tokens_used,
            latency_ms=resp.latency_ms,
            structured_valid=resp.structured_valid,
            metadata=metadata,
        )

    def _build_graph(
        self,
        adapters: dict[AgentRole, tuple[Any, str]],
        emit: EventCallback | None = None,
        fallback_log: list[str] | None = None,
        checkpoint: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ):
        async def _emit(event_type: str, data: dict[str, Any]) -> None:
            if emit is not None:
                await emit({"type": event_type, "data": data})

        async def _emit_fallback(payload: dict[str, Any]) -> None:
            await _emit("fallback_notice", payload)

        async def _checkpoint(partial: dict[str, Any]) -> None:
            if checkpoint is not None:
                await checkpoint(partial)

        async def classify_select(state: DebateGraphState) -> dict[str, Any]:
            req = state["request"]
            await _emit("phase_started", {"phase": "classify", "round_num": 0, "label": "Classifying problem & selecting agents"})
            selection = self.selector.select(req.question, req.mode, req.token_budget)
            verification_notes = verify_question_math(req.question)
            await _emit("selection", selection.model_dump())
            if verification_notes:
                await _emit("verification_checks", {"checks": verification_notes})
            out = {
                "selection": selection,
                "verification_notes": verification_notes,
                "current_round_num": 0,
                "tokens_spent": 0,
                "calls_spent": 0,
                "total_latency_ms": 0.0,
            }
            await _checkpoint({"selection": selection})
            return out

        async def independent_reason(state: DebateGraphState) -> dict[str, Any]:
            req = state["request"]
            selection = state["selection"]
            verification_notes = state.get("verification_notes", [])
            debaters = [
                r
                for r in selection.selected_agents
                if r not in (AgentRole.JUDGE, AgentRole.SYNTHESIZER)
            ]

            args: list[StructuredArgument] = []
            tokens = state.get("tokens_spent", 0)
            calls = state.get("calls_spent", 0)
            lat = state.get("total_latency_ms", 0.0)
            r_tokens = 0
            r_lat = 0.0

            await _emit("phase_started", {"phase": "independent", "round_num": 0, "label": "Independent Reasoning Pass (Round 0)"})
            for role in debaters:
                if calls >= req.call_budget or tokens >= req.token_budget:
                    break

                async def _notify_ind(model_name: str, _r: AgentRole = role, _c: int = calls, _t: int = tokens) -> None:
                    await _emit(
                        "agent_thinking",
                        {
                            "agent": _r.value,
                            "round_num": 0,
                            "model_name": model_name,
                            "calls_done": _c,
                            "tokens_done": _t,
                            "token_budget": req.token_budget,
                            "call_budget": req.call_budget,
                        },
                    )

                arg = await self._invoke_agent(
                    role=role,
                    request=req,
                    selection=selection,
                    round_num=0,
                    prior_args=[],
                    verification_notes=verification_notes,
                    adapters=adapters,
                    emit_thinking=_notify_ind,
                    emit_fallback=_emit_fallback,
                    fallback_log=fallback_log,
                )
                args.append(arg)
                tokens += arg.tokens_used
                calls += 1
                lat += arg.latency_ms
                r_tokens += arg.tokens_used
                r_lat += arg.latency_ms
                await _emit("argument", arg.model_dump())

            rnd = RoundRecord(
                round_num=0,
                phase="independent",
                arguments=args,
                round_tokens=r_tokens,
                round_latency_ms=round(r_lat, 2),
            )
            stopping = self.stopper.evaluate(
                mode=req.mode,
                rounds=[rnd],
                max_rounds=req.max_rounds,
                tokens_spent=tokens,
                token_budget=req.token_budget,
                calls_spent=calls,
                call_budget=req.call_budget,
            )
            rnd.stopping = stopping
            await _emit("round_complete", rnd.model_dump())
            await _checkpoint(
                {
                    "round": rnd,
                    "tokens_spent": tokens,
                    "calls_spent": calls,
                    "total_latency_ms": round(lat, 2),
                }
            )

            return {
                "rounds": [rnd],
                "current_round_num": 1,
                "tokens_spent": tokens,
                "calls_spent": calls,
                "total_latency_ms": round(lat, 2),
                "stopping": stopping,
            }

        async def debate_round(state: DebateGraphState) -> dict[str, Any]:
            req = state["request"]
            selection = state["selection"]
            verification_notes = state.get("verification_notes", [])
            round_num = state["current_round_num"]
            prior_rounds = state.get("rounds", [])
            prior_args = [a for r in prior_rounds for a in r.arguments]

            preferred_order = [
                AgentRole.CRITIC,
                AgentRole.RESEARCHER,
                AgentRole.ALTERNATIVE,
                AgentRole.PROPOSER,
            ]
            debaters = [r for r in preferred_order if r in selection.selected_agents]

            args: list[StructuredArgument] = []
            tokens = state["tokens_spent"]
            calls = state["calls_spent"]
            lat = state["total_latency_ms"]
            r_tokens = 0
            r_lat = 0.0

            await _emit("phase_started", {"phase": "debate", "round_num": round_num, "label": f"Adversarial & Collaborative Debate (Round {round_num})"})
            for role in debaters:
                if calls >= req.call_budget or tokens >= req.token_budget:
                    break

                async def _notify_deb(model_name: str, _r: AgentRole = role, _rn: int = round_num, _c: int = calls, _t: int = tokens) -> None:
                    await _emit(
                        "agent_thinking",
                        {
                            "agent": _r.value,
                            "round_num": _rn,
                            "model_name": model_name,
                            "calls_done": _c,
                            "tokens_done": _t,
                            "token_budget": req.token_budget,
                            "call_budget": req.call_budget,
                        },
                    )

                arg = await self._invoke_agent(
                    role=role,
                    request=req,
                    selection=selection,
                    round_num=round_num,
                    prior_args=prior_args + args,
                    verification_notes=verification_notes,
                    adapters=adapters,
                    emit_thinking=_notify_deb,
                    emit_fallback=_emit_fallback,
                    fallback_log=fallback_log,
                )
                args.append(arg)
                tokens += arg.tokens_used
                calls += 1
                lat += arg.latency_ms
                r_tokens += arg.tokens_used
                r_lat += arg.latency_ms
                await _emit("argument", arg.model_dump())

            rnd = RoundRecord(
                round_num=round_num,
                phase="debate",
                arguments=args,
                round_tokens=r_tokens,
                round_latency_ms=round(r_lat, 2),
            )
            stopping = self.stopper.evaluate(
                mode=req.mode,
                rounds=[*prior_rounds, rnd],
                max_rounds=req.max_rounds,
                tokens_spent=tokens,
                token_budget=req.token_budget,
                calls_spent=calls,
                call_budget=req.call_budget,
            )
            rnd.stopping = stopping
            await _emit("round_complete", rnd.model_dump())
            await _checkpoint(
                {
                    "round": rnd,
                    "tokens_spent": tokens,
                    "calls_spent": calls,
                    "total_latency_ms": round(lat, 2),
                }
            )

            return {
                "rounds": [rnd],
                "current_round_num": round_num + 1,
                "tokens_spent": tokens,
                "calls_spent": calls,
                "total_latency_ms": round(lat, 2),
                "stopping": stopping,
            }

        def route_after_round(state: DebateGraphState) -> str:
            if state["stopping"].should_stop:
                return "judge_evaluate"
            return "debate_round"

        async def judge_evaluate(state: DebateGraphState) -> dict[str, Any]:
            req = state["request"]
            selection = state["selection"]
            verification_notes = state.get("verification_notes", [])
            rounds = state["rounds"]
            prior_args = [a for r in rounds for a in r.arguments]

            tokens = state["tokens_spent"]
            calls = state["calls_spent"]
            lat = state["total_latency_ms"]
            judge_arg: StructuredArgument | None = None

            if AgentRole.JUDGE in selection.selected_agents and calls < req.call_budget and tokens < req.token_budget:
                await _emit("phase_started", {"phase": "judge", "round_num": len(rounds), "label": "Evidence-Based Judge Evaluation"})

                async def _notify_judge(model_name: str) -> None:
                    await _emit(
                        "agent_thinking",
                        {
                            "agent": AgentRole.JUDGE.value,
                            "round_num": len(rounds),
                            "model_name": model_name,
                            "calls_done": calls,
                            "tokens_done": tokens,
                            "token_budget": req.token_budget,
                            "call_budget": req.call_budget,
                        },
                    )

                judge_arg = await self._invoke_agent(
                    role=AgentRole.JUDGE,
                    request=req,
                    selection=selection,
                    round_num=len(rounds),
                    prior_args=prior_args,
                    verification_notes=verification_notes,
                    adapters=adapters,
                    emit_thinking=_notify_judge,
                    emit_fallback=_emit_fallback,
                    fallback_log=fallback_log,
                )
                tokens += judge_arg.tokens_used
                calls += 1
                lat += judge_arg.latency_ms
                await _emit("argument", judge_arg.model_dump())

            judge_eval = self.judge.evaluate(rounds=rounds, judge_argument=judge_arg)
            await _emit("judge", judge_eval.model_dump())
            await _checkpoint(
                {
                    "judge": judge_eval,
                    "tokens_spent": tokens,
                    "calls_spent": calls,
                    "total_latency_ms": round(lat, 2),
                }
            )
            return {
                "judge_arg": judge_arg,
                "judge_eval": judge_eval,
                "tokens_spent": tokens,
                "calls_spent": calls,
                "total_latency_ms": round(lat, 2),
            }

        async def synthesize(state: DebateGraphState) -> dict[str, Any]:
            req = state["request"]
            selection = state["selection"]
            verification_notes = state.get("verification_notes", [])
            rounds = state["rounds"]
            judge_eval = state["judge_eval"]
            prior_args = [a for r in rounds for a in r.arguments]

            tokens = state["tokens_spent"]
            calls = state["calls_spent"]
            lat = state["total_latency_ms"]
            synth_arg: StructuredArgument | None = None

            if AgentRole.SYNTHESIZER in selection.selected_agents and calls < req.call_budget and tokens < req.token_budget:
                await _emit("phase_started", {"phase": "synthesize", "round_num": len(rounds), "label": "Synthesizing Final Answer & Disagreements"})

                async def _notify_synth(model_name: str) -> None:
                    await _emit(
                        "agent_thinking",
                        {
                            "agent": AgentRole.SYNTHESIZER.value,
                            "round_num": len(rounds),
                            "model_name": model_name,
                            "calls_done": calls,
                            "tokens_done": tokens,
                            "token_budget": req.token_budget,
                            "call_budget": req.call_budget,
                        },
                    )

                synth_arg = await self._invoke_agent(
                    role=AgentRole.SYNTHESIZER,
                    request=req,
                    selection=selection,
                    round_num=len(rounds),
                    prior_args=prior_args,
                    verification_notes=verification_notes,
                    adapters=adapters,
                    emit_thinking=_notify_synth,
                    emit_fallback=_emit_fallback,
                    fallback_log=fallback_log,
                )
                tokens += synth_arg.tokens_used
                calls += 1
                lat += synth_arg.latency_ms
                await _emit("argument", synth_arg.model_dump())

            synthesis = self.judge.synthesize(
                rounds=rounds,
                judge_eval=judge_eval,
                synth_argument=synth_arg,
            )
            await _emit("synthesis", synthesis.model_dump())

            if req.mode in (DebateMode.ADAPTIVE_FIXED, DebateMode.HYBRID_FULL):
                self.selector.record_outcome(
                    decision=selection,
                    quality_score=judge_eval.overall_quality,
                    tokens_spent=tokens,
                    token_budget=req.token_budget,
                )

            return {
                "synth_arg": synth_arg,
                "synthesis": synthesis,
                "tokens_spent": tokens,
                "calls_spent": calls,
                "total_latency_ms": round(lat, 2),
            }

        builder = StateGraph(DebateGraphState)
        builder.add_node("classify_select", classify_select)
        builder.add_node("independent_reason", independent_reason)
        builder.add_node("debate_round", debate_round)
        builder.add_node("judge_evaluate", judge_evaluate)
        builder.add_node("synthesize", synthesize)

        builder.add_edge(START, "classify_select")
        builder.add_edge("classify_select", "independent_reason")
        builder.add_conditional_edges(
            "independent_reason",
            route_after_round,
            {"debate_round": "debate_round", "judge_evaluate": "judge_evaluate"},
        )
        builder.add_conditional_edges(
            "debate_round",
            route_after_round,
            {"debate_round": "debate_round", "judge_evaluate": "judge_evaluate"},
        )
        builder.add_edge("judge_evaluate", "synthesize")
        builder.add_edge("synthesize", END)
        return builder.compile()

    async def run(
        self,
        request: DebateRequest,
        session_id: str | None = None,
        emit: EventCallback | None = None,
        persist: bool = True,
    ) -> DebateSession:
        import asyncio

        session = DebateSession(request=request, status="running")
        if session_id:
            session.session_id = session_id

        if persist:
            self.repo.save_session(session)

        fallback_log: list[str] = []
        try:
            adapters, init_notices = self.registry.resolve_with_fallback(request)
            fallback_log.extend(init_notices)
            if emit is not None:
                for msg in init_notices:
                    await emit(
                        {
                            "type": "fallback_notice",
                            "data": {
                                "agent": "router",
                                "round_num": 0,
                                "from_model": request.model_strategy.value,
                                "to_model": next(iter(adapters.values()))[0].name,
                                "reason": msg,
                                "message": msg,
                            },
                        }
                    )

            async def _checkpoint(partial: dict[str, Any]) -> None:
                if "selection" in partial:
                    session.selection = partial["selection"]
                if "round" in partial:
                    session.rounds.append(partial["round"])
                if "judge" in partial:
                    session.judge = partial["judge"]
                if "tokens_spent" in partial:
                    session.metrics.total_tokens = int(partial["tokens_spent"])
                if "calls_spent" in partial:
                    session.metrics.model_calls = int(partial["calls_spent"])
                if "total_latency_ms" in partial:
                    session.metrics.total_latency_ms = float(partial["total_latency_ms"])
                session.metrics.rounds_executed = len(session.rounds)
                session.metrics.fallbacks_used = list(fallback_log)
                if persist:
                    self.repo.save_session(session)

            graph = self._build_graph(
                adapters=adapters,
                emit=emit,
                fallback_log=fallback_log,
                checkpoint=_checkpoint,
            )

            final_state = await graph.ainvoke(
                {
                    "session_id": session.session_id,
                    "request": request,
                    "rounds": [],
                }
            )
            rounds: list[RoundRecord] = final_state["rounds"]
            judge_eval: JudgeEvaluation = final_state["judge_eval"]
            synthesis: SynthesizedAnswer = final_state["synthesis"]
            stopping: StoppingDecision = final_state["stopping"]
            tokens_spent = int(final_state["tokens_spent"])
            calls_spent = int(final_state["calls_spent"])
            total_lat = float(final_state["total_latency_ms"])

            total_claims = max(1, sum(len(r.arguments) for r in rounds))
            unsupported_rate = round(len(judge_eval.unsupported_claims) / total_claims, 4)

            session.selection = final_state["selection"]
            session.rounds = rounds
            session.judge = judge_eval
            session.synthesis = synthesis
            session.metrics = DebateMetrics(
                total_tokens=tokens_spent,
                model_calls=calls_spent,
                total_latency_ms=round(total_lat, 2),
                rounds_executed=len(rounds),
                stop_reason=stopping.reason,
                convergence_score=stopping.convergence_score,
                unsupported_claim_rate=unsupported_rate,
                reasoning_quality_score=judge_eval.overall_quality,
                fallbacks_used=list(fallback_log),
            )
            session.status = "completed"
            session.completed_at = datetime.now(timezone.utc).isoformat()
        except asyncio.CancelledError:
            session.status = "cancelled"
            session.error = "Cancelled by user."
            session.metrics.fallbacks_used = list(fallback_log)
            session.completed_at = datetime.now(timezone.utc).isoformat()
            if persist:
                self.repo.save_session(session)
            raise
        except Exception as exc:
            session.status = "failed"
            session.error = str(exc)
            session.metrics.fallbacks_used = list(fallback_log)
            session.completed_at = datetime.now(timezone.utc).isoformat()
            if emit is not None:
                await emit({"type": "error", "data": {"message": str(exc)}})

        if persist:
            self.repo.save_session(session)
        return session
