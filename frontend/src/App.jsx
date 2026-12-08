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
} from "lucide-react";
import { fetchHealth, fetchModelStatus, listDebates, listPolicyArms } from "./api/client";
import DebateRoom from "./components/DebateRoom";
import AgentProfiles from "./components/AgentProfiles";
import ArgumentMap from "./components/ArgumentMap";
import RoundTimeline from "./components/RoundTimeline";
import JudgePanel from "./components/JudgePanel";
import ResearchDashboard from "./components/ResearchDashboard";
import { DEFAULT_FREE_PRESETS } from "./components/FreeApiConfigCard";
import { cn } from "./lib/cn";

const STORAGE_KEY = "debate_ai_free_api_config";

const TABS = [
  { id: "room", label: "Debate Room", Icon: Terminal },
  { id: "agents", label: "Agents", Icon: Users },
  { id: "map", label: "Argument Map", Icon: GitFork },
  { id: "timeline", label: "Timeline", Icon: History },
  { id: "judge", label: "Judge & Verdict", Icon: Scale },
  { id: "research", label: "Benchmarks", Icon: BarChart2 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("room");
  const [session, setSession] = useState(null);
  const [history, setHistory] = useState([]);
  const [liveArgs, setLiveArgs] = useState([]);
  const [policyArms, setPolicyArms] = useState([]);
  const [health, setHealth] = useState(null);
  const [modelStatus, setModelStatus] = useState(null);
  const [isComputing, setIsComputing] = useState(false);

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

  const refreshData = async () => {
    try {
      const [h, ms, hist, arms] = await Promise.all([
        fetchHealth(),
        fetchModelStatus(),
        listDebates(20),
        listPolicyArms(),
      ]);
      setHealth(h);
      setModelStatus(ms);
      setHistory(hist);
      setPolicyArms(arms);
    } catch {
      // Backend might still be starting
    }
  };

  useEffect(() => {
    refreshData();
  }, []);

  return (
    <div className="min-h-dvh lg:h-dvh bg-black text-zinc-100 flex flex-col lg:overflow-hidden">
      {/* Top Monochrome Command Bar */}
      <header className="border-b border-zinc-800/90 bg-zinc-950/95 backdrop-blur shrink-0 z-30">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 shrink-0">
            <div className="h-8 w-8 rounded-md bg-white text-black flex items-center justify-center font-mono text-xs font-bold shadow-sm">
              DA
            </div>
            <div className="hidden sm:block leading-tight">
              <h1 className="text-sm font-semibold text-white text-balance">
                DEBATE AI
              </h1>
              <p className="text-[10px] font-mono uppercase text-zinc-500">
                Multi-Agent Reasoning
              </p>
            </div>
          </div>

          <nav
            role="tablist"
            aria-label="Workspace sections"
            className="flex items-center gap-1 overflow-x-auto py-1"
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

          <div className="hidden md:flex items-center gap-2 text-[11px] font-mono tabular-nums shrink-0">
            {isComputing && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white text-black font-semibold animate-fade-in"
              >
                <Radio className="w-3 h-3 animate-pulse" strokeWidth={2} />
                COMPUTING
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-900/90 text-zinc-300">
              <Cpu className="w-3.5 h-3.5 text-zinc-400" strokeWidth={1.75} />
              {health
                ? `${modelStatus?.gpu?.cuda_available ? modelStatus.gpu.device_name.replace("NVIDIA GeForce ", "") : "CPU"} · ${health.storage_backend}`
                : "Connecting..."}
            </span>
          </div>
        </div>
      </header>

      {/* Single-Screen Workspace Container */}
      <main className="max-w-[1600px] w-full mx-auto px-4 sm:px-6 py-4 flex-1 min-h-0 flex flex-col">
        {activeTab === "room" && (
          <DebateRoom
            session={session}
            setSession={setSession}
            history={history}
            onSelectHistory={(s) => {
              setSession(s);
              setLiveArgs([]);
            }}
            liveArgs={liveArgs}
            setLiveArgs={setLiveArgs}
            onCompleted={refreshData}
            modelStatus={modelStatus}
            setIsComputing={setIsComputing}
            apiConfig={apiConfig}
            setApiConfig={setApiConfig}
          />
        )}
        {activeTab !== "room" && (
          <div className="flex-1 min-h-0 overflow-y-auto pr-1 animate-fade-in">
            {activeTab === "agents" && (
              <AgentProfiles session={session} liveArgs={liveArgs} policyArms={policyArms} />
            )}
            {activeTab === "map" && <ArgumentMap session={session} liveArgs={liveArgs} />}
            {activeTab === "timeline" && <RoundTimeline session={session} />}
            {activeTab === "judge" && <JudgePanel session={session} />}
            {activeTab === "research" && (
              <ResearchDashboard modelStatus={modelStatus} apiConfig={apiConfig} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
