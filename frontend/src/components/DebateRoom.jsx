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
} from "lucide-react";
import { runDebateRest, streamDebateWebSocket } from "../api/client";
import FreeApiConfigCard from "./FreeApiConfigCard";

const PRESETS = [
  {
    label: "RTX 2050 Vision",
    question:
      "Should we use a CNN, Vision Transformer or hybrid architecture for detecting small objects on an RTX 2050?",
    constraints: "4 GB VRAM, >= 30 FPS FP16 inference",
  },
  {
    label: "GSM8K Math",
    question:
      "A bakery makes 24 croissants per batch. It bakes 5 batches in the morning and 3 batches in the afternoon, then sells 140 croissants. How many croissants remain?",
    constraints: "Verify arithmetic step by step",
  },
  {
    label: "GPQA Science",
    question:
      "In transformer self-attention over N visual patches, how do memory and compute of standard global attention scale with N? Options: A) O(N), B) O(N log N), C) O(N^2), D) O(1).",
    constraints: "Answer with the option letter and derivation",
  },
];

const PIPELINE_PHASES = [
  { id: "classify", label: "Classify" },
  { id: "independent", label: "Round 0" },
  { id: "debate", label: "Debate" },
  { id: "judge", label: "Judge" },
  { id: "synthesize", label: "Synthesize" },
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
  setIsComputing,
  apiConfig,
  setApiConfig,
}) {
  const [question, setQuestion] = useState(PRESETS[0].question);
  const [constraints, setConstraints] = useState(PRESETS[0].constraints);
  const [mode, setMode] = useState("hybrid_full");
  const [modelStrategy, setModelStrategy] = useState("simulator");
  const [diversityMode, setDiversityMode] = useState("hybrid");
  const [maxRounds, setMaxRounds] = useState(3);
  const [tokenBudget, setTokenBudget] = useState(4500);
  const [running, setRunning] = useState(false);

  // Live background calculation telemetry
  const [activePhase, setActivePhase] = useState(null);
  const [phaseLabel, setPhaseLabel] = useState("");
  const [thinkingAgent, setThinkingAgent] = useState(null);
  const [thinkingStartedAt, setThinkingStartedAt] = useState(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveTokens, setLiveTokens] = useState(0);
  const [liveCalls, setLiveCalls] = useState(0);
  const [liveSelection, setLiveSelection] = useState(null);
  const [verificationChecks, setVerificationChecks] = useState([]);
  const [statusLog, setStatusLog] = useState([]);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!running || !thinkingStartedAt) {
      setElapsedSec(0);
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

    const needsApi = modelStrategy === "api" || modelStrategy === "hybrid";
    const hasFrontendKey = Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";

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
          if (msg.type === "session_started") {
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
  const tokenPct = Math.min(100, Math.round((shownTokens / Math.max(1, Number(tokenBudget))) * 100));
  const currentPhaseIdx = PIPELINE_PHASES.findIndex((p) => p.id === activePhase);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-0">
      {/* LEFT RAIL: Composer + Recent Sessions */}
      <div className="lg:col-span-4 xl:col-span-4 flex flex-col gap-3 min-h-0 lg:overflow-y-auto pr-0.5">
        <form
          onSubmit={handleRun}
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-zinc-400" strokeWidth={1.8} />
              Challenge Input
            </span>
            <div className="flex flex-wrap gap-1">
              {PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.label}
                  onClick={() => {
                    setQuestion(p.question);
                    setConstraints(p.constraints);
                  }}
                  className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-800 bg-zinc-900 hover:border-zinc-500 hover:text-white text-zinc-400 transition"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <textarea
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Enter a technical, mathematical, coding, or scientific problem..."
            className="w-full rounded-lg bg-black border border-zinc-800 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-white transition"
          />

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="col-span-2">
              <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                Constraints
              </label>
              <input
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div>
              <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                Experiment Mode
              </label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
              >
                <option value="hybrid_full">E6 · Full Proposed</option>
                <option value="adaptive_fixed">E5 · Adaptive Fixed</option>
                <option value="structured">E4 · Structured</option>
                <option value="fixed_debate">E3 · Fixed Debate</option>
                <option value="independent">E2 · Independent</option>
                <option value="single_llm">E1 · Single LLM</option>
              </select>
            </div>

            <div>
              <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                Model Backend
              </label>
              <select
                value={modelStrategy}
                onChange={(e) => setModelStrategy(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
              >
                <option value="simulator">Simulator (Instant)</option>
                <option value="shared_local">
                  RTX 2050 4-bit {modelStatus?.strategies_ready?.shared_local ? "✓" : ""}
                </option>
                <option value="hybrid">Hybrid Local + API</option>
                <option value="api">External API</option>
              </select>
            </div>

            <div>
              <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                Diversity
              </label>
              <select
                value={diversityMode}
                onChange={(e) => setDiversityMode(e.target.value)}
                className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
              >
                <option value="hybrid">Diverse Models</option>
                <option value="same_model">Same Model</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                  Rounds
                </label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={maxRounds}
                  onChange={(e) => setMaxRounds(e.target.value)}
                  className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 font-mono"
                />
              </div>
              <div>
                <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                  Tokens
                </label>
                <input
                  type="number"
                  min={500}
                  max={20000}
                  step={250}
                  value={tokenBudget}
                  onChange={(e) => setTokenBudget(e.target.value)}
                  className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1.5 text-zinc-200 font-mono"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={running}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 px-4 py-2 text-xs font-semibold transition-all duration-150"
          >
            {running ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Executing Reasoning Pipeline...</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Launch Debate</span>
              </>
            )}
          </button>
        </form>

        <FreeApiConfigCard
          presets={modelStatus?.free_llm_presets}
          apiConfig={apiConfig}
          setApiConfig={setApiConfig}
          onConfigured={() => {
            if (modelStrategy === "simulator") {
              setModelStrategy("api");
            }
          }}
        />

        {/* Compact Session History */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 flex-1 min-h-[160px] flex flex-col">
          <div className="flex items-center justify-between mb-2.5 shrink-0">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-zinc-500" strokeWidth={1.8} />
              Sessions ({history.length})
            </h3>
          </div>
          {history.length === 0 ? (
            <p className="text-xs text-zinc-600 my-auto text-center">No prior sessions saved.</p>
          ) : (
            <div className="space-y-1.5 overflow-y-auto pr-1 flex-1">
              {history.map((item) => {
                const selected = session?.session_id === item.session_id;
                return (
                  <button
                    key={item.session_id}
                    onClick={() => onSelectHistory(item)}
                    className={`w-full text-left rounded-lg border px-3 py-2 transition-all duration-150 ${
                      selected
                        ? "border-white bg-zinc-900 text-white"
                        : "border-zinc-800/80 bg-black/60 hover:border-zinc-600 text-zinc-300"
                    }`}
                  >
                    <div className="text-xs font-medium line-clamp-1">{item.request.question}</div>
                    <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500 mt-1">
                      <span>{item.request.mode} · {item.request.model_strategy}</span>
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
      <div className="lg:col-span-8 xl:col-span-8 flex flex-col gap-3 min-h-0 lg:overflow-y-auto pr-0.5">
        {/* Background Model Calculation Telemetry Panel */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="relative flex items-center justify-center">
                {running && (
                  <span className="absolute inset-0 rounded-full border border-white animate-pulse-ring" />
                )}
                <Activity
                  className={`w-4 h-4 ${running ? "text-white" : "text-zinc-500"}`}
                  strokeWidth={1.8}
                />
              </div>
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  Background Model Execution
                </h3>
                <p className="text-[11px] font-mono text-zinc-500">
                  {running
                    ? phaseLabel || "Orchestrating agents..."
                    : session
                    ? `Completed in ${(session.metrics.total_latency_ms / 1000).toFixed(2)}s · Stop: ${session.metrics.stop_reason}`
                    : "Idle · Ready to execute"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 text-[11px] font-mono">
              <div className="px-2.5 py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                Tokens: <span className="text-white font-semibold">{shownTokens}</span>/{tokenBudget}
              </div>
              <div className="px-2.5 py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                Calls: <span className="text-white font-semibold">{shownCalls}</span>/{callBudget}
              </div>
              {session?.metrics && (
                <div className="px-2.5 py-1 rounded border border-zinc-800 bg-black text-zinc-300">
                  Conv:{" "}
                  <span className="text-white font-semibold">
                    {(session.metrics.convergence_score * 100).toFixed(0)}%
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* 5-Stage Pipeline Stepper */}
          <div className="grid grid-cols-5 gap-1.5">
            {PIPELINE_PHASES.map((p, idx) => {
              const isDone =
                session?.status === "completed" ||
                (currentPhaseIdx > idx && activePhase !== null);
              const isCurrent = running && activePhase === p.id;
              return (
                <div
                  key={p.id}
                  className={`rounded-md border px-2 py-1.5 text-[11px] font-mono flex items-center justify-between transition-all duration-200 ${
                    isCurrent
                      ? "border-white bg-white text-black font-semibold"
                      : isDone
                      ? "border-zinc-700 bg-zinc-900 text-zinc-200"
                      : "border-zinc-900 bg-black text-zinc-600"
                  }`}
                >
                  <span className="truncate">{p.label}</span>
                  {isCurrent ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* Token Budget Bar */}
          <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
            <div
              className={`h-full bg-white transition-all duration-500 ease-out ${
                running ? "shimmer-bar" : ""
              }`}
              style={{ width: `${tokenPct}%` }}
            />
          </div>

          {/* Active Background Model Computation Banner */}
          {running && thinkingAgent && (
            <div className="rounded-lg border border-zinc-700 bg-zinc-900/90 p-3 flex flex-wrap items-center justify-between gap-2 shimmer-bar animate-fade-in">
              <div className="flex items-center gap-2.5">
                <Cpu className="w-4 h-4 text-white animate-pulse shrink-0" strokeWidth={1.8} />
                <div className="text-xs">
                  <span className="font-semibold text-white uppercase tracking-wide">
                    {thinkingAgent.agent}
                  </span>
                  <span className="text-zinc-400"> (Round {thinkingAgent.round_num})</span>
                  <span className="mx-2 text-zinc-600">·</span>
                  <span className="font-mono text-zinc-300">{thinkingAgent.model_name}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-mono text-zinc-200">
                <Clock className="w-3.5 h-3.5 text-zinc-400" />
                <span>{elapsedSec}s</span>
              </div>
            </div>
          )}

          {/* Adaptive Selection & SymPy Background Checks */}
          {(activeSelection || verificationChecks.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
              {activeSelection && (
                <div className="rounded-lg border border-zinc-800 bg-black/80 px-3 py-2">
                  <div className="font-mono uppercase text-[10px] text-zinc-500 mb-0.5">
                    Adaptive Router ({activeSelection.problem_type} · {activeSelection.complexity})
                  </div>
                  <div className="text-zinc-300 truncate">
                    Active: {activeSelection.selected_agents.join(", ")}
                  </div>
                </div>
              )}
              {verificationChecks.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black/80 px-3 py-2">
                  <div className="font-mono uppercase text-[10px] text-zinc-500 mb-0.5 flex items-center gap-1">
                    <Calculator className="w-3 h-3" /> SymPy / AST Grounding
                  </div>
                  <div className="text-zinc-200 font-mono truncate">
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
                onClick={() => setShowLog((v) => !v)}
                className="text-[11px] font-mono text-zinc-400 hover:text-white inline-flex items-center gap-1 transition"
              >
                {showLog ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                <span>Background Event Trace ({statusLog.length})</span>
              </button>
              {showLog && (
                <div className="mt-2 rounded-lg border border-zinc-800 bg-black p-2.5 max-h-32 overflow-y-auto space-y-1 font-mono text-[11px] animate-fade-in">
                  {statusLog.map((entry, idx) => (
                    <div key={idx} className="text-zinc-400 flex gap-2">
                      <span className="text-zinc-600 shrink-0">{entry.ts}</span>
                      <span className="text-zinc-300">{entry.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-xl border border-zinc-400 bg-zinc-950 p-3.5 text-xs text-white flex items-center gap-2 animate-fade-in">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Final Synthesized Verdict Banner */}
        {session?.synthesis && (
          <div className="rounded-xl border border-white bg-white text-black p-4 space-y-2 animate-fade-slide-up shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles className="w-4 h-4" strokeWidth={2} />
                Final Synthesized Answer
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-black text-white">
                conf {(session.synthesis.confidence * 100).toFixed(0)}% ·{" "}
                {session.metrics.total_tokens} tok · {session.metrics.rounds_executed} rnds
              </span>
            </div>
            <p className="text-sm font-medium leading-relaxed">{session.synthesis.conclusion}</p>
            {session.synthesis.extracted_answer && (
              <div className="text-xs font-mono">
                Answer: <span className="font-bold underline">{session.synthesis.extracted_answer}</span>
              </div>
            )}
            {session.synthesis.unresolved_disagreements?.length > 0 && (
              <div className="text-xs text-zinc-700 flex items-center gap-1.5 pt-1 border-t border-zinc-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {session.synthesis.unresolved_disagreements.length} unresolved disagreement(s)
                  preserved in Judge & Verdict.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Live Structured Argument Stream */}
        <div className="space-y-2.5 pb-2">
          {displayedArgs.length === 0 && !running && (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 p-10 text-center text-xs text-zinc-500">
              Select a preset or enter a problem on the left and click{" "}
              <span className="text-white font-semibold">Launch Debate</span> to watch agents reason,
              challenge, verify, and synthesize in real time.
            </div>
          )}

          {displayedArgs.map((arg) => (
            <div
              key={arg.id}
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2 hover:border-zinc-700 transition-colors animate-fade-slide-up"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded border uppercase ${
                      AGENT_BADGE_STYLE[arg.agent] || "bg-zinc-900 text-zinc-200 border-zinc-700"
                    }`}
                  >
                    {arg.agent}
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500">R{arg.round_num}</span>
                  <span className="text-[11px] font-mono text-zinc-600">{arg.model_used}</span>
                </div>
                <div className="text-[11px] font-mono text-zinc-400">
                  conf {(arg.confidence * 100).toFixed(0)}% · {arg.tokens_used} tok ·{" "}
                  {arg.latency_ms} ms
                </div>
              </div>

              <p className="text-sm font-medium text-white leading-snug">{arg.claim}</p>
              <p className="text-xs text-zinc-400 leading-relaxed">{arg.reasoning}</p>

              {arg.evidence?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {arg.evidence.map((ev, idx) => (
                    <span
                      key={idx}
                      className="text-[11px] font-mono bg-black border border-zinc-800 text-zinc-300 px-2 py-0.5 rounded"
                    >
                      {ev}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}

          {/* Shimmer Loading Card While Next Agent Computes */}
          {running && thinkingAgent && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 shimmer-bar animate-fade-in">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono uppercase px-2.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-300">
                  {thinkingAgent.agent} · computing
                </span>
                <span className="text-[11px] font-mono text-zinc-500">{elapsedSec}s</span>
              </div>
              <div className="h-3.5 w-3/4 rounded bg-zinc-900" />
              <div className="h-2.5 w-full rounded bg-zinc-900/80" />
              <div className="h-2.5 w-5/6 rounded bg-zinc-900/60" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
