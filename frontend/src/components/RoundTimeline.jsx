import React, { useState } from "react";
import { Clock, StopCircle, Play } from "lucide-react";

export default function RoundTimeline({ session }) {
  const rounds = session?.rounds || [];
  const [selectedIdx, setSelectedIdx] = useState(0);

  if (rounds.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
        No rounds recorded yet. Run a debate or select a saved session from the Debate Room to replay rounds.
      </div>
    );
  }

  const activeIdx = Math.min(selectedIdx, rounds.length - 1);
  const current = rounds[activeIdx];

  return (
    <div className="space-y-5 pb-4 animate-fade-in">
      <div className="flex flex-wrap items-center gap-2">
        {rounds.map((r, idx) => (
          <button
            key={r.round_num}
            onClick={() => setSelectedIdx(idx)}
            className={`px-3.5 py-1.5 rounded-md text-xs font-mono font-medium border transition-all duration-150 flex items-center gap-2 ${
              idx === activeIdx
                ? "bg-white text-black border-white"
                : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-500 hover:text-white"
            }`}
          >
            <Play className="w-3 h-3" />
            Round {r.round_num} ({r.phase})
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Convergence Score</div>
          <div className="text-xl font-mono font-semibold text-white mt-1">
            {current.stopping ? `${(current.stopping.convergence_score * 100).toFixed(1)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Evidence Novelty</div>
          <div className="text-xl font-mono font-semibold text-white mt-1">
            {current.stopping ? `${(current.stopping.novelty_ratio * 100).toFixed(1)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Round Cost</div>
          <div className="text-xl font-mono font-semibold text-white mt-1">
            {current.round_tokens}{" "}
            <span className="text-xs font-normal text-zinc-500">tok ({current.round_latency_ms} ms)</span>
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500 flex items-center gap-1">
            <StopCircle className="w-3 h-3" /> Stopping Rule
          </div>
          <div className="text-sm font-mono font-semibold text-zinc-200 mt-1.5 truncate">
            {current.stopping?.reason || "continue"}
          </div>
        </div>
      </div>

      {current.stopping?.explanation && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-xs text-zinc-300 flex items-center gap-2.5">
          <Clock className="w-4 h-4 text-zinc-400 shrink-0" />
          <span>{current.stopping.explanation}</span>
        </div>
      )}

      <div className="space-y-3">
        {current.arguments.map((arg) => (
          <div
            key={arg.id}
            className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 animate-fade-slide-up"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-2">
              <span className="font-mono font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-white text-black">
                {arg.agent}
              </span>
              <span className="font-mono text-zinc-500">
                {arg.model_used} · {arg.tokens_used} tok · conf {(arg.confidence * 100).toFixed(0)}%
              </span>
            </div>
            <p className="text-sm text-white font-medium">{arg.claim}</p>
            <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">{arg.reasoning}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
