import React, { useState } from "react";
import { Clock, StopCircle, Play } from "lucide-react";
import AgentAvatar from "./AgentAvatar";
import { cn } from "../lib/cn";

export default function RoundTimeline({ session }) {
  const rounds = session?.rounds || [];
  const [selectedIdx, setSelectedIdx] = useState(0);

  if (rounds.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
        <p className="text-pretty">
          No rounds recorded yet. Run a debate or select a saved session from the Debate Room to replay rounds.
        </p>
      </div>
    );
  }

  const activeIdx = Math.min(selectedIdx, rounds.length - 1);
  const current = rounds[activeIdx];

  return (
    <div className="space-y-3 sm:space-y-5 pb-4 animate-fade-in">
      <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-0.5" role="group" aria-label="Round selector">
        {rounds.map((r, idx) => {
          const active = idx === activeIdx;
          return (
            <button
              key={r.round_num}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedIdx(idx)}
              className={cn(
                "px-2.5 sm:px-3.5 py-1.5 rounded-md text-[11px] sm:text-xs font-mono tabular-nums font-medium border whitespace-nowrap transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white flex items-center gap-1.5",
                active
                  ? "bg-white text-black border-white"
                  : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-500 hover:text-white"
              )}
            >
              <Play className="w-3 h-3" />
              Round {r.round_num} ({r.phase})
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Convergence</div>
          <div className="text-base sm:text-xl font-mono tabular-nums font-semibold text-white mt-0.5 sm:mt-1">
            {current.stopping ? `${(current.stopping.convergence_score * 100).toFixed(1)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Novelty</div>
          <div className="text-base sm:text-xl font-mono tabular-nums font-semibold text-white mt-0.5 sm:mt-1">
            {current.stopping ? `${(current.stopping.novelty_ratio * 100).toFixed(1)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Round Cost</div>
          <div className="text-base sm:text-xl font-mono tabular-nums font-semibold text-white mt-0.5 sm:mt-1">
            {current.round_tokens}{" "}
            <span className="text-[10px] sm:text-xs font-normal text-zinc-500">
              tok
            </span>
          </div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3.5">
          <div className="text-[10px] font-mono uppercase text-zinc-500 flex items-center gap-1">
            <StopCircle className="w-3 h-3" /> Stop Rule
          </div>
          <div className="text-xs sm:text-sm font-mono font-semibold text-zinc-200 mt-1 truncate">
            {current.stopping?.reason || "continue"}
          </div>
        </div>
      </div>

      {current.stopping?.explanation && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-xs text-zinc-300 flex items-center gap-2.5">
          <Clock className="w-4 h-4 text-zinc-400 shrink-0" />
          <p className="text-pretty">{current.stopping.explanation}</p>
        </div>
      )}

      <div className="space-y-3">
        {current.arguments.map((arg) => (
          <article
            key={arg.id}
            className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 animate-fade-slide-up"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-2">
              <div className="flex items-center gap-2">
                <AgentAvatar role={arg.agent} size="sm" />
                <span className="font-mono font-semibold uppercase text-white">
                  {arg.agent}
                </span>
              </div>
              <span className="font-mono tabular-nums text-zinc-500">
                {arg.model_used} · {arg.tokens_used} tok · conf {(arg.confidence * 100).toFixed(0)}%
              </span>
            </div>
            <p className="text-sm text-white font-medium text-pretty">{arg.claim}</p>
            <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed text-pretty">
              {arg.reasoning}
            </p>
          </article>
        ))}
      </div>
    </div>
  );
}
