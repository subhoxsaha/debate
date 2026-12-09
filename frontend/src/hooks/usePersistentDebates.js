import { useCallback, useEffect, useRef, useState } from "react";
import {
  attachDebateWebSocket,
  cancelBenchmarkJob,
  cancelDebateJob,
  enqueueDebateJob,
  fetchHealth,
  fetchModelStatus,
  getBenchmarkJob,
  getDebateJob,
  getDebateSession,
  listBenchmarkJobs,
  listBenchmarkRuns,
  listDebateJobs,
  listDebates,
  listPolicyArms,
  runDebateRest,
  startBenchmarkJob,
  streamDebateWebSocket,
} from "../api/client";

const WATCHED_JOB_KEY = "debate_ai_watched_job_id";
const WATCHED_SESSION_KEY = "debate_ai_watched_session_id";
const WATCHED_BENCH_KEY = "debate_ai_watched_bench_job_id";
const HISTORY_PAGE_SIZE = 15;

function readStorage(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStorage(key, val) {
  try {
    if (val) localStorage.setItem(key, val);
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage quota/privacy errors
  }
}

function formatTime() {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function usePersistentDebates(apiConfig) {
  const [session, setSession] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingSessionId, setLoadingSessionId] = useState(null);
  const [debateJobs, setDebateJobs] = useState([]);
  const [watchedJobId, setWatchedJobId] = useState(() => readStorage(WATCHED_JOB_KEY));
  const [watchedJob, setWatchedJob] = useState(null);

  const [liveArgs, setLiveArgs] = useState([]);
  const [submittedPrompt, setSubmittedPrompt] = useState(null);
  const [activePhase, setActivePhase] = useState(null);
  const [phaseLabel, setPhaseLabel] = useState("");
  const [thinkingAgent, setThinkingAgent] = useState(null);
  const [liveTokens, setLiveTokens] = useState(0);
  const [liveCalls, setLiveCalls] = useState(0);
  const [liveSelection, setLiveSelection] = useState(null);
  const [verificationChecks, setVerificationChecks] = useState([]);
  const [fallbackNotices, setFallbackNotices] = useState([]);
  const [statusLog, setStatusLog] = useState([]);
  const [error, setError] = useState("");
  const [transportMode, setTransportMode] = useState("idle");

  const [policyArms, setPolicyArms] = useState([]);
  const [health, setHealth] = useState(null);
  const [modelStatus, setModelStatus] = useState(null);

  const [benchmarkJobs, setBenchmarkJobs] = useState([]);
  const [benchmarkRuns, setBenchmarkRuns] = useState([]);
  const [watchedBenchJobId, setWatchedBenchJobId] = useState(() => readStorage(WATCHED_BENCH_KEY));

  const wsRef = useRef(null);
  const lastSeqRef = useRef(-1);
  const pollTimerRef = useRef(null);
  const wsAttachedJobIdRef = useRef(null);
  const initialHydratedRef = useRef(false);

  const pushLog = useCallback((msg) => {
    setStatusLog((prev) => [...prev.slice(-29), { ts: formatTime(), msg }]);
  }, []);

  const closeStream = useCallback(() => {
    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.onmessage = null;
        wsRef.current.close();
      } catch {
        // Ignore close errors
      }
      wsRef.current = null;
    }
    wsAttachedJobIdRef.current = null;
  }, []);

  const refreshWorkspace = useCallback(async () => {
    try {
      const [h, ms, hist, arms, dJobs, bJobs, bRuns] = await Promise.all([
        fetchHealth().catch(() => null),
        fetchModelStatus().catch(() => null),
        listDebates(HISTORY_PAGE_SIZE, 0).catch(() => null),
        listPolicyArms().catch(() => []),
        listDebateJobs(30).catch(() => []),
        listBenchmarkJobs(20).catch(() => []),
        listBenchmarkRuns().catch(() => []),
      ]);
      if (h) setHealth(h);
      if (ms) setModelStatus(ms);
      if (Array.isArray(hist)) {
        setHistory((prev) => {
          if (prev.length <= HISTORY_PAGE_SIZE) return hist;
          const seen = new Set(hist.map((x) => x.session_id));
          return [...hist, ...prev.filter((x) => !seen.has(x.session_id))];
        });
        setHasMoreHistory(hist.length >= HISTORY_PAGE_SIZE);
      }
      setPolicyArms(Array.isArray(arms) ? arms : []);
      setDebateJobs(Array.isArray(dJobs) ? dJobs : []);
      setBenchmarkJobs(Array.isArray(bJobs) ? bJobs : []);
      setBenchmarkRuns(Array.isArray(bRuns) ? bRuns : []);
      return { dJobs: dJobs || [], hist: hist || [], bJobs: bJobs || [] };
    } catch {
      return null;
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadMoreHistory = useCallback(async () => {
    if (loadingMoreHistory || !hasMoreHistory) return;
    setLoadingMoreHistory(true);
    try {
      const more = await listDebates(HISTORY_PAGE_SIZE, history.length);
      if (Array.isArray(more)) {
        setHistory((prev) => {
          const seen = new Set(prev.map((x) => x.session_id));
          return [...prev, ...more.filter((x) => !seen.has(x.session_id))];
        });
        setHasMoreHistory(more.length >= HISTORY_PAGE_SIZE);
      }
    } catch {
      // Ignore transient pagination error
    } finally {
      setLoadingMoreHistory(false);
    }
  }, [hasMoreHistory, history.length, loadingMoreHistory]);

  const handleStreamEvent = useCallback(
    (msg) => {
      if (!msg || !msg.type) return;
      if (typeof msg.seq === "number") {
        if (msg.seq <= lastSeqRef.current) return;
        lastSeqRef.current = msg.seq;
      }

      const d = msg.data || {};
      if (msg.type === "heartbeat") {
        return;
      } else if (msg.type === "queued") {
        setActivePhase("queued");
        setPhaseLabel(
          d.queue_position > 1
            ? `Queued at position #${d.queue_position}`
            : "Queued — starting background worker..."
        );
        pushLog(`Queued job ${d.job_id} (#${d.queue_position || 1}).`);
      } else if (msg.type === "session_started") {
        setActivePhase("classify");
        setPhaseLabel("Initializing pipeline...");
        pushLog(`Session ${d.session_id} started in background worker.`);
      } else if (msg.type === "phase_started") {
        setActivePhase(d.phase);
        setPhaseLabel(d.label || "");
        if (d.label) pushLog(d.label);
      } else if (msg.type === "selection") {
        setLiveSelection(d);
        pushLog(
          `Router [${d.problem_type}/${d.complexity}]: ${(d.selected_agents || []).join(", ")}`
        );
      } else if (msg.type === "verification_checks") {
        setVerificationChecks(d.checks || []);
        pushLog(`SymPy verified ${d.checks?.length || 0} expression(s).`);
      } else if (msg.type === "agent_thinking") {
        setThinkingAgent(d);
        setLiveTokens(d.tokens_done || 0);
        setLiveCalls(d.calls_done || 0);
        pushLog(
          `Computing ${String(d.agent || "").toUpperCase()} (R${d.round_num}) via ${d.model_name}...`
        );
      } else if (msg.type === "fallback_notice") {
        const noticeText = d.message || d.reason || "Runtime fallback triggered";
        setFallbackNotices((prev) =>
          prev.includes(noticeText) ? prev : [...prev, noticeText]
        );
        pushLog(`Fallback: ${noticeText}`);
      } else if (msg.type === "argument") {
        setThinkingAgent(null);
        setLiveArgs((prev) => {
          if (d.id && prev.some((a) => a.id === d.id)) return prev;
          return [...prev, d];
        });
        setLiveTokens((prev) => prev + (d.tokens_used || 0));
        setLiveCalls((prev) => prev + 1);
        pushLog(
          `Completed ${String(d.agent || "").toUpperCase()} — ${d.tokens_used} tok, ${d.latency_ms} ms`
        );
      } else if (msg.type === "round_complete") {
        pushLog(
          `Round ${d.round_num} closed · stop=${d.stopping?.reason} (conv ${(
            (d.stopping?.convergence_score || 0) * 100
          ).toFixed(0)}%)`
        );
      } else if (msg.type === "completed") {
        setSession(d);
        setWatchedJob((prev) =>
          prev
            ? { ...prev, status: "completed", queue_position: 0, phase: "synthesize", phase_label: "Completed", session: d }
            : prev
        );
        if (d.rounds?.length) {
          setLiveArgs(d.rounds.flatMap((r) => r.arguments || []));
        }
        if (d.metrics?.fallbacks_used?.length) {
          setFallbackNotices(d.metrics.fallbacks_used);
        }
        setActivePhase("synthesize");
        setPhaseLabel("Completed");
        setThinkingAgent(null);
        setTransportMode("idle");
        closeStream();
        pushLog("Debate finalized & persisted.");
        refreshWorkspace();
      } else if (msg.type === "cancelled") {
        setWatchedJob((prev) =>
          prev ? { ...prev, status: "cancelled", queue_position: 0, phase_label: "Cancelled", error: d.message } : prev
        );
        setThinkingAgent(null);
        setPhaseLabel("Cancelled");
        setError(d.message || "Cancelled by user.");
        setTransportMode("idle");
        closeStream();
        pushLog("Debate cancelled.");
        refreshWorkspace();
      } else if (msg.type === "error") {
        setWatchedJob((prev) =>
          prev ? { ...prev, status: "failed", queue_position: 0, phase_label: "Failed", error: d.message } : prev
        );
        setThinkingAgent(null);
        setPhaseLabel("Failed");
        setError(d.message || "Debate failed");
        setTransportMode("idle");
        closeStream();
        pushLog(`Error: ${d.message || "Debate failed"}`);
        refreshWorkspace();
      }
    },
    [closeStream, pushLog, refreshWorkspace]
  );

  const hydrateFromJob = useCallback((job) => {
    if (!job) return;
    setWatchedJob(job);
    setWatchedJobId(job.job_id);
    writeStorage(WATCHED_JOB_KEY, job.job_id);
    writeStorage(WATCHED_SESSION_KEY, job.session_id);

    setSubmittedPrompt({
      question: job.question,
      constraints: job.session?.request?.constraints || "",
      mode: job.mode,
      modelStrategy: job.model_strategy,
      jobId: job.job_id,
      sessionId: job.session_id,
    });

    if (job.selection || job.session?.selection) {
      setLiveSelection(job.session?.selection || job.selection);
    } else {
      setLiveSelection(null);
    }

    setVerificationChecks(job.verification_checks || []);
    const mergedFallbacks = Array.from(
      new Set([
        ...(job.fallback_notices || []),
        ...(job.session?.metrics?.fallbacks_used || []),
      ])
    );
    setFallbackNotices(mergedFallbacks);

    if (job.session && (job.status === "completed" || job.session.status === "completed")) {
      setSession(job.session);
      setLiveArgs(job.session.rounds?.flatMap((r) => r.arguments || []) || job.live_args || []);
      setActivePhase("synthesize");
      setPhaseLabel("Completed");
      setThinkingAgent(null);
      setLiveTokens(job.session.metrics?.total_tokens ?? job.live_tokens ?? 0);
      setLiveCalls(job.session.metrics?.model_calls ?? job.live_calls ?? 0);
      setError("");
    } else {
      setSession(job.session || null);
      setLiveArgs(job.live_args || []);
      setActivePhase(job.phase || (job.status === "queued" ? "queued" : "classify"));
      setPhaseLabel(
        job.status === "queued"
          ? `Queued at position #${job.queue_position || 1}`
          : job.phase_label || "Running agents..."
      );
      setThinkingAgent(job.thinking_agent || null);
      setLiveTokens(job.live_tokens || 0);
      setLiveCalls(job.live_calls || 0);
      setError(job.status === "failed" || job.status === "cancelled" ? job.error || "" : "");
    }

    const maxSeq = (job.events || []).reduce(
      (acc, ev) => (typeof ev.seq === "number" && ev.seq > acc ? ev.seq : acc),
      -1
    );
    lastSeqRef.current = maxSeq;
  }, []);

  const attachToJob = useCallback(
    (job) => {
      if (!job || !job.session_id) return;
      if (job.status !== "queued" && job.status !== "running") {
        closeStream();
        setTransportMode("idle");
        return;
      }
      if (wsAttachedJobIdRef.current === job.job_id && wsRef.current) {
        return;
      }
      closeStream();
      wsAttachedJobIdRef.current = job.job_id;
      setTransportMode("ws");
      const nextSeq = Math.max(0, lastSeqRef.current + 1);
      const ws = attachDebateWebSocket(
        job.session_id,
        nextSeq,
        handleStreamEvent,
        () => {
          // Graceful fallback to REST polling if WS disconnects or proxy drops connection
          wsRef.current = null;
          wsAttachedJobIdRef.current = null;
          setTransportMode("poll");
        }
      );
      wsRef.current = ws;
    },
    [closeStream, handleStreamEvent]
  );

  // Initial load + automatic session/job restoration after refresh or leaving screen
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await refreshWorkspace();
      if (cancelled || !data || initialHydratedRef.current) return;
      initialHydratedRef.current = true;

      const savedJobId = readStorage(WATCHED_JOB_KEY);
      const savedSessionId = readStorage(WATCHED_SESSION_KEY);
      const dJobs = data.dJobs || [];

      let targetJob =
        dJobs.find((j) => j.job_id === savedJobId) ||
        dJobs.find((j) => j.status === "running") ||
        dJobs.find((j) => j.status === "queued");

      if (targetJob) {
        try {
          const fullJob = await getDebateJob(targetJob.job_id);
          if (cancelled) return;
          hydrateFromJob(fullJob);
          if (fullJob.status === "queued" || fullJob.status === "running") {
            pushLog(`Reconnected to background debate (${fullJob.status}).`);
            attachToJob(fullJob);
          }
        } catch {
          hydrateFromJob(targetJob);
        }
      } else if (savedSessionId) {
        setLoadingSessionId(savedSessionId);
        try {
          const savedSess = await getDebateSession(savedSessionId);
          if (!cancelled && savedSess) {
            setSession(savedSess);
            setLiveArgs(savedSess.rounds?.flatMap((r) => r.arguments || []) || []);
            setLiveSelection(savedSess.selection || null);
            setFallbackNotices(savedSess.metrics?.fallbacks_used || []);
            setActivePhase(savedSess.status === "completed" ? "synthesize" : null);
          }
        } catch {
          // Ignore missing historical session
        } finally {
          if (!cancelled) setLoadingSessionId(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      closeStream();
    };
  }, [attachToJob, closeStream, hydrateFromJob, pushLog, refreshWorkspace]);

  // Background polling fallback + queue position sync while any debate or benchmark job is active
  const hasActiveDebateJobs = debateJobs.some((j) => j.status === "queued" || j.status === "running");
  const hasActiveBenchmarkJobs = benchmarkJobs.some(
    (j) => j.status === "queued" || j.status === "running"
  );

  useEffect(() => {
    if (!hasActiveDebateJobs && !hasActiveBenchmarkJobs && transportMode !== "poll") {
      return;
    }

    const tick = async () => {
      try {
        if (watchedJobId && (transportMode === "poll" || watchedJob?.status === "queued")) {
          const updatedJob = await getDebateJob(watchedJobId);
          setWatchedJob(updatedJob);
          if (updatedJob.status === "queued") {
            setActivePhase("queued");
            setPhaseLabel(`Queued at position #${updatedJob.queue_position || 1}`);
          } else if (updatedJob.status === "running") {
            // Replay any missed events caught during polling & ensure WS reattach if dropped
            for (const ev of updatedJob.events || []) {
              if (typeof ev.seq === "number" && ev.seq > lastSeqRef.current) {
                handleStreamEvent(ev);
              }
            }
            if (!wsRef.current) {
              attachToJob(updatedJob);
            }
          } else {
            hydrateFromJob(updatedJob);
            setTransportMode("idle");
            closeStream();
            await refreshWorkspace();
          }
        }

        if (hasActiveDebateJobs) {
          const latestDebateJobs = await listDebateJobs(30);
          setDebateJobs(latestDebateJobs);
          if (latestDebateJobs.every((j) => j.status !== "queued" && j.status !== "running")) {
            await refreshWorkspace();
          }
        }

        if (hasActiveBenchmarkJobs || watchedBenchJobId) {
          const latestBenchJobs = await listBenchmarkJobs(20);
          setBenchmarkJobs(latestBenchJobs);
          const activeOrWatched =
            latestBenchJobs.find((b) => b.job_id === watchedBenchJobId) ||
            latestBenchJobs.find((b) => b.status === "running" || b.status === "queued");
          if (activeOrWatched && activeOrWatched.status === "completed") {
            writeStorage(WATCHED_BENCH_KEY, "");
            setWatchedBenchJobId("");
            const runs = await listBenchmarkRuns().catch(() => null);
            if (runs) setBenchmarkRuns(runs);
          } else if (activeOrWatched && (activeOrWatched.status === "failed" || activeOrWatched.status === "cancelled")) {
            writeStorage(WATCHED_BENCH_KEY, "");
            setWatchedBenchJobId("");
          }
        }
      } catch {
        // Resilient: ignore single transient poll failure and retry next tick
      }
    };

    const intervalMs = transportMode === "poll" ? 1100 : 1500;
    pollTimerRef.current = setInterval(tick, intervalMs);
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [
    attachToJob,
    closeStream,
    handleStreamEvent,
    hasActiveBenchmarkJobs,
    hasActiveDebateJobs,
    hydrateFromJob,
    refreshWorkspace,
    transportMode,
    watchedBenchJobId,
    watchedJob?.status,
    watchedJobId,
  ]);

  // Catch up immediately when user switches back to this browser tab or unlocks mobile screen
  useEffect(() => {
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      await refreshWorkspace();
      if (watchedJobId) {
        try {
          const fresh = await getDebateJob(watchedJobId);
          if (fresh.status === "queued" || fresh.status === "running") {
            hydrateFromJob(fresh);
            attachToJob(fresh);
          } else {
            hydrateFromJob(fresh);
            closeStream();
            setTransportMode("idle");
          }
        } catch {
          // Ignore transient wake errors
        }
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [attachToJob, closeStream, hydrateFromJob, refreshWorkspace, watchedJobId]);

  const resetForNewDebate = useCallback(() => {
    closeStream();
    setWatchedJob(null);
    setWatchedJobId("");
    writeStorage(WATCHED_JOB_KEY, "");
    writeStorage(WATCHED_SESSION_KEY, "");
    lastSeqRef.current = -1;
    setSession(null);
    setLiveArgs([]);
    setSubmittedPrompt(null);
    setActivePhase(null);
    setPhaseLabel("");
    setThinkingAgent(null);
    setLiveTokens(0);
    setLiveCalls(0);
    setLiveSelection(null);
    setVerificationChecks([]);
    setFallbackNotices([]);
    setStatusLog([]);
    setError("");
    setTransportMode("idle");
  }, [closeStream]);

  const selectJob = useCallback(
    async (jobSummary) => {
      if (!jobSummary?.job_id) return;
      try {
        const fullJob = await getDebateJob(jobSummary.job_id);
        hydrateFromJob(fullJob);
        setStatusLog([]);
        if (fullJob.status === "queued" || fullJob.status === "running") {
          pushLog(`Viewing active job ${fullJob.job_id} (${fullJob.status}).`);
          attachToJob(fullJob);
        } else {
          closeStream();
          setTransportMode("idle");
        }
      } catch (err) {
        setError(err.message);
      }
    },
    [attachToJob, closeStream, hydrateFromJob, pushLog]
  );

  const selectHistorySession = useCallback(
    async (s) => {
      closeStream();
      setTransportMode("idle");
      setWatchedJob(null);
      setWatchedJobId("");
      writeStorage(WATCHED_JOB_KEY, "");
      writeStorage(WATCHED_SESSION_KEY, s.session_id);
      setLoadingSessionId(s.session_id);
      setThinkingAgent(null);
      setStatusLog([]);
      setSubmittedPrompt({
        question: s.request.question,
        constraints: s.request.constraints || "",
        mode: s.request.mode,
        modelStrategy: s.request.model_strategy,
        sessionId: s.session_id,
      });

      const applySession = (loaded) => {
        setSession(loaded);
        setLiveArgs(loaded.rounds?.flatMap((r) => r.arguments || []) || []);
        setLiveSelection(loaded.selection || null);
        setFallbackNotices(loaded.metrics?.fallbacks_used || []);
        setActivePhase(loaded.status === "completed" ? "synthesize" : null);
        setPhaseLabel(loaded.status === "completed" ? "Completed" : loaded.status || "");
        setError(loaded.status === "failed" || loaded.status === "cancelled" ? loaded.error || "" : "");
      };

      // Hydrate immediately if rounds are already present, then refresh from backend cleanly
      if (s.rounds?.length > 0) {
        applySession(s);
      } else {
        setSession(null);
        setLiveArgs([]);
      }

      try {
        const fresh = await getDebateSession(s.session_id);
        applySession(fresh);
      } catch {
        applySession(s);
      } finally {
        setLoadingSessionId((prev) => (prev === s.session_id ? null : prev));
      }
    },
    [closeStream]
  );

  const submitDebate = useCallback(
    async (payload) => {
      setError("");
      try {
        const job = await enqueueDebateJob(payload);
        setDebateJobs((prev) => [job, ...prev.filter((p) => p.job_id !== job.job_id)]);

        const alreadyWatchingActive =
          watchedJob && (watchedJob.status === "running" || watchedJob.status === "queued");

        if (!alreadyWatchingActive) {
          lastSeqRef.current = -1;
          setSession(null);
          setLiveArgs([]);
          setStatusLog([]);
          setVerificationChecks([]);
          setFallbackNotices([]);
          setLiveTokens(0);
          setLiveCalls(0);
          setLiveSelection(null);
          setSubmittedPrompt({
            question: payload.question,
            constraints: payload.constraints,
            mode: payload.mode,
            modelStrategy: payload.model_strategy,
            jobId: job.job_id,
            sessionId: job.session_id,
          });
          setWatchedJob(job);
          setWatchedJobId(job.job_id);
          writeStorage(WATCHED_JOB_KEY, job.job_id);
          writeStorage(WATCHED_SESSION_KEY, job.session_id);
          setActivePhase("queued");
          setPhaseLabel(
            job.queue_position > 1
              ? `Queued at position #${job.queue_position}`
              : "Queued — starting background worker..."
          );
          pushLog(`Enqueued job ${job.job_id} (runs even if you leave or close this tab).`);
          attachToJob(job);
        } else {
          pushLog(`Added "${payload.question.slice(0, 42)}..." to queue (#${job.queue_position}).`);
        }
        return job;
      } catch {
        // Fallback 1 -> direct WS; Fallback 2 -> synchronous REST
        return new Promise((resolve, reject) => {
          let finished = false;
          setSession(null);
          setLiveArgs([]);
          setStatusLog([]);
          setError("");
          setSubmittedPrompt({
            question: payload.question,
            constraints: payload.constraints,
            mode: payload.mode,
            modelStrategy: payload.model_strategy,
          });
          setActivePhase("classify");
          setPhaseLabel("Running fallback execution stream...");
          pushLog("Queue endpoint unavailable — falling back to direct WS/REST execution...");
          streamDebateWebSocket(
            payload,
            (msg) => {
              handleStreamEvent(msg);
              if (msg.type === "completed") {
                finished = true;
                resolve(msg.data);
              } else if (msg.type === "error") {
                finished = true;
                reject(new Error(msg.data?.message || "Debate failed"));
              }
            },
            async () => {
              if (!finished) {
                try {
                  const res = await runDebateRest(payload);
                  setSession(res);
                  setLiveArgs(res.rounds?.flatMap((r) => r.arguments || []) || []);
                  setActivePhase("synthesize");
                  setPhaseLabel("Completed");
                  await refreshWorkspace();
                  resolve(res);
                } catch (restErr) {
                  setError(restErr.message);
                  reject(restErr);
                }
              }
            }
          );
        });
      }
    },
    [attachToJob, handleStreamEvent, pushLog, refreshWorkspace, watchedJob]
  );

  const cancelJob = useCallback(
    async (jobId) => {
      try {
        const updated = await cancelDebateJob(jobId);
        setDebateJobs((prev) => prev.map((j) => (j.job_id === jobId ? updated : j)));
        if (watchedJobId === jobId) {
          hydrateFromJob(updated);
          closeStream();
          setTransportMode("idle");
        }
        await refreshWorkspace();
      } catch (err) {
        setError(err.message);
      }
    },
    [closeStream, hydrateFromJob, refreshWorkspace, watchedJobId]
  );

  const enqueueBenchmark = useCallback(
    async (payload) => {
      const bjob = await startBenchmarkJob(payload);
      setBenchmarkJobs((prev) => [bjob, ...prev.filter((b) => b.job_id !== bjob.job_id)]);
      setWatchedBenchJobId(bjob.job_id);
      writeStorage(WATCHED_BENCH_KEY, bjob.job_id);
      // Immediate fast poll kick
      setTimeout(async () => {
        try {
          const fresh = await getBenchmarkJob(bjob.job_id);
          setBenchmarkJobs((prev) => prev.map((b) => (b.job_id === bjob.job_id ? fresh : b)));
        } catch {
          // Ignore single transient poll failure
        }
      }, 450);
      return bjob;
    },
    []
  );

  const cancelBenchmark = useCallback(
    async (jobId) => {
      const updated = await cancelBenchmarkJob(jobId);
      setBenchmarkJobs((prev) => prev.map((b) => (b.job_id === jobId ? updated : b)));
      if (watchedBenchJobId === jobId) {
        writeStorage(WATCHED_BENCH_KEY, "");
        setWatchedBenchJobId("");
      }
      await refreshWorkspace();
    },
    [refreshWorkspace, watchedBenchJobId]
  );

  const activeBenchmarkJob =
    benchmarkJobs.find((b) => b.job_id === watchedBenchJobId && (b.status === "queued" || b.status === "running")) ||
    benchmarkJobs.find((b) => b.status === "running" || b.status === "queued") ||
    null;

  const isWatchedRunning =
    watchedJob?.status === "queued" || watchedJob?.status === "running";

  const queuedCount = debateJobs.filter((j) => j.status === "queued").length;
  const runningCount = debateJobs.filter((j) => j.status === "running").length;

  return {
    // Session & live stream state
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
    running: isWatchedRunning,
    queuedCount,
    runningCount,
    isComputing: runningCount > 0 || queuedCount > 0 || Boolean(activeBenchmarkJob),
    // System & policy state
    policyArms,
    health,
    modelStatus,
    // Actions
    submitDebate,
    cancelJob,
    selectJob,
    selectHistorySession,
    loadMoreHistory,
    resetForNewDebate,
    refreshWorkspace,
    // Benchmarks
    benchmarkJobs,
    benchmarkRuns,
    activeBenchmarkJob,
    enqueueBenchmark,
    cancelBenchmark,
    apiConfig,
  };
}
