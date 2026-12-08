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
        <p className="text-pretty">
          Run a debate to inspect the Evidence-Based Judge rubric, consensus verification check, and preserved disagreements.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-5 pb-4 animate-fade-in">
      {judge.consensus_without_evidence_warning && (
        <div
          role="alert"
          className="rounded-xl border border-white bg-zinc-950 p-4 flex items-start gap-3 animate-fade-slide-up"
        >
          <AlertOctagon className="w-5 h-5 text-white shrink-0 mt-0.5" />
          <div>
            <h2 className="text-xs font-bold uppercase text-white text-balance">
              Anti-Groupthink Alert · Consensus Without Evidence
            </h2>
            <p className="text-xs text-zinc-300 mt-1 text-pretty tabular-nums">
              Agents reached {(judge.agreement_rate * 100).toFixed(0)}% verbal agreement, but supporting evidence was insufficient. Agreement alone does not establish truth.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-5">
        <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 sm:p-5 space-y-3 sm:space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase text-white text-balance flex items-center gap-2">
              <Scale className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
              Evidence-Based Judge Rubric
            </h2>
            <span className="text-xs font-mono tabular-nums font-bold px-2.5 py-0.5 rounded bg-white text-black">
              {(judge.overall_quality * 100).toFixed(1)}%
            </span>
          </div>

          <div className="space-y-3">
            {RUBRIC_LABELS.map(([key, label]) => {
              const val = Math.min(1, Math.max(0, judge.rubric[key] ?? 0));
              return (
                <div key={key}>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-zinc-300">{label}</span>
                    <span className="font-mono tabular-nums text-white">
                      {(val * 100).toFixed(0)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className="h-full w-full bg-white origin-left transition-transform duration-200 ease-out"
                      style={{ transform: `scaleX(${val})` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-xs text-zinc-400 pt-3 border-t border-zinc-900 leading-relaxed text-pretty">
            {judge.verdict_rationale}
          </p>
        </section>

        <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 sm:p-5 space-y-3 sm:space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase text-white text-balance flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
              Synthesized Conclusion
            </h2>
            <span className="text-xs font-mono tabular-nums px-2.5 py-0.5 rounded border border-zinc-700 bg-black text-zinc-200">
              conf {(synthesis.confidence * 100).toFixed(0)}%
            </span>
          </div>

          <p className="text-sm text-white leading-relaxed bg-black p-4 rounded-lg border border-zinc-800 text-pretty">
            {synthesis.conclusion}
          </p>

          {synthesis.extracted_answer && (
            <div className="text-xs font-mono tabular-nums text-zinc-400">
              Extracted Answer:{" "}
              <span className="font-bold text-white border-b border-white pb-0.5">
                {synthesis.extracted_answer}
              </span>
            </div>
          )}

          {synthesis.supporting_arguments?.length > 0 && (
            <div>
              <h3 className="text-[10px] font-mono uppercase text-zinc-500 mb-2">
                Supporting Evidence
              </h3>
              <ul className="space-y-1.5 text-xs text-zinc-300">
                {synthesis.supporting_arguments.map((s, idx) => (
                  <li
                    key={idx}
                    className="bg-black px-3 py-1.5 rounded border border-zinc-900 font-mono text-[11px] text-pretty"
                  >
                    {s}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 sm:p-5 space-y-3">
        <h2 className="text-xs font-semibold uppercase text-white text-balance flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
          <span>Preserved Unresolved Disagreements</span>
          <span className="font-mono tabular-nums text-zinc-400">
            ({synthesis.unresolved_disagreements?.length || 0})
          </span>
        </h2>
        {synthesis.unresolved_disagreements?.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {synthesis.unresolved_disagreements.map((dis, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-zinc-800 bg-black p-3.5 space-y-1.5"
              >
                <h3 className="text-xs font-semibold text-white text-balance">{dis.topic}</h3>
                <ul className="text-xs text-zinc-300 list-disc list-inside space-y-0.5">
                  {dis.positions.map((pos, i) => (
                    <li key={i}>{pos}</li>
                  ))}
                </ul>
                <p className="text-[11px] font-mono text-zinc-500 text-pretty">
                  {dis.why_unresolved}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500 text-pretty">
            All major objections were resolved during debate rounds with verified evidence.
          </p>
        )}
      </section>
    </div>
  );
}
