import React from "react";
import {
  TerminalSquare,
  ShieldAlert,
  BookOpenCheck,
  GitCompareArrows,
  Scale,
  Sparkles,
  Check,
  Minus,
} from "lucide-react";
import { cn } from "../lib/cn";

const ROLE_META = {
  proposer: {
    label: "Agent A · Proposer",
    desc: "Develops initial hypothesis & revises against verified feedback",
    Icon: TerminalSquare,
  },
  critic: {
    label: "Agent B · Critic",
    desc: "Identifies logical gaps, arithmetic errors & edge cases",
    Icon: ShieldAlert,
  },
  researcher: {
    label: "Agent C · Researcher",
    desc: "Supplies empirical evidence, constraints & SymPy checks",
    Icon: BookOpenCheck,
  },
  alternative: {
    label: "Agent D · Alternative",
    desc: "Proposes competing paradigms & architectural trade-offs",
    Icon: GitCompareArrows,
  },
  judge: {
    label: "Agent E · Judge",
    desc: "Evaluates 6 rubric dimensions & enforces evidence-first truth",
    Icon: Scale,
  },
  synthesizer: {
    label: "Agent F · Synthesizer",
    desc: "Integrates final verdict while preserving disagreements",
    Icon: Sparkles,
  },
};

export default function AgentProfiles({ session, liveArgs = [], policyArms = [] }) {
  const selection = session?.selection;
  const allArgs = [...(session?.rounds?.flatMap((r) => r.arguments) || []), ...liveArgs];

  const latestByRole = {};
  for (const arg of allArgs) {
    latestByRole[arg.agent] = arg;
  }

  return (
    <div className="space-y-3 sm:space-y-5 pb-4">
      {selection && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-2 sm:gap-3 animate-fade-slide-up">
          <div className="min-w-0">
            <h2 className="text-xs font-semibold uppercase text-zinc-200 text-balance">
              Adaptive Agent Selection Policy
            </h2>
            <p className="text-xs text-zinc-400 mt-1 text-pretty">{selection.rationale}</p>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono shrink-0">
            <span className="rounded border border-white bg-white text-black px-2.5 py-0.5 font-semibold">
              {selection.problem_type}
            </span>
            <span className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 text-zinc-300">
              {selection.complexity}
            </span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-4">
        {Object.entries(ROLE_META).map(([role, meta]) => {
          const Icon = meta.Icon;
          const isSelected = !selection || selection.selected_agents.includes(role);
          const latest = latestByRole[role];
          const confRatio = latest ? Math.min(1, Math.max(0, latest.confidence)) : 0;
          const confPct = latest ? Math.round(confRatio * 100) : null;

          return (
            <div
              key={role}
              className={cn(
                "rounded-xl border p-3 sm:p-4 animate-fade-slide-up",
                isSelected
                  ? "border-zinc-800 bg-zinc-950"
                  : "border-zinc-900 bg-black opacity-45"
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={cn(
                      "p-2 rounded-lg border shrink-0",
                      isSelected
                        ? "border-zinc-700 bg-zinc-900 text-white"
                        : "border-zinc-900 bg-black text-zinc-600"
                    )}
                  >
                    <Icon className="w-4 h-4" strokeWidth={1.75} />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-xs font-semibold text-white text-balance">{meta.label}</h3>
                    <p className="text-[11px] text-zinc-400 mt-0.5 text-pretty">{meta.desc}</p>
                  </div>
                </div>
                {isSelected ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-black bg-white px-2 py-0.5 rounded shrink-0">
                    <Check className="w-3 h-3" /> ACTIVE
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-500 border border-zinc-800 px-2 py-0.5 rounded shrink-0">
                    <Minus className="w-3 h-3" /> PRUNED
                  </span>
                )}
              </div>

              <div className="mt-4 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className="text-zinc-500">CONFIDENCE</span>
                  <span className="text-zinc-200">{confPct !== null ? `${confPct}%` : "—"}</span>
                </div>
                <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
                  <div
                    className="h-full w-full bg-white origin-left transition-transform duration-200 ease-out"
                    style={{ transform: `scaleX(${confRatio})` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-500 pt-1">
                  <span className="truncate">{latest?.model_used || "standby"}</span>
                  <span>{latest ? `${latest.tokens_used} tok` : ""}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {policyArms.length > 0 && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 animate-fade-in">
          <h3 className="text-xs font-semibold uppercase text-zinc-200 text-balance mb-3">
            Learned UCB1 Selection Arm Weights
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left font-mono tabular-nums">
              <thead className="text-zinc-500 border-b border-zinc-800">
                <tr>
                  <th className="py-2 pr-4">Arm ID</th>
                  <th className="py-2 pr-4">Domain</th>
                  <th className="py-2 pr-4">Pulls</th>
                  <th className="py-2">Avg Reward</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900">
                {policyArms.map((arm) => (
                  <tr key={arm.arm_id} className="hover:bg-zinc-900/50">
                    <td className="py-2 pr-4 text-white">{arm.arm_id}</td>
                    <td className="py-2 pr-4 text-zinc-400">{arm.problem_type}</td>
                    <td className="py-2 pr-4 text-zinc-300">{arm.pulls}</td>
                    <td className="py-2 text-white font-semibold">{arm.avg_reward.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
