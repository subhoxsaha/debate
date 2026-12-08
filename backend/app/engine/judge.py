"""Evidence-based judge and unresolved disagreement preserver."""

from __future__ import annotations

from collections import Counter

from backend.app.schemas import (
    AgentRole,
    JudgeEvaluation,
    JudgeRubricScores,
    RoundRecord,
    StructuredArgument,
    SynthesizedAnswer,
    UnresolvedDisagreement,
)


def _clamp01(value: object, fallback: float) -> float:
    try:
        return round(min(1.0, max(0.0, float(value))), 4)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return fallback


class EvidenceBasedJudge:
    """Evaluates debate arguments using real LLM Judge output guarded by deterministic anti-groupthink checks."""

    def evaluate(
        self,
        rounds: list[RoundRecord],
        judge_argument: StructuredArgument | None = None,
    ) -> JudgeEvaluation:
        latest_by_agent: dict[AgentRole, StructuredArgument] = {}
        all_args: list[StructuredArgument] = []
        for rnd in rounds:
            for arg in rnd.arguments:
                all_args.append(arg)
                latest_by_agent[arg.agent] = arg

        active_args = list(latest_by_agent.values())
        if not active_args:
            empty_rubric = JudgeRubricScores(
                factual_correctness=0.0,
                logical_consistency=0.0,
                evidence_quality=0.0,
                counterargument_handling=0.0,
                uncertainty_calibration=0.0,
                claim_support_ratio=0.0,
            )
            return JudgeEvaluation(
                winning_claim="No arguments generated.",
                preferred_agent=None,
                rubric=empty_rubric,
                overall_quality=0.0,
                agreement_rate=0.0,
                consensus_without_evidence_warning=True,
                unsupported_claims=[],
                unresolved_disagreements=[],
                verdict_rationale="Empty debate session.",
            )

        # Deterministic ground-truth verification of evidence & agreement
        det_unsupported: list[str] = []
        for arg in active_args:
            if not arg.evidence or all(len(e.strip()) < 6 for e in arg.evidence):
                det_unsupported.append(f"[{arg.agent.value}] {arg.claim}")

        claim_support_ratio = round(1.0 - (len(det_unsupported) / len(active_args)), 4)

        answers = [a.proposed_answer.strip() for a in active_args if a.proposed_answer]
        if answers:
            counts = Counter(answers)
            _, top_count = counts.most_common(1)[0]
            agreement_rate = round(top_count / len(answers), 4)
        else:
            agreement_rate = 0.5

        avg_evidence_items = sum(len(a.evidence) for a in active_args) / len(active_args)
        det_consensus_without_evidence = agreement_rate >= 0.75 and (
            claim_support_ratio < 0.6 or avg_evidence_items < 0.8
        )

        all_rebuttals = [r for a in all_args for r in a.rebuttals]
        if all_rebuttals:
            resolved_count = sum(1 for r in all_rebuttals if r.resolved)
            det_counterargument = round(0.45 + 0.55 * (resolved_count / len(all_rebuttals)), 4)
        else:
            det_counterargument = 0.40 if len(rounds) <= 1 else 0.78

        has_limitations = sum(1 for a in active_args if len(a.limitations) > 0) / len(active_args)
        overconfident_empty = sum(1 for a in active_args if a.confidence > 0.85 and not a.evidence)
        det_uncertainty = round(
            max(0.1, min(1.0, 0.55 + 0.45 * has_limitations - 0.15 * overconfident_empty)), 4
        )
        det_evidence = round(
            max(0.1, min(1.0, 0.30 + 0.45 * claim_support_ratio + 0.25 * min(1.0, avg_evidence_items / 2.0))),
            4,
        )
        det_logical = round(
            max(
                0.2,
                min(
                    1.0,
                    0.55
                    + 0.25 * (sum(1 for a in active_args if a.structured_valid) / len(active_args))
                    + 0.20 * det_counterargument,
                ),
            ),
            4,
        )
        det_factual = round(
            max(
                0.15,
                min(
                    1.0,
                    0.45 * claim_support_ratio
                    + 0.35 * det_evidence
                    + 0.20 * (0.3 if det_consensus_without_evidence else 0.9),
                ),
            ),
            4,
        )

        # Merge actual LLM Judge rubric if provided in judge_argument.metadata
        j_meta = judge_argument.metadata if judge_argument else {}
        llm_rubric = j_meta.get("rubric") if isinstance(j_meta.get("rubric"), dict) else {}

        if llm_rubric:
            # Blend LLM Judge scores with deterministic structural verification (prevents hallucinated 1.0 scores on empty evidence)
            rubric = JudgeRubricScores(
                factual_correctness=round(0.6 * _clamp01(llm_rubric.get("factual_correctness"), det_factual) + 0.4 * det_factual, 4),
                logical_consistency=round(0.6 * _clamp01(llm_rubric.get("logical_consistency"), det_logical) + 0.4 * det_logical, 4),
                evidence_quality=round(0.55 * _clamp01(llm_rubric.get("evidence_quality"), det_evidence) + 0.45 * det_evidence, 4),
                counterargument_handling=round(0.6 * _clamp01(llm_rubric.get("counterargument_handling"), det_counterargument) + 0.4 * det_counterargument, 4),
                uncertainty_calibration=round(0.6 * _clamp01(llm_rubric.get("uncertainty_calibration"), det_uncertainty) + 0.4 * det_uncertainty, 4),
                claim_support_ratio=round(0.5 * _clamp01(llm_rubric.get("claim_support_ratio"), claim_support_ratio) + 0.5 * claim_support_ratio, 4),
            )
        else:
            rubric = JudgeRubricScores(
                factual_correctness=det_factual,
                logical_consistency=det_logical,
                evidence_quality=det_evidence,
                counterargument_handling=det_counterargument,
                uncertainty_calibration=det_uncertainty,
                claim_support_ratio=claim_support_ratio,
            )

        def _agent_score(arg: StructuredArgument) -> float:
            ev_bonus = min(0.35, 0.18 * len(arg.evidence))
            lim_bonus = 0.08 if arg.limitations else 0.0
            struct_bonus = 0.08 if arg.structured_valid else 0.0
            unbacked_penalty = 0.25 if not arg.evidence else 0.0
            role_weight = 0.05 if arg.agent in (AgentRole.RESEARCHER, AgentRole.CRITIC) else 0.0
            return (0.45 * arg.confidence) + ev_bonus + lim_bonus + struct_bonus + role_weight - unbacked_penalty

        best_arg = max(active_args, key=_agent_score)
        preferred_agent = best_arg.agent
        pref_raw = j_meta.get("preferred_agent")
        if isinstance(pref_raw, str) and pref_raw in {r.value for r in AgentRole}:
            preferred_agent = AgentRole(pref_raw)

        if judge_argument and judge_argument.claim and (judge_argument.evidence or judge_argument.proposed_answer):
            winning_claim = judge_argument.claim
        else:
            winning_claim = best_arg.claim

        # Merge LLM-detected and deterministic unsupported claims & unresolved disagreements
        llm_unsupported = [str(u) for u in (j_meta.get("unsupported_claims") or []) if str(u).strip()]
        unsupported_claims = list(dict.fromkeys([*det_unsupported, *llm_unsupported]))

        consensus_without_evidence = det_consensus_without_evidence or bool(
            j_meta.get("consensus_without_evidence_warning", False)
        )

        unresolved: list[UnresolvedDisagreement] = []
        raw_llm_dis = j_meta.get("unresolved_disagreements") or []
        for d in raw_llm_dis:
            if isinstance(d, dict) and d.get("topic"):
                involved = [
                    AgentRole(a)
                    for a in (d.get("agents_involved") or [])
                    if a in {r.value for r in AgentRole}
                ]
                unresolved.append(
                    UnresolvedDisagreement(
                        topic=str(d["topic"]),
                        positions=[str(p) for p in (d.get("positions") or [])],
                        agents_involved=involved or [AgentRole.PROPOSER, AgentRole.CRITIC],
                        why_unresolved=str(d.get("why_unresolved") or "Flagged by Judge."),
                    )
                )

        distinct_answers = list(dict.fromkeys(answers))
        if len(distinct_answers) > 1:
            agents_by_ans = [
                f"{a.agent.value}: {a.proposed_answer}" for a in active_args if a.proposed_answer
            ]
            unresolved.append(
                UnresolvedDisagreement(
                    topic="Competing proposed answers / paradigms",
                    positions=agents_by_ans,
                    agents_involved=[a.agent for a in active_args if a.proposed_answer],
                    why_unresolved="Agents retained differing conclusions under differing constraint assumptions.",
                )
            )

        for arg in active_args:
            for reb in arg.rebuttals:
                if not reb.resolved:
                    unresolved.append(
                        UnresolvedDisagreement(
                            topic=f"Open {reb.objection_type.replace('_', ' ')} raised by {arg.agent.value}",
                            positions=[
                                f"{arg.agent.value} objection: {reb.summary}",
                                f"Target ({reb.target_agent.value}) claim: {latest_by_agent.get(reb.target_agent, arg).claim}",
                            ],
                            agents_involved=[arg.agent, reb.target_agent],
                            why_unresolved="Objection remained active at debate termination.",
                        )
                    )

        rationale_parts = []
        if judge_argument and judge_argument.reasoning:
            rationale_parts.append(judge_argument.reasoning)
        else:
            rationale_parts.append(
                f"Preferred evidence-backed position from {preferred_agent.value} (score={rubric.overall_score:.2f})."
            )
        if consensus_without_evidence:
            rationale_parts.append(
                "WARNING: Agents reached high verbal agreement without sufficient supporting evidence; treating consensus as unverified."
            )
        if unresolved:
            rationale_parts.append(f"Preserved {len(unresolved)} unresolved disagreement(s) in final output.")

        return JudgeEvaluation(
            winning_claim=winning_claim,
            preferred_agent=preferred_agent,
            rubric=rubric,
            overall_quality=rubric.overall_score,
            agreement_rate=agreement_rate,
            consensus_without_evidence_warning=consensus_without_evidence,
            unsupported_claims=unsupported_claims,
            unresolved_disagreements=unresolved,
            verdict_rationale=" ".join(rationale_parts),
        )

    def synthesize(
        self,
        rounds: list[RoundRecord],
        judge_eval: JudgeEvaluation,
        synth_argument: StructuredArgument | None = None,
    ) -> SynthesizedAnswer:
        latest_by_agent: dict[AgentRole, StructuredArgument] = {}
        for rnd in rounds:
            for arg in rnd.arguments:
                latest_by_agent[arg.agent] = arg

        s_meta = synth_argument.metadata if synth_argument else {}

        candidates: list[tuple[str, float]] = []
        for arg in latest_by_agent.values():
            if arg.proposed_answer:
                weight = (1.0 if arg.evidence else 0.4) * (0.5 + 0.5 * arg.confidence)
                candidates.append((arg.proposed_answer.strip(), weight))

        if synth_argument and synth_argument.proposed_answer and judge_eval.overall_quality >= 0.45:
            extracted_answer = synth_argument.proposed_answer.strip()
        elif candidates:
            score_map: dict[str, float] = {}
            for ans, w in candidates:
                score_map[ans] = score_map.get(ans, 0.0) + w
            extracted_answer = max(score_map, key=lambda k: score_map[k])
        else:
            extracted_answer = None

        supporting: list[str] = []
        if synth_argument and synth_argument.evidence:
            supporting.extend(synth_argument.evidence[:4])
        for arg in latest_by_agent.values():
            for ev in arg.evidence[:2]:
                tagged = f"[{arg.agent.value}] {ev}"
                if tagged not in supporting and ev not in supporting:
                    supporting.append(tagged)

        caveats: list[str] = [str(c) for c in (s_meta.get("caveats") or []) if str(c).strip()]
        if judge_eval.consensus_without_evidence_warning:
            caveats.append("Agents converged with thin external evidence; verify claims independently.")
        for arg in latest_by_agent.values():
            for lim in arg.limitations[:1]:
                if lim not in caveats:
                    caveats.append(lim)

        conclusion = synth_argument.claim if (synth_argument and synth_argument.claim) else judge_eval.winning_claim
        conf = synth_argument.confidence if synth_argument else judge_eval.overall_quality
        if judge_eval.unresolved_disagreements:
            conf = round(min(conf, 0.85), 2)

        return SynthesizedAnswer(
            conclusion=conclusion,
            extracted_answer=extracted_answer,
            supporting_arguments=supporting[:6],
            unresolved_disagreements=judge_eval.unresolved_disagreements,
            confidence=conf,
            caveats=caveats[:4],
        )
