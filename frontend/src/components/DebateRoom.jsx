import React, { useEffect, useState } from "react";
import {
  Play,
  Loader2,
  History,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  Activity,
  ChevronDown,
  ChevronUp,
  Calculator,
  Sparkles,
  Layers,
  Clock,
  SlidersHorizontal,
} from "lucide-react";
import { runDebateRest, streamDebateWebSocket } from "../api/client";
import { cn } from "../lib/cn";

const PRESETS = [
  {
    label: "RTX 2050",
    question:
      "Should we use a CNN, Vision Transformer or hybrid architecture for detecting small objects on an RTX 2050?",
    constraints: "4 GB VRAM, >= 30 FPS FP16 inference",
  },
  {
    label: "GSM8K",
    question:
      "A bakery makes 24 croissants per batch. It bakes 5 batches in the morning and 3 batches in the afternoon, then sells 140 croissants. How many croissants remain?",
    constraints: "Verify arithmetic step by step",
  },
  {
    label: "GPQA",
    question:
      "In transformer self-attention over N visual patches, how do memory and compute of standard global attention scale with N? Options: A) O(N), B) O(N log N), C) O(N^2), D) O(1).",
    constraints: "Answer with the option letter and derivation",
  },
];

const PIPELINE_PHASES = [
  { id: "classify", label: "Classify", shortLabel: "Clsf" },
  { id: "independent", label: "Round 0", shortLabel: "R0" },
  { id: "debate", label: "Debate", shortLabel: "Dbt" },
  { id: "judge", label: "Judge", shortLabel: "Jdg" },
  { id: "synthesize", label: "Synthesize", shortLabel: "Syn" },
];

const AGENT_BADGE_STYLE = {
  proposer: "bg-white text-black border-white",
  critic: "bg-zinc-900 text-white border-zinc-400",
  researcher: "bg-zinc-900 text-zinc-100 border-zinc-600",
  alternative: "bg-zinc-950 text-zinc-300 border-zinc-700 border-dashed",
  judge: "bg-zinc-200 text-black border-zinc-200",
  synthesizer: "bg-white text-black border-white",
};

export default function DebateRoom({
  session,
  setSession,
  history,
  onSelectHistory,
  liveArgs,
  setLiveArgs,
  onCompleted,
  modelStatus,
  health,
  setIsComputing,
  apiConfig,
  onOpenSettings,
}) {
  const [question, setQuestion] = useState(PRESETS[0].question);
  const [constraints, setConstraints] = useState(PRESETS[0].constraints);
  const [mode, setMode] = useState("hybrid_full");
  const [modelStrategy, setModelStrategy] = useState("simulator");
  const [diversityMode, setDiversityMode] = useState("hybrid");
  const [maxRounds, setMaxRounds] = useState(3);
  const [tokenBudget, setTokenBudget] = useState(4500);
  const [running, setRunning] = useState(false);

  const [showMobileOptions, setShowMobileOptions] = useState(false);
  const [showMobileSessions, setShowMobileSessions] = useState(false);
  const [autoSelectedStrategy, setAutoSelectedStrategy] = useState(false);

  useEffect(() => {
    if (autoSelectedStrategy || !modelStatus) return;
    const hasFrontendKey =
      Boolean(apiConfig?.api_key?.trim()) ||
      (apiConfig?.provider_id === "ollama" && (modelStatus?.ollama_models?.length || 0) > 0);
    if (hasFrontendKey) {
      setModelStrategy("api");
    } else if (modelStatus?.default_strategy && modelStatus.default_strategy !== "simulator") {
      setModelStrategy(modelStatus.default_strategy);
    }
    setAutoSelectedStrategy(true);
  }, [modelStatus, apiConfig, autoSelectedStrategy]);

  const [activePhase, setActivePhase] = useState(null);
  const [phaseLabel, setPhaseLabel] = useState("");
  const [thinkingAgent, setThinkingAgent] = useState(null);
  const [thinkingStartedAt, setThinkingStartedAt] = useState(null);
  const [elapsedSec, setElapsedSec] = useState("0.0");
  const [liveTokens, setLiveTokens] = useState(0);
  const [liveCalls, setLiveCalls] = useState(0);
  const [liveSelection, setLiveSelection] = useState(null);
  const [verificationChecks, setVerificationChecks] = useState([]);
  const [statusLog, setStatusLog] = useState([]);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!running || !thinkingStartedAt) {
      setElapsedSec("0.0");
      return;
    }
    const timer = setInterval(() => {
      setElapsedSec(((Date.now() - thinkingStartedAt) / 1000).toFixed(1));
    }, 100);
    return () => clearInterval(timer);
  }, [running, thinkingStartedAt]);

  const pushLog = (msg) => {
    const ts = new Date().toLocaleTimeString([], {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    setStatusLog((prev) => [...prev.slice(-24), { ts, msg }]);
  };

  const handleRun = async (e) => {
    e.preventDefault();
    if (!question.trim() || running) return;

    const needsApi = modelStrategy === "api" || modelStrategy === "hybrid";
    const hasFrontendKey =
      Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";

    if (needsApi && !hasFrontendKey) {
      setError("NO_API_KEY");
      return;
    }

    setRunning(true);
    setIsComputing?.(true);
    setError("");
    setLiveArgs([]);
    setSession(null);
    setActivePhase("classify");
    setPhaseLabel("Initializing pipeline...");
    setThinkingAgent(null);
    setThinkingStartedAt(Date.now());
    setLiveTokens(0);
    setLiveCalls(0);
    setLiveSelection(null);
    setVerificationChecks([]);
    setStatusLog([]);
    pushLog("Opening WebSocket execution stream...");

    const payload = {
      question: question.trim(),
      constraints: constraints.trim(),
      mode,
      model_strategy: modelStrategy,
      model_diversity_mode: diversityMode,
      max_rounds: Number(maxRounds),
      token_budget: Number(tokenBudget),
      call_budget: Math.max(6, Math.floor(Number(tokenBudget) / 180)),
      api_config: needsApi && hasFrontendKey ? apiConfig : null,
    };

    try {
      let finished = false;
      streamDebateWebSocket(
        payload,
        (msg) => {
          if (msg.type === "heartbeat") {
            return;
          } else if (msg.type === "session_started") {
            pushLog(`Session ${msg.data.session_id} initialized.`);
          } else if (msg.type === "phase_started") {
            setActivePhase(msg.data.phase);
            setPhaseLabel(msg.data.label);
            pushLog(msg.data.label);
          } else if (msg.type === "selection") {
            setLiveSelection(msg.data);
            pushLog(
              `Router [${msg.data.problem_type}/${msg.data.complexity}]: ${msg.data.selected_agents.join(", ")}`
            );
          } else if (msg.type === "verification_checks") {
            setVerificationChecks(msg.data.checks || []);
            pushLog(`Background SymPy verified ${msg.data.checks?.length || 0} expression(s).`);
          } else if (msg.type === "agent_thinking") {
            setThinkingAgent(msg.data);
            setThinkingStartedAt(Date.now());
            setLiveTokens(msg.data.tokens_done || 0);
            setLiveCalls(msg.data.calls_done || 0);
            pushLog(
              `Computing ${msg.data.agent.toUpperCase()} (R${msg.data.round_num}) via ${msg.data.model_name}...`
            );
          } else if (msg.type === "argument") {
            setThinkingAgent(null);
            setLiveArgs((prev) => [...prev, msg.data]);
            setLiveTokens((prev) => prev + (msg.data.tokens_used || 0));
            setLiveCalls((prev) => prev + 1);
            pushLog(
              `Completed ${msg.data.agent.toUpperCase()} — ${msg.data.tokens_used} tok, ${msg.data.latency_ms} ms`
            );
          } else if (msg.type === "round_complete") {
            pushLog(
              `Round ${msg.data.round_num} closed · stop=${msg.data.stopping?.reason} (conv ${(
                (msg.data.stopping?.convergence_score || 0) * 100
              ).toFixed(0)}%)`
            );
          } else if (msg.type === "completed") {
            finished = true;
            setSession(msg.data);
            setActivePhase("synthesize");
            setPhaseLabel("Execution completed");
            setThinkingAgent(null);
            setRunning(false);
            setIsComputing?.(false);
            pushLog("Debate pipeline finalized & persisted.");
            onCompleted?.();
          } else if (msg.type === "error") {
            finished = true;
            setError(msg.data.message);
            setThinkingAgent(null);
            setRunning(false);
            setIsComputing?.(false);
            pushLog(`Error: ${msg.data.message}`);
          }
        },
        async () => {
          if (!finished) {
            try {
              pushLog("WebSocket unavailable — running via REST fallback...");
              const res = await runDebateRest(payload);
              setSession(res);
              setActivePhase("synthesize");
              onCompleted?.();
            } catch (restErr) {
              setError(restErr.message);
            } finally {
              setThinkingAgent(null);
              setRunning(false);
              setIsComputing?.(false);
            }
          }
        }
      );
    } catch (err) {
      setError(err.message);
      setThinkingAgent(null);
      setRunning(false);
      setIsComputing?.(false);
    }
  };

  const displayedArgs =
    session?.rounds?.length > 0 ? session.rounds.flatMap((r) => r.arguments) : liveArgs;

  const activeSelection = session?.selection || liveSelection;
  const shownTokens = session?.metrics?.total_tokens ?? liveTokens;
  const shownCalls = session?.metrics?.model_calls ?? liveCalls;
  const callBudget = Math.max(6, Math.floor(Number(tokenBudget) / 180));
  const tokenRatio = Math.min(1, shownTokens / Math.max(1, Number(tokenBudget)));
  const currentPhaseIdx = PIPELINE_PHASES.findIndex((p) => p.id === activePhase);

  return (
    <div className="flex flex-col lg:grid lg:grid-cols-12 gap-2.5 sm:gap-4 flex-1 min-h-0">
      {/* LEFT RAIL (Composer + Free API + Desktop Sessions) */}
      <div className="lg:col-span-4 flex flex-col gap-2.5 sm:gap-3 min-h-0 lg:overflow-y-auto pr-0 lg:pr-0.5">
        <form
          onSubmit={handleRun}
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 space-y-2.5 sm:space-y-3 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[11px] sm:text-xs font-semibold uppercase text-zinc-200 text-balance flex items-center gap-1.5 shrink-0">
              <Layers className="w-3.5 h-3.5 text-zinc-400" strokeWidth={1.8} />
              Challenge
            </h2>
            <div className="flex items-center gap-1 overflow-x-auto py-0.5">
              {PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.label}
                  onClick={() => {
                    setQuestion(p.question);
                    setConstraints(p.constraints);
                  }}
                  className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-800 bg-zinc-900 hover:border-zinc-500 hover:text-white text-zinc-400 whitespace-nowrap transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="challenge-question" className="sr-only">
              Problem or question
            </label>
            <textarea
              id="challenge-question"
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Enter a technical, math, coding, or science problem..."
              className="w-full rounded-lg bg-black border border-zinc-800 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs text-zinc-100 placeholder:text-zinc-600 sm:min-h-[68px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            />
          </div>

          {/* Primary Controls Row */}
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div>
              <label
                htmlFor="debate-mode-select"
                className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
              >
                Mode
              </label>
              <select
                id="debate-mode-select"
                value={mode}
                onChange={(e) => setMode(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
              >
                <option value="hybrid_full">E6 · Full Proposed</option>
                <option value="adaptive_fixed">E5 · Adaptive</option>
                <option value="structured">E4 · Structured</option>
                <option value="fixed_debate">E3 · Fixed</option>
                <option value="independent">E2 · Independent</option>
                <option value="single_llm">E1 · Single LLM</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="model-backend-select"
                className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
              >
                Backend
              </label>
              <select
                id="model-backend-select"
                value={modelStrategy}
                onChange={(e) => setModelStrategy(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
              >
                <option value="simulator">Simulator (Demo)</option>
                <option value="api">
                  Free External API {apiConfig?.api_key?.trim() || apiConfig?.provider_id === "ollama" ? "✓" : ""}
                </option>
                <option
                  value="shared_local"
                  disabled={!modelStatus?.strategies_ready?.shared_local}
                >
                  RTX 2050 4-bit {modelStatus?.strategies_ready?.shared_local ? "✓" : "(Local GPU)"}
                </option>
                <option
                  value="hybrid"
                  disabled={!modelStatus?.strategies_ready?.shared_local}
                >
                  Hybrid Local+API {modelStatus?.strategies_ready?.shared_local ? "" : "(Local GPU)"}
                </option>
              </select>
            </div>
          </div>

          {/* Advanced Options: Always shown on sm+, collapsible on mobile */}
          <div
            className={cn(
              "grid-cols-2 gap-2 text-[11px]",
              showMobileOptions ? "grid animate-fade-in" : "hidden sm:grid"
            )}
          >
            <div className="col-span-2">
              <label
                htmlFor="challenge-constraints"
                className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
              >
                Constraints
              </label>
              <input
                id="challenge-constraints"
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
              />
            </div>

            <div>
              <label
                htmlFor="diversity-select"
                className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
              >
                Diversity
              </label>
              <select
                id="diversity-select"
                value={diversityMode}
                onChange={(e) => setDiversityMode(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
              >
                <option value="hybrid">Diverse Models</option>
                <option value="same_model">Same Model</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label
                  htmlFor="max-rounds-input"
                  className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
                >
                  Rounds
                </label>
                <input
                  id="max-rounds-input"
                  type="number"
                  min={1}
                  max={6}
                  value={maxRounds}
                  onChange={(e) => setMaxRounds(e.target.value)}
                  className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 font-mono tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                />
              </div>
              <div>
                <label
                  htmlFor="token-budget-input"
                  className="block text-zinc-500 mb-0.5 sm:mb-1 font-mono uppercase text-[10px]"
                >
                  Tokens
                </label>
                <input
                  id="token-budget-input"
                  type="number"
                  min={500}
                  max={20000}
                  step={250}
                  value={tokenBudget}
                  onChange={(e) => setTokenBudget(e.target.value)}
                  className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 font-mono tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={showMobileOptions}
              aria-label="Toggle advanced options"
              onClick={() => setShowMobileOptions((v) => !v)}
              className="sm:hidden inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-black px-2.5 py-2 text-[11px] font-mono text-zinc-300 hover:border-zinc-600 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>{showMobileOptions ? "Less" : "Tune"}</span>
            </button>

            <button
              type="submit"
              disabled={running}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 px-4 py-2 text-xs font-semibold transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Computing...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Launch Debate</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Desktop Session History */}
        <div className="hidden lg:flex rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 flex-1 min-h-[150px] flex-col">
          <div className="flex items-center justify-between mb-2.5 shrink-0">
            <h3 className="text-xs font-semibold uppercase text-zinc-300 text-balance flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-zinc-500" strokeWidth={1.8} />
              <span>Sessions</span>
              <span className="font-mono tabular-nums text-zinc-500">({history.length})</span>
            </h3>
          </div>
          {history.length === 0 ? (
            <p className="text-xs text-zinc-600 my-auto text-center text-pretty">
              No prior sessions saved.
            </p>
          ) : (
            <div className="space-y-1.5 overflow-y-auto pr-1 flex-1">
              {history.map((item) => {
                const selected = session?.session_id === item.session_id;
                return (
                  <button
                    key={item.session_id}
                    onClick={() => onSelectHistory(item)}
                    className={cn(
                      "w-full text-left rounded-lg border px-3 py-2 transition-transform duration-150 ease-out active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white",
                      selected
                        ? "border-white bg-zinc-900 text-white"
                        : "border-zinc-800/80 bg-black/60 hover:border-zinc-600 text-zinc-300"
                    )}
                  >
                    <div className="text-xs font-medium line-clamp-1">{item.request.question}</div>
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-500 mt-1">
                      <span>
                        {item.request.mode} · {item.request.model_strategy}
                      </span>
                      <span>{item.metrics.total_tokens} tok</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT STAGE: Background Model Telemetry + Live Debate Stream */}
      <div className="lg:col-span-8 flex flex-col gap-2.5 sm:gap-3 min-h-0 lg:overflow-y-auto pr-0 lg:pr-0.5">
        {/* Background Model Calculation Telemetry Panel */}
        <section
          aria-label="Background Model Execution"
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 space-y-2.5 sm:space-y-3 shrink-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="relative flex items-center justify-center shrink-0">
                {running && (
                  <span className="absolute inset-0 rounded-full border border-white animate-pulse-ring" />
                )}
                <Activity
                  className={cn("w-3.5 h-3.5 sm:w-4 sm:h-4", running ? "text-white" : "text-zinc-500")}
                  strokeWidth={1.8}
                />
              </div>
              <div className="min-w-0">
                <h2 className="text-[11px] sm:text-xs font-semibold uppercase text-zinc-200 text-balance">
                  Background Compute
                </h2>
                <p
                  aria-live="polite"
                  className="text-[10px] sm:text-[11px] font-mono tabular-nums text-zinc-500 truncate"
                >
                  {running
                    ? phaseLabel || "Orchestrating agents..."
                    : session
                    ? `${(session.metrics.total_latency_ms / 1000).toFixed(2)}s · Stop: ${session.metrics.stop_reason}`
                    : "Idle · Ready"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] sm:text-[11px] font-mono tabular-nums">
              <div className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                <span className="text-white font-semibold">{shownTokens}</span>/{tokenBudget} tok
              </div>
              <div className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                <span className="text-white font-semibold">{shownCalls}</span>/{callBudget} calls
              </div>
              {session?.metrics && (
                <div className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                  <span className="text-white font-semibold">
                    {(session.metrics.convergence_score * 100).toFixed(0)}%
                  </span>{" "}
                  conv
                </div>
              )}
            </div>
          </div>

          {/* 5-Stage Pipeline Stepper (short labels on mobile, full on sm+) */}
          <div className="grid grid-cols-5 gap-1 sm:gap-1.5">
            {PIPELINE_PHASES.map((p, idx) => {
              const isDone =
                session?.status === "completed" ||
                (currentPhaseIdx > idx && activePhase !== null);
              const isCurrent = running && activePhase === p.id;
              return (
                <div
                  key={p.id}
                  className={cn(
                    "rounded border px-1.5 sm:px-2 py-1 sm:py-1.5 text-[10px] sm:text-[11px] font-mono flex items-center justify-between gap-1 transition-opacity duration-150 ease-out",
                    isCurrent
                      ? "border-white bg-white text-black font-semibold"
                      : isDone
                      ? "border-zinc-700 bg-zinc-900 text-zinc-200"
                      : "border-zinc-900 bg-black text-zinc-600"
                  )}
                >
                  <span className="sm:hidden truncate">{p.shortLabel}</span>
                  <span className="hidden sm:inline truncate">{p.label}</span>
                  {isCurrent ? (
                    <Loader2 className="w-2.5 h-2.5 sm:w-3 sm:h-3 animate-spin shrink-0" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-2.5 h-2.5 sm:w-3 sm:h-3 shrink-0" />
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* Compositor-Only Token Budget Bar */}
          <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
            <div
              className={cn(
                "h-full w-full bg-white origin-left transition-transform duration-200 ease-out",
                running && "shimmer-bar"
              )}
              style={{ transform: `scaleX(${tokenRatio})` }}
            />
          </div>

          {/* Active Background Model Computation Banner */}
          {running && thinkingAgent && (
            <div className="rounded-lg border border-zinc-700 bg-zinc-900/90 p-2.5 sm:p-3 flex items-center justify-between gap-2 shimmer-bar animate-fade-in">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-white animate-pulse shrink-0" strokeWidth={1.8} />
                <div className="text-[11px] sm:text-xs min-w-0 truncate">
                  <span className="font-semibold text-white uppercase">
                    {thinkingAgent.agent}
                  </span>
                  <span className="text-zinc-400 font-mono tabular-nums">
                    {" "}
                    R{thinkingAgent.round_num}
                  </span>
                  <span className="mx-1.5 text-zinc-600">·</span>
                  <span className="font-mono text-zinc-300">{thinkingAgent.model_name}</span>
                </div>
              </div>
              <div className="flex items-center gap-1 text-[11px] sm:text-xs font-mono tabular-nums text-zinc-200 shrink-0">
                <Clock className="w-3 h-3 text-zinc-400" />
                <span>{elapsedSec}s</span>
              </div>
            </div>
          )}

          {/* Adaptive Selection & SymPy Background Checks */}
          {(activeSelection || verificationChecks.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 sm:gap-2 text-[10px] sm:text-[11px]">
              {activeSelection && (
                <div className="rounded-lg border border-zinc-800 bg-black/80 px-2.5 py-1.5 sm:px-3 sm:py-2 min-w-0">
                  <div className="font-mono uppercase text-[9px] sm:text-[10px] text-zinc-500">
                    Router ({activeSelection.problem_type} · {activeSelection.complexity})
                  </div>
                  <div className="text-zinc-300 truncate">
                    {activeSelection.selected_agents.join(", ")}
                  </div>
                </div>
              )}
              {verificationChecks.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black/80 px-2.5 py-1.5 sm:px-3 sm:py-2 min-w-0">
                  <div className="font-mono uppercase text-[9px] sm:text-[10px] text-zinc-500 flex items-center gap-1">
                    <Calculator className="w-3 h-3" /> SymPy / AST Grounding
                  </div>
                  <div className="text-zinc-200 font-mono truncate tabular-nums">
                    {verificationChecks.join(" | ")}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Toggleable Execution Telemetry Log */}
          {statusLog.length > 0 && (
            <div>
              <button
                type="button"
                aria-expanded={showLog}
                onClick={() => setShowLog((v) => !v)}
                className="text-[10px] sm:text-[11px] font-mono text-zinc-400 hover:text-white inline-flex items-center gap-1 rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
              >
                {showLog ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                <span>
                  Event Trace (<span className="tabular-nums">{statusLog.length}</span>)
                </span>
              </button>
              {showLog && (
                <div className="mt-1.5 rounded-lg border border-zinc-800 bg-black p-2 max-h-28 overflow-y-auto space-y-1 font-mono tabular-nums text-[10px] sm:text-[11px] animate-fade-in">
                  {statusLog.map((entry, idx) => (
                    <div key={idx} className="text-zinc-400 flex gap-2">
                      <span className="text-zinc-600 shrink-0">{entry.ts}</span>
                      <span className="text-zinc-300 break-words">{entry.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {health?.storage_warning && (
          <div
            role="status"
            className="rounded-xl border border-zinc-700 bg-zinc-950 p-2.5 text-[11px] font-mono text-zinc-300 flex items-center gap-2"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{health.storage_warning}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-zinc-400 bg-zinc-950 p-3 text-xs text-white flex flex-wrap items-center justify-between gap-2 animate-fade-in"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="text-pretty">
                {error === "NO_API_KEY"
                  ? "No API key configured. Add a free Groq / Gemini / OpenRouter key in Settings, or switch Backend to Simulator."
                  : error}
              </span>
            </div>
            {(error === "NO_API_KEY" || error.includes("401")) && onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="px-2.5 py-1 rounded-md bg-white text-black font-mono text-[11px] font-semibold shrink-0 hover:bg-zinc-200"
              >
                Open API Settings
              </button>
            )}
          </div>
        )}

        {/* Final Synthesized Verdict Banner */}
        {session?.synthesis && (
          <div className="rounded-xl border border-white bg-white text-black p-3 sm:p-4 space-y-1.5 sm:space-y-2 animate-fade-slide-up shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11px] sm:text-xs font-bold uppercase text-balance flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2} />
                Final Synthesized Answer
              </h3>
              <span className="text-[10px] sm:text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-black text-white">
                conf {(session.synthesis.confidence * 100).toFixed(0)}% ·{" "}
                {session.metrics.total_tokens} tok
              </span>
            </div>
            <p className="text-xs sm:text-sm font-medium leading-relaxed text-pretty">
              {session.synthesis.conclusion}
            </p>
            {session.synthesis.extracted_answer && (
              <div className="text-[11px] sm:text-xs font-mono tabular-nums">
                Answer: <span className="font-bold underline">{session.synthesis.extracted_answer}</span>
              </div>
            )}
            {session.synthesis.unresolved_disagreements?.length > 0 && (
              <div className="text-[11px] sm:text-xs text-zinc-700 flex items-center gap-1.5 pt-1 border-t border-zinc-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="tabular-nums">
                  {session.synthesis.unresolved_disagreements.length} unresolved disagreement(s) in Judge tab.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Live Structured Argument Stream */}
        <div className="space-y-2 sm:space-y-2.5 pb-1">
          {displayedArgs.length === 0 && !running && (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 p-6 sm:p-10 text-center text-xs text-zinc-500">
              <p className="text-pretty">
                Tap <span className="text-white font-semibold">Launch Debate</span> to watch agents reason, challenge, verify, and synthesize live.
              </p>
            </div>
          )}

          {displayedArgs.map((arg) => (
            <article
              key={arg.id}
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 space-y-1.5 sm:space-y-2 animate-fade-slide-up"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                  <span
                    className={cn(
                      "text-[10px] sm:text-[11px] font-mono font-semibold px-2 py-0.5 rounded border uppercase",
                      AGENT_BADGE_STYLE[arg.agent] || "bg-zinc-900 text-zinc-200 border-zinc-700"
                    )}
                  >
                    {arg.agent}
                  </span>
                  <span className="text-[10px] sm:text-[11px] font-mono tabular-nums text-zinc-500">
                    R{arg.round_num}
                  </span>
                  <span className="text-[10px] sm:text-[11px] font-mono text-zinc-600 truncate">
                    {arg.model_used}
                  </span>
                </div>
                <div className="text-[10px] sm:text-[11px] font-mono tabular-nums text-zinc-400">
                  {(arg.confidence * 100).toFixed(0)}% · {arg.tokens_used} tok · {arg.latency_ms}ms
                </div>
              </div>

              <p className="text-xs sm:text-sm font-medium text-white leading-snug text-pretty">
                {arg.claim}
              </p>
              <p className="text-[11px] sm:text-xs text-zinc-400 leading-relaxed text-pretty">
                {arg.reasoning}
              </p>

              {arg.evidence?.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {arg.evidence.map((ev, idx) => (
                    <span
                      key={idx}
                      className="text-[10px] sm:text-[11px] font-mono bg-black border border-zinc-800 text-zinc-300 px-2 py-0.5 rounded"
                    >
                      {ev}
                    </span>
                  ))}
                </div>
              )}
            </article>
          ))}

          {/* Structural Skeleton Card While Next Agent Computes */}
          {running && thinkingAgent && (
            <div
              aria-hidden="true"
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4 space-y-2.5 shimmer-bar animate-fade-in"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] sm:text-[11px] font-mono uppercase px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-300">
                  {thinkingAgent.agent} · computing
                </span>
                <span className="text-[10px] sm:text-[11px] font-mono tabular-nums text-zinc-500">
                  {elapsedSec}s
                </span>
              </div>
              <div className="h-3 w-3/4 rounded bg-zinc-900" />
              <div className="h-2.5 w-full rounded bg-zinc-900/80" />
              <div className="h-2.5 w-5/6 rounded bg-zinc-900/60" />
            </div>
          )}
        </div>

        {/* Mobile Collapsible Recent Sessions Drawer (Placed after Debate Feed) */}
        <div className="lg:hidden rounded-xl border border-zinc-800 bg-zinc-950 p-3 shrink-0">
          <button
            type="button"
            aria-expanded={showMobileSessions}
            onClick={() => setShowMobileSessions((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-semibold uppercase text-zinc-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white rounded"
          >
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-zinc-500" />
              Recent Sessions (<span className="font-mono tabular-nums">{history.length}</span>)
            </span>
            {showMobileSessions ? (
              <ChevronUp className="w-4 h-4 text-zinc-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-zinc-400" />
            )}
          </button>

          {showMobileSessions && (
            <div className="mt-2.5 space-y-1.5 max-h-56 overflow-y-auto animate-fade-in">
              {history.length === 0 ? (
                <p className="text-xs text-zinc-600 py-2 text-center">No prior sessions saved.</p>
              ) : (
                history.map((item) => (
                  <button
                    key={item.session_id}
                    onClick={() => {
                      onSelectHistory(item);
                      setShowMobileSessions(false);
                    }}
                    className={cn(
                      "w-full text-left rounded-lg border px-2.5 py-2",
                      session?.session_id === item.session_id
                        ? "border-white bg-zinc-900 text-white"
                        : "border-zinc-800 bg-black text-zinc-300"
                    )}
                  >
                    <div className="text-xs font-medium line-clamp-1">{item.request.question}</div>
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-500 mt-0.5">
                      <span>{item.request.mode}</span>
                      <span>{item.metrics.total_tokens} tok</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
