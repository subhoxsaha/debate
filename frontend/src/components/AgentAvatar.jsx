import React, { useState } from "react";
import { cn } from "../lib/cn";

const REALISTIC_AVATARS = {
  proposer: {
    code: "A",
    name: "Proposer",
    src: "/avatars/proposer.jpg",
    ring: "border-sky-400/80 bg-sky-950",
    badge: "bg-sky-500 text-white border-sky-200",
  },
  critic: {
    code: "B",
    name: "Critic",
    src: "/avatars/critic.jpg",
    ring: "border-rose-400/80 bg-rose-950",
    badge: "bg-rose-500 text-white border-rose-200",
  },
  researcher: {
    code: "C",
    name: "Researcher",
    src: "/avatars/researcher.jpg",
    ring: "border-emerald-400/80 bg-emerald-950",
    badge: "bg-emerald-500 text-white border-emerald-200",
  },
  alternative: {
    code: "D",
    name: "Alternative",
    src: "/avatars/alternative.jpg",
    ring: "border-amber-400/80 bg-amber-950",
    badge: "bg-amber-500 text-black border-amber-200",
  },
  judge: {
    code: "E",
    name: "Judge",
    src: "/avatars/judge.jpg",
    ring: "border-violet-400/80 bg-violet-950",
    badge: "bg-violet-500 text-white border-violet-200",
  },
  synthesizer: {
    code: "F",
    name: "Synthesizer",
    src: "/avatars/synthesizer.jpg",
    ring: "border-indigo-400/80 bg-indigo-950",
    badge: "bg-indigo-500 text-white border-indigo-200",
  },
};

export default function AgentAvatar({ role, size = "md", className = "" }) {
  const cfg = REALISTIC_AVATARS[role] || REALISTIC_AVATARS.proposer;
  const [imgError, setImgError] = useState(false);

  const sizeClass =
    size === "sm"
      ? "w-8 h-8"
      : size === "lg"
      ? "w-12 h-12"
      : "w-9 h-9";

  return (
    <div
      title={`${cfg.name} (Agent ${cfg.code})`}
      className={cn(
        "relative inline-flex items-center justify-center rounded-full border-2 p-0.5 shrink-0 select-none shadow-sm",
        sizeClass,
        cfg.ring,
        className
      )}
    >
      <div className="w-full h-full rounded-full overflow-hidden bg-zinc-900 flex items-center justify-center">
        {!imgError ? (
          <img
            src={cfg.src}
            alt={`${cfg.name} portrait avatar`}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <span className="font-mono text-xs font-bold text-white">{cfg.code}</span>
        )}
      </div>
      <span
        className={cn(
          "absolute -bottom-0.5 -right-0.5 px-1 rounded-full text-[8px] font-mono font-bold leading-tight border shadow",
          cfg.badge
        )}
      >
        {cfg.code}
      </span>
    </div>
  );
}
