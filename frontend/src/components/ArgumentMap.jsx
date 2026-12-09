import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  FileText,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Scale,
  HelpCircle,
} from "lucide-react";
import AgentAvatar from "./AgentAvatar";
import { cn } from "../lib/cn";

export default function ArgumentMap({ session, liveArgs = [] }) {
  const rounds = session?.rounds || [];
  const allArgs = useMemo(
    () => (rounds.length > 0 ? rounds.flatMap((r) => r.arguments) : liveArgs),
    [rounds, liveArgs]
  );

  const displayRounds = useMemo(() => {
    if (rounds.length > 0) return rounds;
    if (liveArgs.length > 0) {
      return [{ round_num: 0, phase: "live", arguments: liveArgs, round_tokens: 0 }];
    }
    return [];
  }, [rounds, liveArgs]);

  const [selectedId, setSelectedId] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [edges, setEdges] = useState([]);
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 420 });

  const containerRef = useRef(null);

  // Default selection: latest argument or first argument
  useEffect(() => {
    if (allArgs.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || (!allArgs.some((a) => a.id === selectedId) && selectedId !== "verdict" && selectedId !== "challenge")) {
      setSelectedId(allArgs[allArgs.length - 1].id);
    }
  }, [allArgs, selectedId]);

  // Build logical graph links (challenge -> R0 -> Rk + rebuttals -> judge/verdict)
  const logicalEdges = useMemo(() => {
    if (displayRounds.length === 0) return [];
    const links = [];
    const lastSeenByAgent = {};

    displayRounds.forEach((rnd, rIdx) => {
      rnd.arguments.forEach((arg) => {
        if (rIdx === 0) {
          links.push({
            id: `e-root-${arg.id}`,
            from: "challenge",
            to: arg.id,
            kind: "branch",
            label: null,
          });
        } else if (lastSeenByAgent[arg.agent]) {
          links.push({
            id: `e-evo-${lastSeenByAgent[arg.agent]}-${arg.id}`,
            from: lastSeenByAgent[arg.agent],
            to: arg.id,
            kind: "evolution",
            label: null,
          });
        } else {
          links.push({
            id: `e-join-${arg.id}`,
            from: "challenge",
            to: arg.id,
            kind: "branch",
            label: null,
          });
        }

        // Targeted rebuttals branch from target agent's latest node to this critic/rebuttal node
        if (arg.rebuttals?.length) {
          arg.rebuttals.forEach((reb, idx) => {
            const targetId = lastSeenByAgent[reb.target_agent] || reb.target_argument_id;
            if (targetId && allArgs.some((a) => a.id === targetId)) {
              links.push({
                id: `e-reb-${targetId}-${arg.id}-${idx}`,
                from: targetId,
                to: arg.id,
                kind: reb.resolved ? "rebuttal-resolved" : "rebuttal-open",
                label: reb.objection_type.replace("_", " "),
              });
            }
          });
        }
      });

      // Update latest node per agent after processing this round
      rnd.arguments.forEach((arg) => {
        lastSeenByAgent[arg.agent] = arg.id;
      });
    });

    // Converge latest active branches to Verdict / Judge
    if (session?.synthesis) {
      Object.values(lastSeenByAgent).forEach((nodeId) => {
        links.push({
          id: `e-conv-${nodeId}`,
          from: nodeId,
          to: "verdict",
          kind: "converge",
          label: null,
        });
      });
    }

    return links;
  }, [displayRounds, allArgs, session?.synthesis]);

  const measureEdges = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const cRect = container.getBoundingClientRect();
    const scale = zoom || 1;
    setCanvasSize({
      width: Math.max(container.scrollWidth, cRect.width / scale),
      height: Math.max(container.scrollHeight, cRect.height / scale),
    });

    const coords = {};
    const nodeEls = container.querySelectorAll("[data-node-id]");
    nodeEls.forEach((el) => {
      const id = el.getAttribute("data-node-id");
      const r = el.getBoundingClientRect();
      coords[id] = {
        cx: (r.left - cRect.left) / scale + r.width / (2 * scale),
        top: (r.top - cRect.top) / scale,
        bottom: (r.bottom - cRect.top) / scale,
        left: (r.left - cRect.left) / scale,
        right: (r.right - cRect.left) / scale,
      };
    });

    const computed = [];
    logicalEdges.forEach((edge) => {
      const a = coords[edge.from];
      const b = coords[edge.to];
      if (!a || !b) return;
      const x1 = a.cx;
      const y1 = a.bottom;
      const x2 = b.cx;
      const y2 = b.top;
      const dy = Math.max(24, Math.abs(y2 - y1) * 0.52);
      const offset = edge.kind.startsWith("rebuttal") ? 28 : 0;
      const d = `M ${x1} ${y1} C ${x1 + offset} ${y1 + dy}, ${x2 - offset} ${y2 - dy}, ${x2} ${y2}`;
      computed.push({
        ...edge,
        d,
        mx: (x1 + x2) / 2,
        my: (y1 + y2) / 2,
      });
    });
    setEdges(computed);
  }, [logicalEdges, zoom]);

  useLayoutEffect(() => {
    measureEdges();
    const raf = requestAnimationFrame(measureEdges);
    return () => cancelAnimationFrame(raf);
  }, [measureEdges, displayRounds, session]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureEdges());
    ro.observe(el);
    window.addEventListener("resize", measureEdges);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measureEdges);
    };
  }, [measureEdges]);

  if (allArgs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
        <p className="text-pretty">
          Run a debate in the Debate Room to visualize the branching Argument Map (claims, rebuttals, and verdict convergence).
        </p>
      </div>
    );
  }

  const selectedArg = allArgs.find((a) => a.id === selectedId) || null;
  const isVerdictSelected = selectedId === "verdict" && Boolean(session?.synthesis);
  const isChallengeSelected = selectedId === "challenge";

  return (
    <div className="flex flex-col gap-3 pb-4 h-full min-h-0 animate-fade-in">
      {/* Compact Map Controls + Legend */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-3 text-[10px] sm:text-[11px] font-mono text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-zinc-400 inline-block" /> Branch / Evolution
          </span>
          <span className="inline-flex items-center gap-1.5 text-rose-300">
            <span className="w-4 h-0.5 border-b border-dashed border-rose-400 inline-block" /> Open Rebuttal
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="w-4 h-0.5 bg-emerald-400 inline-block" /> Resolved Rebuttal
          </span>
          <span className="inline-flex items-center gap-1.5 text-indigo-300">
            <span className="w-4 h-0.5 bg-indigo-400 inline-block" /> Verdict Merge
          </span>
        </div>

        <div className="flex items-center gap-1 text-[11px] font-mono tabular-nums">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
            aria-label="Zoom out"
            className="p-1.5 rounded border border-zinc-800 bg-black text-zinc-300 hover:border-zinc-500"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 text-zinc-300">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.3, Number((z + 0.1).toFixed(2))))}
            aria-label="Zoom in"
            className="p-1.5 rounded border border-zinc-800 bg-black text-zinc-300 hover:border-zinc-500"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            aria-label="Reset zoom"
            className="p-1.5 rounded border border-zinc-800 bg-black text-zinc-300 hover:border-zinc-500"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Interactive Branching Tree Canvas */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 overflow-auto flex-1 min-h-[280px] p-4 sm:p-6">
        <div
          ref={containerRef}
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: "top center",
          }}
          className="relative min-w-[620px] mx-auto flex flex-col items-center gap-10 sm:gap-12 transition-transform duration-150 ease-out"
        >
          {/* SVG Connector Layer */}
          <svg
            width={canvasSize.width}
            height={canvasSize.height}
            className="absolute inset-0 pointer-events-none overflow-visible"
          >
            <defs>
              <marker id="arr-branch" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill="#71717a" />
              </marker>
              <marker id="arr-open" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill="#fb7185" />
              </marker>
              <marker id="arr-resolved" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill="#34d399" />
              </marker>
              <marker id="arr-converge" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill="#a5b4fc" />
              </marker>
            </defs>

            {edges.map((e) => {
              const isConnected =
                !selectedId || e.from === selectedId || e.to === selectedId;
              const stroke =
                e.kind === "rebuttal-open"
                  ? "#fb7185"
                  : e.kind === "rebuttal-resolved"
                  ? "#34d399"
                  : e.kind === "converge"
                  ? "#818cf8"
                  : "#52525b";
              const marker =
                e.kind === "rebuttal-open"
                  ? "url(#arr-open)"
                  : e.kind === "rebuttal-resolved"
                  ? "url(#arr-resolved)"
                  : e.kind === "converge"
                  ? "url(#arr-converge)"
                  : "url(#arr-branch)";

              return (
                <g key={e.id} opacity={isConnected ? 0.95 : 0.16}>
                  <path
                    d={e.d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isConnected && (e.from === selectedId || e.to === selectedId) ? 2.2 : 1.5}
                    strokeDasharray={e.kind === "rebuttal-open" ? "5 4" : undefined}
                    markerEnd={marker}
                  />
                  {e.label && isConnected && (
                    <g transform={`translate(${e.mx}, ${e.my})`}>
                      <rect
                        x="-40"
                        y="-9"
                        width="80"
                        height="18"
                        rx="5"
                        fill="#09090b"
                        stroke={stroke}
                        strokeWidth="1"
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#e4e4e7"
                        fontSize="9"
                        fontFamily="monospace"
                      >
                        {e.label.slice(0, 14)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Root Node: User Challenge */}
          <button
            type="button"
            data-node-id="challenge"
            onClick={() => setSelectedId("challenge")}
            className={cn(
              "relative z-10 w-64 sm:w-80 rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150",
              isChallengeSelected
                ? "border-white bg-zinc-900 ring-2 ring-white/30"
                : "border-zinc-700 bg-black hover:border-zinc-500"
            )}
          >
            <div className="flex items-center justify-between text-[10px] font-mono uppercase text-zinc-400 mb-1">
              <span className="flex items-center gap-1 text-white font-semibold">
                <HelpCircle className="w-3 h-3" /> Challenge Root
              </span>
              {session?.selection && (
                <span>
                  {session.selection.problem_type} · {session.selection.complexity}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-100 line-clamp-2 font-medium text-pretty">
              {session?.request?.question || "Active Debate Challenge"}
            </p>
          </button>

          {/* Branching Round Rows */}
          {displayRounds.map((rnd) => (
            <div key={rnd.round_num} className="relative z-10 w-full flex flex-col items-center gap-2">
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full border border-zinc-800 bg-black text-zinc-400">
                Round {rnd.round_num} · {rnd.phase}
              </span>
              <div className="flex flex-wrap items-stretch justify-center gap-3 sm:gap-5">
                {rnd.arguments.map((arg) => {
                  const active = selectedId === arg.id;
                  const openRebs = arg.rebuttals?.filter((r) => !r.resolved).length || 0;
                  const resolvedRebs = arg.rebuttals?.filter((r) => r.resolved).length || 0;
                  return (
                    <button
                      type="button"
                      key={arg.id}
                      data-node-id={arg.id}
                      onClick={() => setSelectedId(arg.id)}
                      className={cn(
                        "w-48 sm:w-52 rounded-xl border p-2.5 text-left transition-all duration-150 flex flex-col justify-between gap-2",
                        active
                          ? "border-white bg-zinc-900 ring-2 ring-white/35"
                          : "border-zinc-800 bg-black/95 hover:border-zinc-500"
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <AgentAvatar role={arg.agent} size="sm" />
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold uppercase text-white truncate">
                              {arg.agent}
                            </div>
                            <div className="text-[9px] font-mono text-zinc-500 tabular-nums">
                              #{arg.id} · {(arg.confidence * 100).toFixed(0)}%
                            </div>
                          </div>
                        </div>
                      </div>

                      <p className="text-[11px] text-zinc-200 line-clamp-2 leading-snug text-pretty">
                        {arg.claim}
                      </p>

                      <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-zinc-500 pt-1 border-t border-zinc-900">
                        <span>{arg.evidence?.length || 0} ev</span>
                        {openRebs > 0 ? (
                          <span className="text-rose-300 font-semibold">{openRebs} open reb</span>
                        ) : resolvedRebs > 0 ? (
                          <span className="text-emerald-300">{resolvedRebs} resolved</span>
                        ) : (
                          <span>{arg.tokens_used} tok</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          {/* Converged Verdict Leaf Node */}
          {session?.synthesis && (
            <button
              type="button"
              data-node-id="verdict"
              onClick={() => setSelectedId("verdict")}
              className={cn(
                "relative z-10 w-72 sm:w-96 rounded-xl border p-3 text-left transition-all duration-150",
                isVerdictSelected
                  ? "border-white bg-white text-black ring-2 ring-white/40"
                  : "border-zinc-300 bg-zinc-100 text-black hover:bg-white"
              )}
            >
              <div className="flex items-center justify-between text-[10px] font-mono uppercase mb-1">
                <span className="font-bold flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" /> Synthesized Verdict
                </span>
                <span className="px-1.5 py-0.5 rounded bg-black text-white tabular-nums">
                  conf {(session.synthesis.confidence * 100).toFixed(0)}%
                </span>
              </div>
              <p className="text-xs font-medium line-clamp-2 text-pretty">
                {session.synthesis.conclusion}
              </p>
              {session.synthesis.unresolved_disagreements?.length > 0 && (
                <div className="mt-1.5 text-[10px] font-mono text-zinc-700 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  {session.synthesis.unresolved_disagreements.length} unresolved branch(es)
                </div>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Single Node Inspector Panel (Click any node above to inspect) */}
      <section
        aria-label="Selected Node Inspector"
        className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 sm:p-4 shrink-0 max-h-56 overflow-y-auto animate-fade-in"
      >
        {selectedArg ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <AgentAvatar role={selectedArg.agent} size="sm" />
                <div>
                  <div className="text-xs font-semibold uppercase text-white flex items-center gap-2">
                    <span>{selectedArg.agent}</span>
                    <span className="text-[10px] font-mono text-zinc-400">
                      Round {selectedArg.round_num} · #{selectedArg.id}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-zinc-500">
                    {selectedArg.model_used}
                  </div>
                </div>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-zinc-300">
                conf {(selectedArg.confidence * 100).toFixed(0)}% · {selectedArg.tokens_used} tok ·{" "}
                {selectedArg.latency_ms}ms
              </div>
            </div>

            <p className="text-xs sm:text-sm font-medium text-white text-pretty">
              {selectedArg.claim}
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed text-pretty">
              {selectedArg.reasoning}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
              {selectedArg.evidence?.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black p-2.5">
                  <div className="text-[10px] font-mono uppercase text-zinc-400 mb-1 flex items-center gap-1">
                    <FileText className="w-3 h-3" /> Evidence
                  </div>
                  <ul className="space-y-1 text-zinc-300 list-disc list-inside">
                    {selectedArg.evidence.map((ev, i) => (
                      <li key={i}>{ev}</li>
                    ))}
                  </ul>
                </div>
              )}
              {selectedArg.assumptions?.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black p-2.5">
                  <div className="text-[10px] font-mono uppercase text-zinc-400 mb-1">
                    Assumptions
                  </div>
                  <ul className="space-y-1 text-zinc-300 list-disc list-inside">
                    {selectedArg.assumptions.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </div>
              )}
              {selectedArg.limitations?.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black p-2.5">
                  <div className="text-[10px] font-mono uppercase text-zinc-400 mb-1">
                    Limitations
                  </div>
                  <ul className="space-y-1 text-zinc-300 list-disc list-inside">
                    {selectedArg.limitations.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {selectedArg.rebuttals?.length > 0 && (
              <div className="space-y-1 pt-1">
                {selectedArg.rebuttals.map((reb, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-black px-3 py-2 text-xs"
                  >
                    <ArrowRight className="w-3.5 h-3.5 text-zinc-300 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <span className="font-mono font-semibold text-white uppercase text-[10px]">
                        Targets {reb.target_agent} ({reb.objection_type.replace("_", " ")})
                      </span>
                      <span className="ml-2 text-[10px] font-mono">
                        {reb.resolved ? (
                          <span className="text-emerald-400 inline-flex items-center gap-0.5">
                            <CheckCircle2 className="w-3 h-3" /> RESOLVED
                          </span>
                        ) : (
                          <span className="text-rose-400 inline-flex items-center gap-0.5">
                            <AlertTriangle className="w-3 h-3" /> OPEN
                          </span>
                        )}
                      </span>
                      <p className="text-zinc-300 mt-0.5 text-[11px]">{reb.summary}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isVerdictSelected ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase text-white flex items-center gap-1.5">
                <Scale className="w-4 h-4" /> Judge & Synthesized Verdict
              </span>
              <span className="font-mono tabular-nums text-zinc-300">
                Quality {(session.judge?.overall_quality * 100).toFixed(1)}%
              </span>
            </div>
            <p className="text-xs sm:text-sm text-white text-pretty">
              {session.synthesis.conclusion}
            </p>
            {session.judge?.verdict_rationale && (
              <p className="text-xs text-zinc-400 text-pretty">{session.judge.verdict_rationale}</p>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold uppercase text-white">Challenge Root</div>
            <p className="text-xs sm:text-sm text-zinc-200 text-pretty">
              {session?.request?.question || "Active Debate Challenge"}
            </p>
            {session?.selection && (
              <p className="text-xs text-zinc-400 text-pretty">{session.selection.rationale}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
