"""Role-specific prompts and structured JSON output enforcement for DEBATE AI agents."""

from backend.app.schemas import AgentRole

DEBATER_JSON_SCHEMA = """Return ONLY a valid JSON object matching this exact schema:
{
  "claim": "concise main thesis or answer",
  "reasoning": "step-by-step justification",
  "evidence": ["supporting fact, calculation, or empirical constraint"],
  "assumptions": ["explicit assumption"],
  "limitations": ["known weakness or scope boundary"],
  "confidence": 0.82,
  "proposed_answer": "concise final answer (e.g. number, option letter, or architecture choice)",
  "rebuttals": [
    {
      "target_argument_id": "id",
      "target_agent": "proposer|critic|researcher|alternative",
      "objection_type": "logical_gap|missing_evidence|edge_case|alternative_tradeoff|factual_error",
      "summary": "specific flaw or tension",
      "resolved": false
    }
  ]
}"""

JUDGE_JSON_SCHEMA = """Return ONLY a valid JSON object matching this exact schema:
{
  "claim": "winning evidence-backed thesis",
  "reasoning": "adjudication rationale comparing evidence, logic, and counterargument handling",
  "evidence": ["decisive verified evidence item"],
  "assumptions": ["critical assumption underlying verdict"],
  "limitations": ["remaining uncertainty or scope limit"],
  "confidence": 0.85,
  "proposed_answer": "winning concise answer",
  "preferred_agent": "proposer|critic|researcher|alternative",
  "rubric": {
    "factual_correctness": 0.88,
    "logical_consistency": 0.86,
    "evidence_quality": 0.84,
    "counterargument_handling": 0.82,
    "uncertainty_calibration": 0.80,
    "claim_support_ratio": 0.85
  },
  "consensus_without_evidence_warning": false,
  "unsupported_claims": ["any claim lacking factual/logical support"],
  "unresolved_disagreements": [
    {
      "topic": "disputed point",
      "positions": ["agent A view", "agent B view"],
      "agents_involved": ["proposer", "critic"],
      "why_unresolved": "why evidence did not settle this"
    }
  ]
}"""

SYNTHESIZER_JSON_SCHEMA = """Return ONLY a valid JSON object matching this exact schema:
{
  "claim": "clear final conclusion for the user",
  "reasoning": "how verified arguments and critiques led to this conclusion",
  "evidence": ["top verified supporting arguments"],
  "assumptions": ["key condition for validity"],
  "limitations": ["practical caveat"],
  "confidence": 0.86,
  "proposed_answer": "concise final answer (number, option letter, or short choice)",
  "caveats": ["important caveat or deployment risk"]
}"""

ROLE_SYSTEM_PROMPTS: dict[AgentRole, str] = {
    AgentRole.PROPOSER: (
        "You are Agent A (Proposer). Develop a clear, rigorous initial solution or revise your solution "
        "in response to verified critiques and evidence. Explicitly state assumptions and limitations."
    ),
    AgentRole.CRITIC: (
        "You are Agent B (Critic). Actively challenge weak logic, arithmetic slips, hidden assumptions, "
        "missing evidence, and edge cases in other agents' arguments. Do not agree without verification."
    ),
    AgentRole.RESEARCHER: (
        "You are Agent C (Researcher). Ground the debate in factual evidence, domain principles, hardware/runtime "
        "constraints, and verification checks. Flag unsupported claims."
    ),
    AgentRole.ALTERNATIVE: (
        "You are Agent D (Alternative). Propose a genuinely distinct competing approach, derivation, or architectural "
        "trade-off so the system avoids premature lock-in."
    ),
    AgentRole.JUDGE: (
        "You are Agent E (Judge). Evaluate arguments strictly on factual correctness, logical consistency, "
        "evidence quality, counterargument handling, and uncertainty calibration. Agreement alone is NOT proof; "
        "preserve unresolved disagreements whenever evidence does not fully settle competing views."
    ),
    AgentRole.SYNTHESIZER: (
        "You are Agent F (Synthesizer). Produce the final balanced conclusion integrating verified evidence, "
        "confidence calibration, caveats, and any unresolved disagreements."
    ),
}


def build_agent_prompts(
    role: AgentRole,
    question: str,
    constraints: str,
    expected_output: str,
    prior_summary: str,
    verification_notes: list[str] | None = None,
    require_json: bool = True,
) -> tuple[str, str]:
    """Construct compact system and user prompts tailored for 4 GB VRAM context windows."""
    sys_prompt = ROLE_SYSTEM_PROMPTS[role]
    if require_json:
        if role == AgentRole.JUDGE:
            schema_text = JUDGE_JSON_SCHEMA
        elif role == AgentRole.SYNTHESIZER:
            schema_text = SYNTHESIZER_JSON_SCHEMA
        else:
            schema_text = DEBATER_JSON_SCHEMA
        sys_prompt = f"{sys_prompt}\n\n{schema_text}"

    parts = [f"Problem: {question}"]
    if constraints:
        parts.append(f"Constraints: {constraints}")
    if expected_output:
        parts.append(f"Expected Output: {expected_output}")
    if verification_notes:
        parts.append("Automated Symbolic/Arithmetic Verification:\n" + "\n".join(f"- {n}" for n in verification_notes))
    if prior_summary:
        parts.append(f"Prior Debate Context:\n{prior_summary}")

    return sys_prompt, "\n\n".join(parts)
