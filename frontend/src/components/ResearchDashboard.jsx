import React, { useState } from "react";
import { FlaskConical, Play, Loader2, AlertTriangle, X, Layers } from "lucide-react";
import { cn } from "../lib/cn";

export default function ResearchDashboard({
  modelStatus,
  apiConfig,
  onOpenSettings,
  benchmarkJobs = [],
  benchmarkRuns = [],
  activeBenchmarkJob = null,
  enqueueBenchmark,
  cancelBenchmark,
}) {
  const [dataset, setDataset] = useState("all");
  const [strategy, setStrategy] = useState("simulator");
  const [budget, setBudget] = useState(4000);
  const [limit, setLimit] = useState(8);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const handleRunSuite = async () => {
    const needsApi = strategy === "api" || strategy === "hybrid";
    const hasKey = Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";
    if (needsApi && !hasKey) {
      setError("NO_API_KEY");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      await enqueueBenchmark({
        dataset,
        experiments: ["E1", "E2", "E3", "E4", "E5", "E6"],
        token_budget: Number(budget),
        max_items_per_dataset: Number(limit),
        model_strategy: strategy,
        api_config: needsApi && hasKey ? apiConfig : null,
        allow_fallback: true,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const activeBenchList = benchmarkJobs.filter(
    (b) => b.status === "running" || b.status === "queued"
  );
  const latest = benchmarkRuns[0];
  const overallRows =
    latest?.summaries?.filter((s) => s.dataset === "overall") || latest?.summaries || [];
  const maxTokens = Math.max(1, ...overallRows.map((r) => r.avg_tokens || 1));

  return (
    <div className="space-y-3 sm:space-y-5 pb-4 animate-fade-in">
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 sm:p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-3 sm:gap-4">
        <div className="space-y-1">
          <h2 className="text-xs font-semibold uppercase text-white text-balance flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
            E1–E6 Benchmark Suite (GSM8K · MATH · GPQA)
          </h2>
          <p className="text-[11px] sm:text-xs text-zinc-400 text-pretty">
            Runs in background queue even if you switch tabs or reload. Includes automatic model &amp; simulator fallbacks.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-end gap-2 text-xs">
          <div>
            <label
              htmlFor="bench-strategy-select"
              className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]"
            >
              Model Backend
            </label>
            <select
              id="bench-strategy-select"
              value={strategy}
              onChange={(e) => setStrategy(e.target.value)}
              className="rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            >
              <option value="simulator">Simulator (Demo)</option>
              <option value="api">Free External API</option>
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
                Hybrid Local + API {modelStatus?.strategies_ready?.shared_local ? "" : "(Local GPU)"}
              </option>
            </select>
          </div>

          <div>
            <label
              htmlFor="bench-dataset-select"
              className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]"
            >
              Dataset
            </label>
            <select
              id="bench-dataset-select"
              value={dataset}
              onChange={(e) => setDataset(e.target.value)}
              className="rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            >
              <option value="all">All (GSM8K + MATH + GPQA)</option>
              <option value="gsm8k">GSM8K</option>
              <option value="math">MATH</option>
              <option value="gpqa">GPQA</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="bench-budget-input"
              className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]"
            >
              Budget
            </label>
            <input
              id="bench-budget-input"
              type="number"
              min={500}
              max={20000}
              step={500}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="w-full sm:w-24 rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 font-mono tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            />
          </div>

          <div>
            <label
              htmlFor="bench-items-input"
              className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]"
            >
              Items
            </label>
            <input
              id="bench-items-input"
              type="number"
              min={2}
              max={50}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              className="w-full sm:w-20 rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 font-mono tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            />
          </div>

          <button
            type="button"
            onClick={handleRunSuite}
            disabled={submitting}
            className="col-span-2 sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 px-4 py-2 font-semibold transition-transform duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : activeBenchmarkJob ? (
              <Layers className="w-3.5 h-3.5" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>
              {submitting
                ? "Queuing..."
                : activeBenchmarkJob
                ? "Queue Another E1–E6"
                : "Run E1–E6"}
            </span>
          </button>
        </div>
      </div>

      {/* Persistent Active & Queued Benchmark Jobs Strip */}
      {activeBenchList.length > 0 && (
        <div className="space-y-2 animate-fade-in">
          {activeBenchList.map((b) => {
            const isRunning = b.status === "running";
            return (
              <div
                key={b.job_id}
                role="status"
                aria-live="polite"
                className={cn(
                  "rounded-xl border bg-zinc-950 p-3.5 space-y-2",
                  isRunning ? "border-zinc-600 shimmer-bar" : "border-zinc-800"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-zinc-200 font-mono min-w-0">
                    {isRunning ? (
                      <Loader2 className="w-4 h-4 animate-spin text-white shrink-0" />
                    ) : (
                      <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] shrink-0">
                        Q#{b.queue_position}
                      </span>
                    )}
                    <span className="truncate">
                      {b.stage || `Benchmark ${b.dataset.toUpperCase()} (${b.status})`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-mono tabular-nums text-zinc-300">
                      {Math.round((b.progress || 0) * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => cancelBenchmark?.(b.job_id)}
                      aria-label={`Cancel benchmark ${b.job_id}`}
                      className="p-1 rounded border border-zinc-800 bg-black text-zinc-400 hover:text-white hover:border-zinc-600"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
                  <div
                    className="h-full w-full bg-white origin-left transition-transform duration-200 ease-out"
                    style={{
                      transform: `scaleX(${Math.min(
                        1,
                        Math.max(isRunning ? 0.05 : 0.02, b.progress || 0)
                      )})`,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-zinc-400 bg-zinc-950 p-3.5 text-xs text-white flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="text-pretty">
              {error === "NO_API_KEY"
                ? "No API key configured. Add your free key in navbar Settings."
                : error}
            </span>
          </div>
          {error === "NO_API_KEY" && onOpenSettings && (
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

      {overallRows.length > 0 ? (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase text-zinc-200 text-balance">
                Accuracy &amp; Reasoning Quality
              </h3>
              <div className="space-y-3">
                {overallRows.map((row) => {
                  const acc = Math.min(1, Math.max(0, row.accuracy || 0));
                  return (
                    <div key={`${row.experiment_id}-${row.dataset}`} className="space-y-1">
                      <div className="flex justify-between text-xs gap-2">
                        <span className="text-zinc-200 font-medium truncate">
                          {row.experiment_id} · {row.system_name}
                        </span>
                        <span className="font-mono tabular-nums text-white shrink-0">
                          Acc {(acc * 100).toFixed(1)}% · Qual{" "}
                          {(row.reasoning_quality * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-zinc-900 overflow-hidden">
                        <div
                          className="h-full w-full bg-white origin-left transition-transform duration-200 ease-out"
                          style={{ transform: `scaleX(${acc})` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase text-zinc-200 text-balance">
                Compute Consumption (Tokens &amp; Calls)
              </h3>
              <div className="space-y-3">
                {overallRows.map((row) => {
                  const tokRatio = Math.min(1, Math.max(0, (row.avg_tokens || 0) / maxTokens));
                  return (
                    <div key={`tok-${row.experiment_id}-${row.dataset}`} className="space-y-1">
                      <div className="flex justify-between text-xs gap-2">
                        <span className="text-zinc-200 font-medium">{row.experiment_id}</span>
                        <span className="font-mono tabular-nums text-zinc-300 shrink-0">
                          {row.avg_tokens.toFixed(0)} tok · {row.avg_calls.toFixed(1)} calls ·{" "}
                          {row.avg_rounds.toFixed(1)} rnds
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-zinc-900 overflow-hidden">
                        <div
                          className="h-full w-full bg-zinc-400 origin-left transition-transform duration-200 ease-out"
                          style={{ transform: `scaleX(${tokRatio})` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <section className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 overflow-x-auto">
            <h3 className="text-xs font-semibold uppercase text-zinc-200 text-balance mb-3 tabular-nums">
              Benchmark Matrix (Run {latest.run_id} · Budget {latest.token_budget} tokens)
            </h3>
            <table className="w-full text-xs text-left font-mono tabular-nums">
              <thead className="text-zinc-500 border-b border-zinc-800">
                <tr>
                  <th className="py-2 pr-3">Exp</th>
                  <th className="py-2 pr-3">System</th>
                  <th className="py-2 pr-3">Dataset</th>
                  <th className="py-2 pr-3">Acc</th>
                  <th className="py-2 pr-3">Quality</th>
                  <th className="py-2 pr-3">Unsup</th>
                  <th className="py-2 pr-3">Tokens</th>
                  <th className="py-2 pr-3">Calls</th>
                  <th className="py-2">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900">
                {latest.summaries.map((r, idx) => (
                  <tr
                    key={idx}
                    className={cn(r.experiment_id === "E6" ? "bg-zinc-900 text-white" : "text-zinc-300")}
                  >
                    <td className="py-2 pr-3 font-bold text-white">{r.experiment_id}</td>
                    <td className="py-2 pr-3 font-sans">{r.system_name}</td>
                    <td className="py-2 pr-3 uppercase text-zinc-500">{r.dataset}</td>
                    <td className="py-2 pr-3 text-white">{(r.accuracy * 100).toFixed(1)}%</td>
                    <td className="py-2 pr-3">{r.reasoning_quality.toFixed(3)}</td>
                    <td className="py-2 pr-3 text-zinc-400">
                      {(r.unsupported_claim_rate * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 pr-3">{r.avg_tokens.toFixed(0)}</td>
                    <td className="py-2 pr-3">{r.avg_calls.toFixed(2)}</td>
                    <td className="py-2 text-zinc-500">{r.avg_latency_ms.toFixed(1)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
          <p className="text-pretty">
            Click <span className="text-white font-semibold">Run E1–E6</span> to benchmark Single
            LLM, Independent Agents, Fixed Debate, and DEBATE AI across GSM8K, MATH, and GPQA.
          </p>
        </div>
      )}
    </div>
  );
}
