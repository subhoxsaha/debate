import React, { useEffect, useState } from "react";
import { FlaskConical, Play, Loader2, AlertTriangle } from "lucide-react";
import { listBenchmarkRuns, runBenchmarks } from "../api/client";

export default function ResearchDashboard({ modelStatus, apiConfig }) {
  const [dataset, setDataset] = useState("all");
  const [strategy, setStrategy] = useState("simulator");
  const [budget, setBudget] = useState(4000);
  const [limit, setLimit] = useState(8);
  const [running, setRunning] = useState(false);
  const [runs, setRuns] = useState([]);
  const [error, setError] = useState("");

  const loadRuns = async () => {
    try {
      const data = await listBenchmarkRuns();
      setRuns(data);
    } catch {
      // Ignore initial empty state errors
    }
  };

  useEffect(() => {
    loadRuns();
  }, []);

  const handleRunSuite = async () => {
    setRunning(true);
    setError("");
    try {
      const needsApi = strategy === "api" || strategy === "hybrid";
      const hasKey = Boolean(apiConfig?.api_key?.trim()) || apiConfig?.provider_id === "ollama";
      const res = await runBenchmarks({
        dataset,
        experiments: ["E1", "E2", "E3", "E4", "E5", "E6"],
        token_budget: Number(budget),
        max_items_per_dataset: Number(limit),
        model_strategy: strategy,
        api_config: needsApi && hasKey ? apiConfig : null,
      });
      setRuns((prev) => [res, ...prev]);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  };

  const latest = runs[0];
  const overallRows =
    latest?.summaries?.filter((s) => s.dataset === "overall") || latest?.summaries || [];
  const maxTokens = Math.max(1, ...overallRows.map((r) => r.avg_tokens || 1));

  return (
    <div className="space-y-5 pb-4 animate-fade-in">
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-white flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-zinc-300" strokeWidth={1.8} />
            E1–E6 Ablation & Benchmark Suite (GSM8K, MATH, GPQA)
          </h2>
          <p className="text-xs text-zinc-400">
            Compare accuracy, reasoning verification quality, unsupported claim rate, token cost, and model calls across compute budgets.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2.5 text-xs">
          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Model Backend
            </label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value)}
              className="rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200"
            >
              <option value="simulator">Simulator (Offline)</option>
              <option value="shared_local">
                RTX 2050 4-bit {modelStatus?.strategies_ready?.shared_local ? "✓" : ""}
              </option>
              <option value="api">External API</option>
              <option value="hybrid">Hybrid Local + API</option>
            </select>
          </div>

          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Dataset
            </label>
            <select
              value={dataset}
              onChange={(e) => setDataset(e.target.value)}
              className="rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200"
            >
              <option value="all">All (GSM8K + MATH + GPQA)</option>
              <option value="gsm8k">GSM8K</option>
              <option value="math">MATH</option>
              <option value="gpqa">GPQA</option>
            </select>
          </div>

          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Budget
            </label>
            <input
              type="number"
              min={500}
              max={20000}
              step={500}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="w-24 rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 font-mono"
            />
          </div>

          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Items
            </label>
            <input
              type="number"
              min={2}
              max={50}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              className="w-20 rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 font-mono"
            />
          </div>

          <button
            onClick={handleRunSuite}
            disabled={running}
            className="inline-flex items-center gap-2 rounded-lg bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 px-4 py-2 font-semibold transition"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            {running ? "Running Suite..." : "Run E1–E6"}
          </button>
        </div>
      </div>

      {running && (
        <div className="rounded-xl border border-zinc-700 bg-zinc-950 p-4 flex items-center justify-between shimmer-bar animate-fade-in">
          <div className="flex items-center gap-2.5 text-xs text-zinc-200 font-mono">
            <Loader2 className="w-4 h-4 animate-spin text-white" />
            <span>Evaluating E1–E6 across {dataset.toUpperCase()} ({strategy})...</span>
          </div>
          <span className="text-[11px] font-mono text-zinc-400">Budget {budget} tok</span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-zinc-400 bg-zinc-950 p-3.5 text-xs text-white flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {overallRows.length > 0 ? (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                Accuracy & Reasoning Quality
              </h3>
              <div className="space-y-3">
                {overallRows.map((row) => (
                  <div key={`${row.experiment_id}-${row.dataset}`} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-zinc-200 font-medium">
                        {row.experiment_id} · {row.system_name}
                      </span>
                      <span className="font-mono text-white">
                        Acc {(row.accuracy * 100).toFixed(1)}% · Qual {(row.reasoning_quality * 100).toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-900 overflow-hidden">
                      <div
                        className="h-full bg-white transition-all duration-500 ease-out"
                        style={{ width: `${row.accuracy * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                Compute Consumption (Tokens & Calls)
              </h3>
              <div className="space-y-3">
                {overallRows.map((row) => (
                  <div key={`tok-${row.experiment_id}-${row.dataset}`} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-zinc-200 font-medium">{row.experiment_id}</span>
                      <span className="font-mono text-zinc-300">
                        {row.avg_tokens.toFixed(0)} tok · {row.avg_calls.toFixed(1)} calls · {row.avg_rounds.toFixed(1)} rnds
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-900 overflow-hidden">
                      <div
                        className="h-full bg-zinc-400 transition-all duration-500 ease-out"
                        style={{ width: `${(row.avg_tokens / maxTokens) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 overflow-x-auto">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 mb-3">
              Benchmark Matrix (Run {latest.run_id} · Budget {latest.token_budget} tokens)
            </h3>
            <table className="w-full text-xs text-left font-mono">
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
                    className={r.experiment_id === "E6" ? "bg-zinc-900 text-white" : "text-zinc-300"}
                  >
                    <td className="py-2 pr-3 font-bold text-white">{r.experiment_id}</td>
                    <td className="py-2 pr-3 font-sans">{r.system_name}</td>
                    <td className="py-2 pr-3 uppercase text-zinc-500">{r.dataset}</td>
                    <td className="py-2 pr-3 text-white">{(r.accuracy * 100).toFixed(1)}%</td>
                    <td className="py-2 pr-3">{r.reasoning_quality.toFixed(3)}</td>
                    <td className="py-2 pr-3 text-zinc-400">{(r.unsupported_claim_rate * 100).toFixed(1)}%</td>
                    <td className="py-2 pr-3">{r.avg_tokens.toFixed(0)}</td>
                    <td className="py-2 pr-3">{r.avg_calls.toFixed(2)}</td>
                    <td className="py-2 text-zinc-500">{r.avg_latency_ms.toFixed(1)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950 p-12 text-center text-xs text-zinc-500">
          Click <span className="text-white font-semibold">Run E1–E6</span> to benchmark Single LLM, Independent Agents, Fixed Debate, and DEBATE AI across GSM8K, MATH, and GPQA.
        </div>
      )}
    </div>
  );
}
