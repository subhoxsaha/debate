import React, { useState } from "react";
import { cn } from "../lib/cn";

const AVATAR_SPECS = {
  proposer: {
    code: "A",
    name: "Proposer",
    webp: "/avatars/proposer.webp",
    jpg: "/avatars/proposer.jpg",
    ring: "border-sky-400/80 bg-sky-950",
    badge: "bg-sky-500 text-white border-sky-200",
  },
  critic: {
    code: "B",
    name: "Critic",
    webp: "/avatars/critic.webp",
    jpg: "/avatars/critic.jpg",
    ring: "border-rose-400/80 bg-rose-950",
    badge: "bg-rose-500 text-white border-rose-200",
  },
  researcher: {
    code: "C",
    name: "Researcher",
    webp: "/avatars/researcher.webp",
    jpg: "/avatars/researcher.jpg",
    ring: "border-emerald-400/80 bg-emerald-950",
    badge: "bg-emerald-500 text-white border-emerald-200",
  },
  alternative: {
    code: "D",
    name: "Alternative",
    webp: "/avatars/alternative.webp",
    jpg: "/avatars/alternative.jpg",
    ring: "border-amber-400/80 bg-amber-950",
    badge: "bg-amber-500 text-black border-amber-200",
  },
  judge: {
    code: "E",
    name: "Judge",
    webp: "/avatars/judge.webp",
    jpg: "/avatars/judge.jpg",
    ring: "border-violet-400/80 bg-violet-950",
    badge: "bg-violet-500 text-white border-violet-200",
  },
  synthesizer: {
    code: "F",
    name: "Synthesizer",
    webp: "/avatars/synthesizer.webp",
    jpg: "/avatars/synthesizer.jpg",
    ring: "border-indigo-400/80 bg-indigo-950",
    badge: "bg-indigo-500 text-white border-indigo-200",
  },
};

const SIZE_MAP = {
  sm: { cls: "w-8 h-8", px: 32 },
  md: { cls: "w-9 h-9", px: 36 },
  lg: { cls: "w-12 h-12", px: 48 },
};

export default function AgentAvatar({ role, size = "md", className = "" }) {
  const cfg = AVATAR_SPECS[role] || AVATAR_SPECS.proposer;
  const { cls, px } = SIZE_MAP[size] || SIZE_MAP.md;
  const [loaded, setLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  return (
    <div
      title={`${cfg.name} (Agent ${cfg.code})`}
      className={cn(
        "relative inline-flex items-center justify-center rounded-full border-2 p-0.5 shrink-0 select-none shadow-sm",
        cls,
        cfg.ring,
        className
      )}
    >
      <div className="relative w-full h-full rounded-full overflow-hidden bg-zinc-900 flex items-center justify-center">
        {/* Instant monogram placeholder visible until lightweight WebP/JPG finishes decoding */}
        <span
          aria-hidden="true"
          className={cn(
            "font-mono text-[11px] font-bold text-zinc-300 transition-opacity duration-150",
            !imgError && loaded ? "opacity-0" : "opacity-100"
          )}
        >
          {cfg.code}
        </span>

        {!imgError && (
          <picture className="absolute inset-0 w-full h-full">
            <source srcSet={cfg.webp} type="image/webp" />
            <img
              ref={(el) => {
                if (el?.complete && el.naturalWidth > 0 && !loaded) {
                  setLoaded(true);
                }
              }}
              src={cfg.jpg}
              alt={`${cfg.name} avatar`}
              width={px}
              height={px}
              decoding="async"
              fetchPriority="high"
              onLoad={() => setLoaded(true)}
              onError={() => setImgError(true)}
              className={cn(
                "w-full h-full object-cover transition-opacity duration-150 ease-out",
                loaded ? "opacity-100" : "opacity-0"
              )}
            />
          </picture>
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
