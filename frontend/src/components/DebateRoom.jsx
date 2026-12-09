import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Loader2,
  History,
  CheckCircle2,
  AlertTriangle,
  Activity,
  ChevronDown,
  ChevronUp,
  Calculator,
  Sparkles,
  Clock,
  SlidersHorizontal,
  Plus,
  X,
  Layers,
  ShieldAlert,
} from "lucide-react";
import AgentAvatar from "./AgentAvatar";
import { cn } from "../lib/cn";

const DRAFT_QUESTION_KEY = "debate_ai_draft_question";
const DRAFT_CONSTRAINTS_KEY = "debate_ai_draft_constraints";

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
  { id: "classify", label: "Classify", shortLabel: "Clsf" },
  { id: "independent", label: "Round 0", shortLabel: "R0" },
  { id: "debate", label: "Debate", shortLabel: "Dbt" },
  { id: "judge", label: "Judge", shortLabel: "Jdg" },
  { id: "synthesize", label: "Synthesize", shortLabel: "Syn" },
];

const ALL_ROLES = ["proposer", "critic", "researcher", "alternative", "judge", "synthesizer"];

function readDraft(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

export default function DebateRoom({ workspace, onOpenSettings }) {
  const {
    session,
    history,
    historyLoading,
    loadingMoreHistory,
    hasMoreHistory,
    loadingSessionId,
    debateJobs,
    watchedJob,
    liveArgs,
    submittedPrompt,
    activePhase,
    phaseLabel,
    thinkingAgent,
    liveTokens,
    liveCalls,
    liveSelection,
    verificationChecks,
    fallbackNotices,
    statusLog,
    error,
    setError,
    transportMode,
    running,
    modelStatus,
    health,
    submitDebate,
    cancelJob,
    selectJob,
    selectHistorySession,
    loadMoreHistory,
    resetForNewDebate,
    apiConfig,
  } = workspace;

  const [question, setQuestion] = useState(() => readDraft(DRAFT_QUESTION_KEY));
  const [constraints, setConstraints] = useState(() => readDraft(DRAFT_CONSTRAINTS_KEY));
  const [mode, setMode] = useState("hybrid_full");
  const [modelStrategy, setModelStrategy] = useState("simulator");
  const [diversityMode, setDiversityMode] = useState("hybrid");
  const [maxRounds, setMaxRounds] = useState(3);
  const [tokenBudget, setTokenBudget] = useState(4500);
  const [allowFallback, setAllowFallback] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [showOpts, setShowOpts] = useState(false);
  const [showSessionsDrawer, setShowSessionsDrawer] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [autoSelectedStrategy, setAutoSelectedStrategy] = useState(false);
  const [thinkingStartedAt, setThinkingStartedAt] = useState(null);
  const [elapsedSec, setElapsedSec] = useState("0.0");

  const threadEndRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_QUESTION_KEY, question);
      localStorage.setItem(DRAFT_CONSTRAINTS_KEY, constraints);
    } catch {
      // Ignore storage errors
    }
  }, [question, constraints]);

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

  useEffect(() => {
    if (thinkingAgent) {
      setThinkingStartedAt(Date.now());
    } else {
      setThinkingStartedAt(null);
      setElapsedSec("0.0");
    }
  }, [thinkingAgent?.agent, thinkingAgent?.round_num]);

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

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [liveArgs.length, thinkingAgent, session?.synthesis]);

  const handleNewDebate = () => {
    resetForNewDebate();
    setQuestion("");
    setConstraints("");
  };

  const handleEnqueueDebate = async (promptText, promptConstraints) => {
    const q = (promptText ?? question).trim();
    const c = (promptConstraints ?? constraints).trim();
    if (!q || submitting) return;

    const needsApi = modelStrategy === "api" || modelStrategy === "hybrid";
    const hasFrontendKey =
      Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";

    if (needsApi && !hasFrontendKey && !allowFallback) {
      setError("NO_API_KEY");
      return;
    }

    setSubmitting(true);
    setShowOpts(false);
    setError("");
    try {
      const payload = {
        question: q,
        constraints: c,
        mode,
        model_strategy: modelStrategy,
        model_diversity_mode: diversityMode,
        max_rounds: Number(maxRounds),
        token_budget: Number(tokenBudget),
        call_budget: Math.max(6, Math.floor(Number(tokenBudget) / 180)),
        api_config: needsApi && hasFrontendKey ? apiConfig : null,
        allow_fallback: allowFallback,
      };
      setQuestion("");
      setConstraints("");
      await submitDebate(payload);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitForm = (e) => {
    e.preventDefault();
    handleEnqueueDebate();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleEnqueueDebate();
    }
  };

  const activeQueueJobs = debateJobs.filter(
    (j) => j.status === "running" || j.status === "queued"
  );

  // Build unified sidebar list (active queue jobs first, then non-duplicate completed/historical sessions)
  const queuedSessionIds = new Set(activeQueueJobs.map((j) => j.session_id));
  const pastSessions = history.filter((s) => !queuedSessionIds.has(s.session_id));

  const displayedArgs =
    session?.rounds?.length > 0 ? session.rounds.flatMap((r) => r.arguments) : liveArgs;

  const activePrompt = session
    ? {
        question: session.request.question,
        constraints: session.request.constraints,
        mode: session.request.mode,
        modelStrategy: session.request.model_strategy,
      }
    : submittedPrompt;

  const activeSelection = session?.selection || liveSelection;
  const shownTokens = session?.metrics?.total_tokens ?? liveTokens;
  const shownCalls = session?.metrics?.model_calls ?? liveCalls;
  const callBudget = Math.max(6, Math.floor(Number(tokenBudget) / 180));
  const tokenRatio = Math.min(1, shownTokens / Math.max(1, Number(tokenBudget)));
  const currentPhaseIdx = PIPELINE_PHASES.findIndex((p) => p.id === activePhase);
  const isQueuedView = watchedJob?.status === "queued";
  const hasConversation = Boolean(activePrompt || displayedArgs.length > 0 || running || loadingSessionId);

  return (
    <div className="flex flex-1 min-h-0 gap-3 relative">
      {/* Desktop Sessions & Queue Sidebar (Compact Left Rail) */}
      <aside className="hidden lg:flex w-64 xl:w-72 shrink-0 flex-col rounded-xl border border-zinc-800 bg-zinc-950 p-3 min-h-0">
        <div className="flex items-center justify-between gap-2 pb-2.5 mb-2 border-b border-zinc-900 shrink-0">
          <span className="text-xs font-semibold uppercase text-zinc-300 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-zinc-500" />
            Queue &amp; Sessions{" "}
            <span className="font-mono tabular-nums text-zinc-500">
              ({activeQueueJobs.length + pastSessions.length})
            </span>
          </span>
          <button
            type="button"
            onClick={handleNewDebate}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white text-black hover:bg-zinc-200 text-[10px] font-mono font-semibold"
          >
            <Plus className="w-3 h-3" /> New
          </button>
        </div>

        <div className="space-y-2 overflow-y-auto pr-0.5 flex-1">
          {activeQueueJobs.length > 0 && (
            <div className="space-y-1.5 pb-2 border-b border-zinc-900">
              <div className="text-[10px] font-mono uppercase text-zinc-500 flex items-center gap-1">
                <Layers className="w-3 h-3" /> Background Queue ({activeQueueJobs.length})
              </div>
              {activeQueueJobs.map((job) => {
                const selected = watchedJob?.job_id === job.job_id;
                return (
                  <div
                    key={job.job_id}
                    className={cn(
                      "rounded-lg border px-2.5 py-2 transition-colors",
                      selected
                        ? "border-white bg-zinc-900 text-white"
                        : "border-zinc-800 bg-black/80 hover:border-zinc-600 text-zinc-300"
                    )}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => selectJob(job)}
                        className="text-left flex-1 min-w-0"
                      >
                        <div className="text-xs font-medium line-clamp-1">{job.question}</div>
                        <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-zinc-400 mt-1">
                          <span
                            className={cn(
                              "px-1.5 py-0.2 rounded font-semibold",
                              job.status === "running"
                                ? "bg-white text-black"
                                : "border border-zinc-700 text-zinc-300"
                            )}
                          >
                            {job.status === "running" ? "RUN" : `Q#${job.queue_position}`}
                          </span>
                          <span className="truncate">{job.mode}</span>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => cancelJob(job.job_id)}
                        aria-label={`Cancel job ${job.job_id}`}
                        className="p-0.5 rounded text-zinc-500 hover:text-white shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {historyLoading && pastSessions.length === 0 && activeQueueJobs.length === 0 ? (
            <div className="space-y-2 py-1" aria-label="Loading previous chats">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-zinc-900 bg-black/70 px-2.5 py-2.5 space-y-1.5 animate-pulse"
                >
                  <div className="h-3 w-4/5 rounded bg-zinc-800" />
                  <div className="flex justify-between">
                    <div className="h-2.5 w-14 rounded bg-zinc-900" />
                    <div className="h-2.5 w-10 rounded bg-zinc-900" />
                  </div>
                </div>
              ))}
              <p className="text-[10px] font-mono text-zinc-500 text-center pt-1">
                Loading previous chats...
              </p>
            </div>
          ) : pastSessions.length === 0 && activeQueueJobs.length === 0 ? (
            <p className="text-xs text-zinc-600 py-8 text-center text-pretty">
              No saved debates yet.
            </p>
          ) : (
            <>
              {pastSessions.map((item) => {
                const selected = session?.session_id === item.session_id && !running;
                const isItemLoading = loadingSessionId === item.session_id;
                return (
                  <button
                    key={item.session_id}
                    onClick={() => selectHistorySession(item)}
                    className={cn(
                      "w-full text-left rounded-lg border px-2.5 py-2 transition-transform duration-150 ease-out active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white",
                      selected || isItemLoading
                        ? "border-white bg-zinc-900 text-white"
                        : "border-zinc-900 bg-black/70 hover:border-zinc-700 text-zinc-300"
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-medium line-clamp-1">
                        {item.request.question}
                      </span>
                      {isItemLoading && (
                        <Loader2 className="w-3 h-3 animate-spin text-white shrink-0" />
                      )}
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-500 mt-1">
                      <span>{item.request.mode}</span>
                      <span>
                        {isItemLoading
                          ? "Loading..."
                          : item.status !== "completed"
                          ? item.status.toUpperCase()
                          : `${item.metrics.total_tokens} tok`}
                      </span>
                    </div>
                  </button>
                );
              })}

              {hasMoreHistory && (
                <button
                  type="button"
                  onClick={loadMoreHistory}
                  disabled={loadingMoreHistory}
                  className="w-full rounded-lg border border-zinc-800 bg-black hover:border-zinc-600 py-1.5 text-[10px] font-mono text-zinc-300 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {loadingMoreHistory ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>Loading older chats...</span>
                    </>
                  ) : (
                    <span>Load older chats</span>
                  )}
                </button>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Main Chat-First Column */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {/* Compact Top Chat Utility Bar */}
        <div className="flex items-center justify-between gap-2 pb-2 shrink-0 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowSessionsDrawer((v) => !v)}
              className="lg:hidden inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-950 text-[11px] font-mono text-zinc-300 hover:border-zinc-600"
            >
              <History className="w-3 h-3" />
              <span>
                {activeQueueJobs.length > 0
                  ? `Queue (${activeQueueJobs.length}) · Hist (${pastSessions.length})`
                  : `Sessions (${pastSessions.length})`}
              </span>
            </button>
            {hasConversation && (
              <button
                type="button"
                onClick={handleNewDebate}
                className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white text-black text-[11px] font-mono font-semibold"
              >
                <Plus className="w-3 h-3" /> New
              </button>
            )}
          </div>

          {hasConversation && (
            <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-mono tabular-nums ml-auto">
              {running && (
                <span className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-200 uppercase">
                  {transportMode === "poll" ? "POLL FALLBACK" : "WS LIVE"}
                </span>
              )}
              <span className="px-2 py-0.5 rounded border border-zinc-800 bg-zinc-950 text-zinc-300">
                <span className="text-white font-semibold">{shownTokens}</span>/{tokenBudget} tok
              </span>
              <span className="px-2 py-0.5 rounded border border-zinc-800 bg-zinc-950 text-zinc-300">
                <span className="text-white font-semibold">{shownCalls}</span>/{callBudget} calls
              </span>
              {session?.metrics && (
                <span className="hidden sm:inline-block px-2 py-0.5 rounded border border-zinc-800 bg-zinc-950 text-zinc-300">
                  <span className="text-white font-semibold">
                    {(session.metrics.convergence_score * 100).toFixed(0)}%
                  </span>{" "}
                  conv
                </span>
              )}
            </div>
          )}
        </div>

        {/* Active Background Queue Bar (Desktop & Mobile quick switcher when >= 1 active job) */}
        {activeQueueJobs.length > 0 && (
          <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 shrink-0">
            <span className="text-[10px] font-mono uppercase text-zinc-500 shrink-0 flex items-center gap-1">
              <Layers className="w-3 h-3" /> Queue:
            </span>
            {activeQueueJobs.map((job) => {
              const selected = watchedJob?.job_id === job.job_id;
              return (
                <div
                  key={`pill-${job.job_id}`}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border pl-2 pr-1 py-0.5 text-[10px] font-mono shrink-0",
                    selected
                      ? "border-white bg-white text-black font-semibold"
                      : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-500"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => selectJob(job)}
                    className="inline-flex items-center gap-1 max-w-[180px]"
                  >
                    <span className="uppercase shrink-0">
                      {job.status === "running" ? "RUN" : `Q#${job.queue_position}`}
                    </span>
                    <span className="truncate opacity-80">{job.question}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => cancelJob(job.job_id)}
                    aria-label={`Cancel queued job ${job.job_id}`}
                    className="p-0.5 rounded-full hover:bg-zinc-800 hover:text-white"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Mobile Sessions & Queue Drawer Overlay */}
        {showSessionsDrawer && (
          <div className="lg:hidden mb-2 rounded-xl border border-zinc-700 bg-zinc-950 p-3 space-y-2 max-h-60 overflow-y-auto animate-fade-in shrink-0">
            <div className="flex items-center justify-between text-xs font-semibold text-white">
              <span>Queue &amp; Recent Sessions</span>
              <button
                type="button"
                onClick={() => setShowSessionsDrawer(false)}
                aria-label="Close sessions"
                className="p-1 text-zinc-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {activeQueueJobs.map((job) => (
              <div
                key={`mob-${job.job_id}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-700 bg-black px-2.5 py-2"
              >
                <button
                  type="button"
                  onClick={() => {
                    selectJob(job);
                    setShowSessionsDrawer(false);
                  }}
                  className="text-left flex-1 min-w-0"
                >
                  <div className="text-xs font-medium text-white line-clamp-1">{job.question}</div>
                  <div className="text-[10px] font-mono text-zinc-400">
                    {job.status === "running" ? "RUNNING" : `QUEUED #${job.queue_position}`} · {job.mode}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => cancelJob(job.job_id)}
                  className="p-1 text-zinc-400 hover:text-white"
                  aria-label="Cancel job"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            {historyLoading && pastSessions.length === 0 && activeQueueJobs.length === 0 ? (
              <div className="space-y-1.5 py-1" aria-label="Loading previous chats">
                {[0, 1, 2].map((idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-zinc-800 bg-black px-2.5 py-2 space-y-1 animate-pulse"
                  >
                    <div className="h-3 w-4/5 rounded bg-zinc-800" />
                    <div className="h-2.5 w-1/3 rounded bg-zinc-900" />
                  </div>
                ))}
              </div>
            ) : pastSessions.length === 0 && activeQueueJobs.length === 0 ? (
              <p className="text-xs text-zinc-500 py-2 text-center">No saved sessions.</p>
            ) : (
              <>
                {pastSessions.map((item) => {
                  const isItemLoading = loadingSessionId === item.session_id;
                  return (
                    <button
                      key={item.session_id}
                      onClick={() => {
                        selectHistorySession(item);
                        setShowSessionsDrawer(false);
                      }}
                      className={cn(
                        "w-full text-left rounded-lg border px-2.5 py-2",
                        (session?.session_id === item.session_id && !running) || isItemLoading
                          ? "border-white bg-zinc-900 text-white"
                          : "border-zinc-800 bg-black text-zinc-300"
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-medium line-clamp-1">
                          {item.request.question}
                        </span>
                        {isItemLoading && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
                      </div>
                      <div className="flex justify-between text-[10px] font-mono tabular-nums text-zinc-500 mt-0.5">
                        <span>{item.request.mode}</span>
                        <span>{isItemLoading ? "Loading..." : `${item.metrics.total_tokens} tok`}</span>
                      </div>
                    </button>
                  );
                })}
                {hasMoreHistory && (
                  <button
                    type="button"
                    onClick={loadMoreHistory}
                    disabled={loadingMoreHistory}
                    className="w-full rounded-lg border border-zinc-800 bg-black py-1.5 text-[10px] font-mono text-zinc-300 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {loadingMoreHistory ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Loading older chats...</span>
                      </>
                    ) : (
                      <span>Load older chats</span>
                    )}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {health?.storage_warning && (
          <div
            role="status"
            className="mb-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-[11px] font-mono text-zinc-300 flex items-center gap-2 shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{health.storage_warning}</span>
          </div>
        )}

        {/* Scrollable Chat Thread Area */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 sm:pr-1 space-y-2.5 sm:space-y-3">
          {/* Empty Welcome State with Distinct Agent Avatars + Quick Prompts */}
          {!hasConversation && (
            <div className="h-full flex flex-col items-center justify-center text-center px-3 py-6 space-y-4 animate-fade-in">
              <div className="flex items-center justify-center gap-3 sm:gap-4 flex-wrap">
                {ALL_ROLES.map((r) => (
                  <div key={r} className="flex flex-col items-center gap-1">
                    <AgentAvatar role={r} size="lg" />
                    <span className="text-[10px] font-mono capitalize text-zinc-400">{r}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-1 max-w-lg">
                <h2 className="text-sm sm:text-base font-semibold text-white text-balance">
                  Multi-Agent Debate &amp; Reasoning
                </h2>
                <p className="text-xs text-zinc-400 text-pretty">
                  Submit problems to the persistent queue — agents keep debating and complete on the server even if you switch screens, refresh, or close the tab, with automatic model and transport fallbacks.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 w-full max-w-2xl">
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setQuestion(p.question);
                      setConstraints(p.constraints);
                    }}
                    className="text-left rounded-xl border border-zinc-800 bg-zinc-950 hover:border-zinc-500 p-2.5 sm:p-3 transition-transform duration-150 ease-out active:scale-[0.98]"
                  >
                    <div className="text-[11px] font-mono font-semibold text-white">{p.label}</div>
                    <div className="text-[11px] text-zinc-400 line-clamp-2 mt-1 text-pretty">
                      {p.question}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* User Submitted Challenge Bubble */}
          {activePrompt && (
            <div className="flex justify-end animate-fade-slide-up">
              <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl rounded-tr-sm border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 space-y-1">
                <p className="text-xs sm:text-sm text-white leading-relaxed text-pretty">
                  {activePrompt.question}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-400">
                  <span className="px-1.5 py-0.5 rounded bg-black border border-zinc-800">
                    {activePrompt.mode}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-black border border-zinc-800">
                    {activePrompt.modelStrategy}
                  </span>
                  {activePrompt.constraints && (
                    <span className="truncate max-w-[220px]">{activePrompt.constraints}</span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Background Model Compute Strip (Inside Conversation Flow) */}
          {hasConversation && (
            <section
              aria-label="Background Compute Pipeline"
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3 space-y-2 animate-fade-in"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Activity
                    className={cn(
                      "w-3.5 h-3.5 shrink-0",
                      running ? "text-white animate-pulse" : "text-zinc-500"
                    )}
                  />
                  <span className="text-[11px] font-mono text-zinc-300 truncate">
                    {running
                      ? phaseLabel || "Running agents..."
                      : session
                      ? `${(session.metrics.total_latency_ms / 1000).toFixed(2)}s · stop: ${session.metrics.stop_reason}`
                      : phaseLabel || "Pipeline ready"}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {running && watchedJob?.job_id && (
                    <button
                      type="button"
                      onClick={() => cancelJob(watchedJob.job_id)}
                      className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-700 bg-black text-zinc-300 hover:border-white hover:text-white"
                    >
                      Cancel
                    </button>
                  )}
                  {statusLog.length > 0 && (
                    <button
                      type="button"
                      aria-expanded={showTrace}
                      onClick={() => setShowTrace((v) => !v)}
                      className="text-[10px] font-mono text-zinc-400 hover:text-white inline-flex items-center gap-1"
                    >
                      {showTrace ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                      Trace ({statusLog.length})
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1">
                {PIPELINE_PHASES.map((p, idx) => {
                  const isDone =
                    session?.status === "completed" ||
                    (currentPhaseIdx > idx && activePhase !== null && activePhase !== "queued");
                  const isCurrent = running && activePhase === p.id;
                  return (
                    <div
                      key={p.id}
                      className={cn(
                        "rounded border px-1.5 py-1 text-[10px] font-mono flex items-center justify-between gap-1",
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
                        <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                      ) : isDone ? (
                        <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
                <div
                  className={cn(
                    "h-full w-full bg-white origin-left transition-transform duration-200 ease-out",
                    running && "shimmer-bar"
                  )}
                  style={{ transform: `scaleX(${tokenRatio})` }}
                />
              </div>

              {(activeSelection || verificationChecks.length > 0) && (
                <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                  {activeSelection && (
                    <span className="px-2 py-0.5 rounded border border-zinc-800 bg-black text-zinc-300 truncate max-w-full">
                      Router [{activeSelection.problem_type}/{activeSelection.complexity}]:{" "}
                      {activeSelection.selected_agents.join(", ")}
                    </span>
                  )}
                  {verificationChecks.length > 0 && (
                    <span className="px-2 py-0.5 rounded border border-zinc-800 bg-black text-zinc-200 inline-flex items-center gap-1 truncate max-w-full">
                      <Calculator className="w-3 h-3 shrink-0" />
                      {verificationChecks.join(" | ")}
                    </span>
                  )}
                </div>
              )}

              {showTrace && statusLog.length > 0 && (
                <div className="rounded-lg border border-zinc-800 bg-black p-2 max-h-28 overflow-y-auto space-y-0.5 font-mono tabular-nums text-[10px] animate-fade-in">
                  {statusLog.map((entry, idx) => (
                    <div key={idx} className="text-zinc-400 flex gap-2">
                      <span className="text-zinc-600 shrink-0">{entry.ts}</span>
                      <span className="text-zinc-300 break-words">{entry.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Queued Reassurance Card */}
          {isQueuedView && (
            <div className="rounded-xl border border-zinc-700 bg-zinc-950 p-3.5 text-xs text-zinc-200 flex items-center justify-between gap-3 animate-fade-in">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin text-white shrink-0" />
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-white">
                    Queued at Position #{watchedJob?.queue_position || 1}
                  </div>
                  <div className="text-[11px] text-zinc-400 text-pretty">
                    Runs automatically on the server and saves to history even if you leave this screen or close the browser.
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Runtime Fallback Notices Strip */}
          {fallbackNotices.length > 0 && (
            <div
              role="status"
              className="rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-xs text-zinc-200 space-y-1.5 animate-fade-in"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-white flex items-center gap-1.5 text-[11px]">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                  Automatic Fallback Activated ({fallbackNotices.length})
                </span>
                {onOpenSettings &&
                  fallbackNotices.some(
                    (n) => n.toLowerCase().includes("api") || n.includes("401") || n.includes("key")
                  ) && (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="px-2 py-0.5 rounded bg-white text-black font-mono text-[10px] font-semibold shrink-0 hover:bg-zinc-200"
                    >
                      Check API Key
                    </button>
                  )}
              </div>
              <ul className="space-y-0.5 font-mono text-[10px] text-zinc-400">
                {fallbackNotices.map((n, idx) => (
                  <li key={idx} className="break-words">
                    • {n}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Error Alert */}
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-zinc-400 bg-zinc-950 p-3 text-xs text-white flex flex-wrap items-center justify-between gap-2 animate-fade-in"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="text-pretty">
                  {error === "NO_API_KEY"
                    ? "No API key configured. Add a free Groq / Gemini / OpenRouter key in Settings, enable Fallback, or switch Backend to Simulator."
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

          {/* Previous Chat Thread Loading Skeleton */}
          {loadingSessionId && displayedArgs.length === 0 && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-2.5 animate-fade-in"
            >
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 flex items-center gap-2 text-xs font-mono text-zinc-300">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-white shrink-0" />
                <span>Loading previous chat history &amp; arguments...</span>
              </div>
              {[0, 1].map((idx) => (
                <div key={idx} className="flex items-start gap-2.5 sm:gap-3 animate-pulse">
                  <div className="w-9 h-9 rounded-full bg-zinc-900 border border-zinc-800 shrink-0" />
                  <div className="flex-1 rounded-2xl rounded-tl-sm border border-zinc-800 bg-zinc-950 p-3 space-y-2">
                    <div className="h-3 w-1/3 rounded bg-zinc-800" />
                    <div className="h-3 w-5/6 rounded bg-zinc-900" />
                    <div className="h-2.5 w-2/3 rounded bg-zinc-900" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Streamed Agent Turn Bubbles with Distinct Avatars */}
          {displayedArgs.map((arg) => (
            <article
              key={arg.id}
              className="flex items-start gap-2.5 sm:gap-3 animate-fade-slide-up"
            >
              <AgentAvatar role={arg.agent} size="md" className="mt-0.5" />
              <div className="flex-1 min-w-0 rounded-2xl rounded-tl-sm border border-zinc-800 bg-zinc-950 p-3 sm:p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-semibold uppercase text-white">
                      {arg.agent}
                    </span>
                    <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                      R{arg.round_num}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-600 truncate">
                      {arg.model_used}
                    </span>
                    {arg.metadata?.fallback_reason && (
                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded border border-zinc-700 bg-black text-zinc-300">
                        FALLBACK
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-zinc-400">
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
              </div>
            </article>
          ))}

          {/* Live Thinking Skeleton Bubble with Computing Agent Avatar */}
          {running && thinkingAgent && (
            <div className="flex items-start gap-2.5 sm:gap-3 animate-fade-in">
              <AgentAvatar role={thinkingAgent.agent} size="md" className="mt-0.5 animate-pulse" />
              <div className="flex-1 min-w-0 rounded-2xl rounded-tl-sm border border-zinc-700 bg-zinc-950 p-3 space-y-2 shimmer-bar">
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="text-white uppercase font-semibold truncate">
                    {thinkingAgent.agent} R{thinkingAgent.round_num} · {thinkingAgent.model_name}
                  </span>
                  <span className="tabular-nums text-zinc-300 flex items-center gap-1 shrink-0">
                    <Clock className="w-3 h-3" /> {elapsedSec}s
                  </span>
                </div>
                <div className="h-3 w-3/4 rounded bg-zinc-900" />
                <div className="h-2.5 w-5/6 rounded bg-zinc-900/70" />
              </div>
            </div>
          )}

          {/* Final Synthesized Verdict Hero Card */}
          {session?.synthesis && (
            <div className="flex items-start gap-2.5 sm:gap-3 animate-fade-slide-up">
              <AgentAvatar role="synthesizer" size="md" className="mt-0.5" />
              <div className="flex-1 min-w-0 rounded-2xl rounded-tl-sm border border-white bg-white text-black p-3.5 sm:p-4 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Final Synthesized Answer
                  </span>
                  <span className="text-[10px] sm:text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-black text-white">
                    conf {(session.synthesis.confidence * 100).toFixed(0)}% ·{" "}
                    {session.metrics.total_tokens} tok
                  </span>
                </div>
                <p className="text-xs sm:text-sm font-medium leading-relaxed text-pretty">
                  {session.synthesis.conclusion}
                </p>
                {session.synthesis.extracted_answer && (
                  <div className="text-xs font-mono tabular-nums">
                    Answer:{" "}
                    <span className="font-bold underline">{session.synthesis.extracted_answer}</span>
                  </div>
                )}
                {session.synthesis.unresolved_disagreements?.length > 0 && (
                  <div className="text-[11px] text-zinc-700 flex items-center gap-1.5 pt-1 border-t border-zinc-200">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="tabular-nums">
                      {session.synthesis.unresolved_disagreements.length} unresolved disagreement(s)
                      in Judge tab.
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          <div ref={threadEndRef} />
        </div>

        {/* BOTTOM PINNED COMPACT CHAT COMPOSER WITH QUEUE & OPTIONS */}
        <form onSubmit={handleSubmitForm} className="shrink-0 pt-2">
          {showOpts && (
            <div className="mb-2 rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 sm:p-3 space-y-2 text-[11px] animate-fade-slide-up">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono uppercase text-[10px] text-zinc-400">
                  Debate Tuning &amp; Fallbacks
                </span>
                <div className="flex items-center gap-2 overflow-x-auto">
                  {PRESETS.map((p) => (
                    <button
                      type="button"
                      key={p.label}
                      onClick={() => {
                        setQuestion(p.question);
                        setConstraints(p.constraints);
                      }}
                      className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-800 bg-black hover:border-zinc-500 text-zinc-300 whitespace-nowrap"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="chat-constraints"
                    className="block text-zinc-500 mb-0.5 font-mono uppercase text-[10px]"
                  >
                    Constraints
                  </label>
                  <input
                    id="chat-constraints"
                    value={constraints}
                    onChange={(e) => setConstraints(e.target.value)}
                    placeholder="e.g. 4 GB VRAM, <= 30 FPS"
                    className="w-full rounded-md bg-black border border-zinc-800 px-2.5 py-1 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor="chat-diversity"
                    className="block text-zinc-500 mb-0.5 font-mono uppercase text-[10px]"
                  >
                    Diversity
                  </label>
                  <select
                    id="chat-diversity"
                    value={diversityMode}
                    onChange={(e) => setDiversityMode(e.target.value)}
                    className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                  >
                    <option value="hybrid">Diverse Models</option>
                    <option value="same_model">Same Model</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label
                      htmlFor="chat-rounds"
                      className="block text-zinc-500 mb-0.5 font-mono uppercase text-[10px]"
                    >
                      Rounds
                    </label>
                    <input
                      id="chat-rounds"
                      type="number"
                      min={1}
                      max={6}
                      value={maxRounds}
                      onChange={(e) => setMaxRounds(e.target.value)}
                      className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1 text-zinc-200 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="chat-tokens"
                      className="block text-zinc-500 mb-0.5 font-mono uppercase text-[10px]"
                    >
                      Tokens
                    </label>
                    <input
                      id="chat-tokens"
                      type="number"
                      min={500}
                      max={20000}
                      step={250}
                      value={tokenBudget}
                      onChange={(e) => setTokenBudget(e.target.value)}
                      className="w-full rounded-md bg-black border border-zinc-800 px-2 py-1 text-zinc-200 font-mono tabular-nums"
                    />
                  </div>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={allowFallback}
                  onChange={(e) => setAllowFallback(e.target.checked)}
                  className="accent-white rounded"
                />
                <span>
                  Auto-fallback to alternate provider models or Simulator on rate limit / outage
                </span>
              </label>
            </div>
          )}

          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-2 sm:p-2.5 focus-within:border-zinc-500 transition-colors">
            <div className="flex items-end gap-2">
              <label htmlFor="chat-prompt-input" className="sr-only">
                Enter problem to debate
              </label>
              <textarea
                id="chat-prompt-input"
                rows={question.includes("\n") || question.length > 75 ? 3 : 1}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  activeQueueJobs.length > 0
                    ? "Queue another problem to debate... (runs in background queue)"
                    : "Ask a problem to debate... (Enter to send, Shift+Enter for newline)"
                }
                className="flex-1 bg-transparent resize-none px-2 py-1.5 text-xs sm:text-sm text-white placeholder:text-zinc-500 focus:outline-none max-h-28 overflow-y-auto"
              />

              <button
                type="submit"
                disabled={submitting || !question.trim()}
                aria-label={activeQueueJobs.length > 0 ? "Enqueue debate prompt" : "Send debate prompt"}
                title={activeQueueJobs.length > 0 ? "Add to background queue" : "Start debate"}
                className="h-8 w-8 rounded-full bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 inline-flex items-center justify-center shrink-0 transition-transform duration-150 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowUp className="w-4 h-4" strokeWidth={2.2} />
                )}
              </button>
            </div>

            {/* Compact Options Strip Inside Chat Bar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 mt-1 border-t border-zinc-900 text-[10px] sm:text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Experiment Mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                  className="rounded-md bg-black border border-zinc-800 px-2 py-1 text-zinc-300 font-mono focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                >
                  <option value="hybrid_full">E6 · Full</option>
                  <option value="adaptive_fixed">E5 · Adapt</option>
                  <option value="structured">E4 · Struct</option>
                  <option value="fixed_debate">E3 · Fixed</option>
                  <option value="independent">E2 · Indep</option>
                  <option value="single_llm">E1 · Single</option>
                </select>

                <select
                  aria-label="Model Backend"
                  value={modelStrategy}
                  onChange={(e) => setModelStrategy(e.target.value)}
                  className="rounded-md bg-black border border-zinc-800 px-2 py-1 text-zinc-300 font-mono focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
                >
                  <option value="simulator">Simulator</option>
                  <option value="api">
                    Free API{" "}
                    {apiConfig?.api_key?.trim() || apiConfig?.provider_id === "ollama" ? "✓" : ""}
                  </option>
                  <option
                    value="shared_local"
                    disabled={!modelStatus?.strategies_ready?.shared_local}
                  >
                    RTX 2050 {modelStatus?.strategies_ready?.shared_local ? "✓" : "(Local)"}
                  </option>
                  <option
                    value="hybrid"
                    disabled={!modelStatus?.strategies_ready?.shared_local}
                  >
                    Hybrid {modelStatus?.strategies_ready?.shared_local ? "" : "(Local)"}
                  </option>
                </select>

                <button
                  type="button"
                  aria-expanded={showOpts}
                  onClick={() => setShowOpts((v) => !v)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono transition-colors",
                    showOpts
                      ? "border-white bg-white text-black font-semibold"
                      : "border-zinc-800 bg-black text-zinc-400 hover:text-white hover:border-zinc-600"
                  )}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  <span>Opts</span>
                </button>
              </div>

              <span className="hidden sm:inline font-mono text-[10px] text-zinc-600 tabular-nums">
                R{maxRounds} · {tokenBudget} tok · {allowFallback ? "FB ON" : "FB OFF"}
              </span>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
