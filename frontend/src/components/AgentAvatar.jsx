import React from "react";
import { cn } from "../lib/cn";

/**
 * Distinct geometric monochrome avatars for each specialized agent role.
 * Every agent gets a unique silhouette, emblem SVG, and role label.
 */
const AVATAR_CONFIG = {
  proposer: {
    code: "A",
    name: "Proposer",
    container: "bg-white text-black border-white rounded-lg",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
        <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
      </svg>
    ),
  },
  critic: {
    code: "B",
    name: "Critic",
    container: "bg-zinc-950 text-white border-white rounded-full",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2l7 4v6c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6l7-4z" />
        <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" />
      </svg>
    ),
  },
  researcher: {
    code: "C",
    name: "Researcher",
    container: "bg-zinc-900 text-white border-zinc-400 rounded-xl",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="6.5" />
        <path d="M20 20l-4.2-4.2" />
        <circle cx="11" cy="11" r="2" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  alternative: {
    code: "D",
    name: "Alternative",
    container: "bg-black text-zinc-100 border-zinc-500 border-dashed rounded-lg",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="18" cy="6" r="2.5" />
        <circle cx="12" cy="18" r="2.5" />
        <path d="M6 8.5v2a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-2M12 14.5v1" />
      </svg>
    ),
  },
  judge: {
    code: "E",
    name: "Judge",
    container: "bg-zinc-200 text-black border-white rounded-full ring-1 ring-zinc-600 ring-offset-1 ring-offset-black",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v17M5 20h14M6 7h12" />
        <path d="M6 7l-2.5 5h5L6 7zM18 7l-2.5 5h5L18 7z" />
      </svg>
    ),
  },
  synthesizer: {
    code: "F",
    name: "Synthesizer",
    container: "bg-white text-black border-white rounded-xl",
    renderSvg: () => (
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2v5M12 17v5M2 12h5M17 12h5M4.9 4.9l3.5 3.5M15.6 15.6l3.5 3.5M19.1 4.9l-3.5 3.5M8.4 15.6l-3.5 3.5" />
        <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
};

export default function AgentAvatar({ role, size = "md", className = "" }) {
  const cfg = AVATAR_CONFIG[role] || AVATAR_CONFIG.proposer;
  const sizeClass =
    size === "sm"
      ? "w-7 h-7"
      : size === "lg"
      ? "w-10 h-10"
      : "w-8 h-8";

  return (
    <div
      title={`${cfg.name} (Agent ${cfg.code})`}
      aria-label={`${cfg.name} avatar`}
      className={cn(
        "relative inline-flex items-center justify-center border shrink-0 select-none",
        sizeClass,
        cfg.container,
        className
      )}
    >
      {cfg.renderSvg()}
      <span
        className={cn(
          "absolute -bottom-1 -right-1 px-1 rounded text-[8px] font-mono font-bold leading-tight border",
          role === "proposer" || role === "judge" || role === "synthesizer"
            ? "bg-black text-white border-zinc-700"
            : "bg-white text-black border-black"
        )}
      >
        {cfg.code}
      </span>
    </div>
  );
}
