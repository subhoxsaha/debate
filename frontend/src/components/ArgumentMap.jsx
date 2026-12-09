import React from "react";
import { ArrowRight, CheckCircle2, AlertTriangle, FileText } from "lucide-react";
import AgentAvatar from "./AgentAvatar";

export default function ArgumentMap({ session, liveArgs = [] }) {
  const rounds = session?.rounds || [];
  const allArgs = rounds.length > 0 ? rounds.flatMap((r) => r.arguments) : liveArgs;

  if (allArgs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
        <p className="text-pretty">
          Run a debate in the Debate Room to inspect the structured argument map (claims, evidence, assumptions, and rebuttals).
        </p>
      </div>
    );
  }

  const displayRounds =
    rounds.length > 0
      ? rounds
      : [{ round_num: 0, phase: "live", arguments: liveArgs, round_tokens: 0 }];

  return (
    <div className="space-y-3 sm:space-y-5 pb-4">
      {displayRounds.map((rnd) => (
        <section
          key={rnd.round_num}
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 animate-fade-slide-up"
        >
          <div className="flex items-center justify-between mb-3 sm:mb-4 pb-2 border-b border-zinc-900">
            <h2 className="text-xs font-semibold uppercase text-white text-balance tabular-nums">
              Round {rnd.round_num} · <span className="text-zinc-400">{rnd.phase}</span>
            </h2>
            <span className="text-[11px] font-mono tabular-nums text-zinc-500">
              {rnd.arguments.length} node(s) · {rnd.round_tokens} tokens
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 sm:gap-3.5">
            {rnd.arguments.map((arg) => (
              <article
                key={arg.id}
                className="rounded-lg border border-zinc-800 bg-black p-3 sm:p-4 space-y-2.5 sm:space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AgentAvatar role={arg.agent} size="sm" />
                    <span className="text-xs font-mono font-bold text-white uppercase">
                      {arg.agent}
                    </span>
                    <span className="text-[11px] font-mono text-zinc-600">#{arg.id}</span>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-zinc-300">
                    conf {(arg.confidence * 100).toFixed(0)}%
                  </span>
                </div>

                <div>
                  <h3 className="text-[10px] font-mono uppercase text-zinc-500 mb-1">
                    Claim
                  </h3>
                  <p className="text-sm text-white leading-relaxed text-pretty">{arg.claim}</p>
                </div>

                <div>
                  <h3 className="text-[10px] font-mono uppercase text-zinc-500 mb-1">
                    Reasoning
                  </h3>
                  <p className="text-xs text-zinc-400 leading-relaxed text-pretty">{arg.reasoning}</p>
                </div>

                {arg.evidence?.length > 0 && (
                  <div>
                    <h3 className="text-[10px] font-mono uppercase text-zinc-300 mb-1 flex items-center gap-1 tabular-nums">
                      <FileText className="w-3 h-3" /> Evidence ({arg.evidence.length})
                    </h3>
                    <ul className="space-y-1">
                      {arg.evidence.map((ev, i) => (
                        <li
                          key={i}
                          className="text-xs font-mono text-zinc-200 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 text-pretty"
                        >
                          {ev}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {arg.assumptions?.length > 0 && (
                    <div className="bg-zinc-950 rounded p-2.5 border border-zinc-900">
                      <h4 className="text-[10px] font-mono uppercase text-zinc-500 mb-1">
                        Assumptions
                      </h4>
                      <ul className="list-disc list-inside text-zinc-300 space-y-0.5 text-[11px]">
                        {arg.assumptions.map((a, idx) => (
                          <li key={idx}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {arg.limitations?.length > 0 && (
                    <div className="bg-zinc-950 rounded p-2.5 border border-zinc-900">
                      <h4 className="text-[10px] font-mono uppercase text-zinc-500 mb-1">
                        Limitations
                      </h4>
                      <ul className="list-disc list-inside text-zinc-300 space-y-0.5 text-[11px]">
                        {arg.limitations.map((l, idx) => (
                          <li key={idx}>{l}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {arg.rebuttals?.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-zinc-900">
                    <h3 className="text-[10px] font-mono uppercase text-zinc-400">
                      Rebuttals
                    </h3>
                    {arg.rebuttals.map((reb, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2 text-xs bg-zinc-900 border border-zinc-700 rounded p-2.5"
                      >
                        <ArrowRight className="w-3.5 h-3.5 text-white shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-white uppercase text-[11px]">
                              Targets {reb.target_agent} · {reb.objection_type.replace("_", " ")}
                            </span>
                            {reb.resolved ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-300">
                                <CheckCircle2 className="w-3 h-3" /> RESOLVED
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-black bg-white px-1.5 py-0.5 rounded">
                                <AlertTriangle className="w-3 h-3" /> OPEN
                              </span>
                            )}
                          </div>
                          <p className="text-zinc-300 mt-1 text-xs text-pretty">{reb.summary}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
