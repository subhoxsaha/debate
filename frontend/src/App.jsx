import React, { useEffect, useState } from "react";
import {
  Terminal,
  Users,
  GitFork,
  History,
  Scale,
  BarChart2,
  Cpu,
  Radio,
  Settings,
  X,
} from "lucide-react";
import DebateRoom from "./components/DebateRoom";
import AgentProfiles from "./components/AgentProfiles";
import ArgumentMap from "./components/ArgumentMap";
import RoundTimeline from "./components/RoundTimeline";
import JudgePanel from "./components/JudgePanel";
import ResearchDashboard from "./components/ResearchDashboard";
import FreeApiConfigCard, { DEFAULT_FREE_PRESETS } from "./components/FreeApiConfigCard";
import { usePersistentDebates } from "./hooks/usePersistentDebates";
import { cn } from "./lib/cn";

const STORAGE_KEY = "debate_ai_free_api_config";

const TABS = [
  { id: "room", label: "Debate Room", shortLabel: "Room", Icon: Terminal },
  { id: "agents", label: "Agents", shortLabel: "Agents", Icon: Users },
  { id: "map", label: "Argument Map", shortLabel: "Map", Icon: GitFork },
  { id: "timeline", label: "Timeline", shortLabel: "Rounds", Icon: History },
  { id: "judge", label: "Judge & Verdict", shortLabel: "Judge", Icon: Scale },
  { id: "research", label: "Benchmarks", shortLabel: "Bench", Icon: BarChart2 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("room");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [apiConfig, setApiConfig] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {
      // Ignore storage errors
    }
    const first = DEFAULT_FREE_PRESETS[0];
    return {
      provider_id: first.id,
      base_url: first.base_url,
      model: first.models[0].id,
      api_key: "",
    };
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(apiConfig));
    } catch {
      // Ignore storage errors
    }
  }, [apiConfig]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settingsOpen]);

  const workspace = usePersistentDebates(apiConfig);
  const { health, modelStatus, session, liveArgs, policyArms, isComputing, queuedCount, runningCount, activeBenchmarkJob } = workspace;

  const hasApiKey = Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";

  const gpuLabel = health
    ? `${
        modelStatus?.gpu?.cuda_available
          ? modelStatus.gpu.device_name.replace("NVIDIA GeForce ", "")
          : "CPU"
      } · ${health.storage_backend}`
    : "Connecting...";

  const queuePillLabel = (() => {
    const parts = [];
    if (runningCount > 0) parts.push(`${runningCount} RUN`);
    if (queuedCount > 0) parts.push(`${queuedCount} Q`);
    if (activeBenchmarkJob) {
      parts.push(`BENCH ${Math.round((activeBenchmarkJob.progress || 0) * 100)}%`);
    }
    return parts.join(" · ") || "COMPUTING";
  })();

  return (
    <div className="h-dvh bg-black text-zinc-100 flex flex-col overflow-hidden">
      {/* Top Monochrome Command Bar */}
      <header className="border-b border-zinc-800/90 bg-zinc-950/95 backdrop-blur shrink-0 z-30">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-6 h-11 sm:h-14 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <picture>
              <source srcSet="/app-icon.webp" type="image/webp" />
              <img
                src="/app-icon.png"
                alt="DEBATE AI logo"
                width={32}
                height={32}
                decoding="async"
                className="h-7 w-7 sm:h-8 sm:w-8 rounded-lg object-cover shadow-sm border border-zinc-700/80"
              />
            </picture>
            <div className="leading-tight">
              <h1 className="text-xs sm:text-sm font-semibold text-white text-balance">
                DEBATE AI
              </h1>
              <p className="hidden sm:block text-[10px] font-mono uppercase text-zinc-500">
                Multi-Agent Reasoning
              </p>
            </div>
          </div>

          {/* Desktop Navigation Tabs */}
          <nav
            role="tablist"
            aria-label="Workspace sections"
            className="hidden md:flex items-center gap-1 overflow-x-auto py-1"
          >
            {TABS.map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-transform duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white active:scale-[0.98]",
                    active
                      ? "bg-white text-black shadow-sm"
                      : "text-zinc-400 hover:text-white hover:bg-zinc-900"
                  )}
                >
                  <Icon className="w-3.5 h-3.5" strokeWidth={1.8} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 text-[10px] sm:text-[11px] font-mono tabular-nums shrink-0">
            {isComputing && (
              <button
                type="button"
                role="status"
                aria-live="polite"
                onClick={() =>
                  setActiveTab(activeBenchmarkJob && runningCount === 0 && queuedCount === 0 ? "research" : "room")
                }
                title="Active background jobs continue even if you switch tabs or refresh"
                className="inline-flex items-center gap-1 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-white text-black font-semibold animate-fade-in hover:bg-zinc-200"
              >
                <Radio className="w-2.5 h-2.5 sm:w-3 sm:h-3 animate-pulse" strokeWidth={2} />
                <span className="hidden sm:inline">{queuePillLabel}</span>
                <span className="sm:hidden">{runningCount + queuedCount || "RUN"}</span>
              </button>
            )}

            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-900/90 text-zinc-300">
              <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{gpuLabel}</span>
            </span>

            {/* Navbar Settings Button -> Free LLM API Modal */}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="API settings"
              aria-expanded={settingsOpen}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-md border text-[11px] font-mono transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white",
                hasApiKey
                  ? "border-zinc-600 bg-zinc-900 text-white hover:border-white"
                  : "border-zinc-800 bg-black text-zinc-300 hover:border-zinc-500 hover:text-white"
              )}
            >
              <Settings className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
              <span className="hidden xs:inline">
                {hasApiKey ? apiConfig.provider_id.toUpperCase() : "API"}
              </span>
              {hasApiKey && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
            </button>
          </div>
        </div>
      </header>

      {/* Single-Screen Workspace Container */}
      <main className="max-w-[1600px] w-full mx-auto px-2.5 sm:px-6 py-2.5 sm:py-3.5 flex-1 min-h-0 flex flex-col">
        {activeTab === "room" && (
          <DebateRoom
            workspace={workspace}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
        {activeTab !== "room" && (
          <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 sm:pr-1 animate-fade-in">
            {activeTab === "agents" && (
              <AgentProfiles session={session} liveArgs={liveArgs} policyArms={policyArms} />
            )}
            {activeTab === "map" && <ArgumentMap session={session} liveArgs={liveArgs} />}
            {activeTab === "timeline" && <RoundTimeline session={session} />}
            {activeTab === "judge" && <JudgePanel session={session} />}
            {activeTab === "research" && (
              <ResearchDashboard
                modelStatus={modelStatus}
                apiConfig={apiConfig}
                onOpenSettings={() => setSettingsOpen(true)}
                benchmarkJobs={workspace.benchmarkJobs}
                benchmarkRuns={workspace.benchmarkRuns}
                activeBenchmarkJob={workspace.activeBenchmarkJob}
                enqueueBenchmark={workspace.enqueueBenchmark}
                cancelBenchmark={workspace.cancelBenchmark}
              />
            )}
          </div>
        )}
      </main>

      {/* Mobile Compact Bottom Tab Bar (In-flow shrink-0 so chat composer never overlaps) */}
      <nav
        role="tablist"
        aria-label="Mobile navigation"
        className="md:hidden shrink-0 z-30 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-6 h-13">
          {TABS.map(({ id, shortLabel, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(id)}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 py-1.5 text-[10px] font-medium transition-transform duration-150 ease-out active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white",
                  active ? "text-black bg-white" : "text-zinc-400 hover:text-white"
                )}
              >
                <Icon className="w-3.5 h-3.5" strokeWidth={1.8} />
                <span className="truncate leading-none">{shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Navbar Settings Modal: Free LLM API Configuration */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4 animate-fade-in"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="API Settings"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-950 p-4 sm:p-5 shadow-2xl space-y-4 animate-fade-slide-up"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono uppercase text-zinc-400">
                Settings · {gpuLabel}
              </span>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
                className="p-1.5 rounded-md border border-zinc-800 bg-black text-zinc-400 hover:text-white hover:border-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <FreeApiConfigCard
              presets={modelStatus?.free_llm_presets}
              apiConfig={apiConfig}
              setApiConfig={setApiConfig}
            />

            <div className="flex justify-end pt-1 border-t border-zinc-900">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="rounded-md border border-zinc-700 bg-zinc-900 hover:bg-white hover:text-black px-3.5 py-1.5 text-xs font-medium text-white transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
