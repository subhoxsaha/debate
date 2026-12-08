import React from "react";
import { Scale, AlertOctagon, CheckCircle2, AlertTriangle } from "lucide-react";

const RUBRIC_LABELS = [
  ["factual_correctness", "Factual Correctness"],
  ["logical_consistency", "Logical Consistency"],
  ["evidence_quality", "Evidence Quality"],
  ["counterargument_handling", "Counterargument Handling"],
  ["uncertainty_calibration", "Uncertainty Calibration"],
  ["claim_support_ratio", "Claim Support Ratio"],
];

export default function JudgePanel({ session }) {
  const judge = session?.judge;
  const synthesis = session?.synthesis;

  if (!judge || !synthesis) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
        Run a debate to inspect the Evidence-Based Judge rubric, consensus verification check, and preserved disagreements.
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-4 animate-fade-in">
      {judge.consensus_without_evidence_warning && (
        <div className="rounded-xl border border-white bg-zinc-950 p-4 flex items-start gap-3 animate-fade-slide-up">
          <AlertOctagon className="w-5 h-5 text-white shrink-0 mt-0.5" />
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-white">
              Anti-Groupthink Alert · Consensus Without Evidence
            </h4>
            <p className="text-xs text-zinc-300 mt-1">
              Agents reached {(judge.agreement_rate * 100).toFixed(0)}% verbal agreement, but supporting evidence was insufficient. Agreement alone does not establish truth.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white flex items-center gap-2">
              <Scale className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
              Evidence-Based Judge Rubric
            </h3>
            <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded bg-white text-black">
              {(judge.overall_quality * 100).toFixed(1)}%
            </span>
          </div>

          <div className="space-y-3">
            {RUBRIC_LABELS.map(([key, label]) => {
              const val = judge.rubric[key] ?? 0;
              return (
                <div key={key}>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-zinc-300">{label}</span>
                    <span className="font-mono text-white">{(val * 100).toFixed(0)}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className="h-full bg-white transition-all duration-500 ease-out"
                      style={{ width: `${val * 100}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-xs text-zinc-400 pt-3 border-t border-zinc-900 leading-relaxed">
            {judge.verdict_rationale}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
              Synthesized Conclusion
            </h3>
            <span className="text-xs font-mono px-2.5 py-0.5 rounded border border-zinc-700 bg-black text-zinc-200">
              conf {(synthesis.confidence * 100).toFixed(0)}%
            </span>
          </div>

          <p className="text-sm text-white leading-relaxed bg-black p-4 rounded-lg border border-zinc-800">
            {synthesis.conclusion}
          </p>

          {synthesis.extracted_answer && (
            <div className="text-xs font-mono text-zinc-400">
              Extracted Answer:{" "}
              <span className="font-bold text-white border-b border-white pb-0.5">
                {synthesis.extracted_answer}
              </span>
            </div>
          )}

          {synthesis.supporting_arguments?.length > 0 && (
            <div>
              <h4 className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mb-2">
                Supporting Evidence
              </h4>
              <ul className="space-y-1.5 text-xs text-zinc-300">
                {synthesis.supporting_arguments.map((s, idx) => (
                  <li
                    key={idx}
                    className="bg-black px-3 py-1.5 rounded border border-zinc-900 font-mono text-[11px]"
                  >
                    {s}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-white flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
          Preserved Unresolved Disagreements ({synthesis.unresolved_disagreements?.length || 0})
        </h3>
        {synthesis.unresolved_disagreements?.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {synthesis.unresolved_disagreements.map((dis, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-zinc-800 bg-black p-3.5 space-y-1.5"
              >
                <div className="text-xs font-semibold text-white">{dis.topic}</div>
                <ul className="text-xs text-zinc-300 list-disc list-inside space-y-0.5">
                  {dis.positions.map((pos, i) => (
                    <li key={i}>{pos}</li>
                  ))}
                </ul>
                <p className="text-[11px] font-mono text-zinc-500">{dis.why_unresolved}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500">
            All major objections were resolved during debate rounds with verified evidence.
          </p>
        )}
      </div>
    </div>
  );
}
