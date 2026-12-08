import React, { useState } from "react";
import { KeyRound, Eye, EyeOff, CheckCircle2, AlertTriangle, Loader2, ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import { testFreeApiConfig } from "../api/client";

export const DEFAULT_FREE_PRESETS = [
  {
    id: "groq",
    name: "Groq (Free Tier)",
    base_url: "https://api.groq.com/openai/v1",
    requires_key: true,
    key_hint: "gsk_...",
    models: [
      { id: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant (Fast Free)" },
      { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile (Free)" },
    ],
  },
  {
    id: "gemini",
    name: "Google Gemini (Free Tier)",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    requires_key: true,
    key_hint: "AIza...",
    models: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Free Tier)" },
      { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash (Free Tier)" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter (:free Models)",
    base_url: "https://openrouter.ai/api/v1",
    requires_key: true,
    key_hint: "sk-or-v1-...",
    models: [
      { id: "meta-llama/llama-3.3-70b-instruct:free", label: "Llama 3.3 70B Instruct (:free)" },
      { id: "google/gemma-3-27b-it:free", label: "Gemma 3 27B IT (:free)" },
      { id: "qwen/qwen-2.5-72b-instruct:free", label: "Qwen 2.5 72B Instruct (:free)" },
    ],
  },
  {
    id: "ollama",
    name: "Local Ollama (Free Offline)",
    base_url: "http://127.0.0.1:11434/v1",
    requires_key: false,
    key_hint: "No key required",
    models: [
      { id: "qwen2.5:3b", label: "Qwen 2.5 3B (Local Free)" },
      { id: "llama3.2:3b", label: "Llama 3.2 3B (Local Free)" },
      { id: "phi3:mini", label: "Phi-3 Mini (Local Free)" },
    ],
  },
];

export default function FreeApiConfigCard({
  presets = DEFAULT_FREE_PRESETS,
  apiConfig,
  setApiConfig,
  onConfigured,
}) {
  const [open, setOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [testError, setTestError] = useState("");

  const activePresets = presets?.length > 0 ? presets : DEFAULT_FREE_PRESETS;
  const selectedProvider =
    activePresets.find((p) => p.id === apiConfig.provider_id) || activePresets[0];

  const handleProviderChange = (providerId) => {
    const prov = activePresets.find((p) => p.id === providerId) || activePresets[0];
    setTestResult(null);
    setTestError("");
    setApiConfig({
      provider_id: prov.id,
      base_url: prov.base_url,
      model: prov.models[0].id,
      api_key: prov.requires_key ? apiConfig.api_key : "",
    });
  };

  const handleModelChange = (modelId) => {
    setTestResult(null);
    setTestError("");
    setApiConfig({
      ...apiConfig,
      provider_id: selectedProvider.id,
      base_url: selectedProvider.base_url,
      model: modelId,
    });
  };

  const handleKeyChange = (val) => {
    setTestResult(null);
    setTestError("");
    setApiConfig({
      ...apiConfig,
      provider_id: selectedProvider.id,
      base_url: selectedProvider.base_url,
      model: apiConfig.model || selectedProvider.models[0].id,
      api_key: val,
    });
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setTestError("");
    try {
      const res = await testFreeApiConfig({
        provider_id: selectedProvider.id,
        base_url: selectedProvider.base_url,
        api_key: apiConfig.api_key || "",
        model: apiConfig.model || selectedProvider.models[0].id,
      });
      setTestResult(`Connected · ${res.latency_ms} ms`);
      onConfigured?.();
    } catch (err) {
      setTestError(err.message);
    } finally {
      setTesting(false);
    }
  };

  const isReady = !selectedProvider.requires_key || Boolean(apiConfig.api_key?.trim());

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <KeyRound className="w-3.5 h-3.5 text-zinc-400 shrink-0" strokeWidth={1.8} />
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-2">
              <span>Free LLM API</span>
              <span
                className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                  isReady
                    ? "bg-white text-black font-semibold"
                    : "border border-zinc-800 text-zinc-500"
                }`}
              >
                {isReady ? selectedProvider.id.toUpperCase() : "NO KEY"}
              </span>
            </div>
            <div className="text-[10px] font-mono text-zinc-500 truncate mt-0.5">
              {selectedProvider.name} · {apiConfig.model}
            </div>
          </div>
        </div>
        {open ? (
          <ChevronUp className="w-4 h-4 text-zinc-400 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-zinc-400 shrink-0" />
        )}
      </button>

      {open && (
        <div className="mt-3 pt-3 border-t border-zinc-900 space-y-2.5 text-[11px] animate-fade-in">
          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Free Provider (Pre-defined)
            </label>
            <select
              value={selectedProvider.id}
              onChange={(e) => handleProviderChange(e.target.value)}
              className="w-full rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
            >
              {activePresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
              Free Model
            </label>
            <select
              value={apiConfig.model}
              onChange={(e) => handleModelChange(e.target.value)}
              className="w-full rounded-md bg-black border border-zinc-800 px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-zinc-400"
            >
              {selectedProvider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {selectedProvider.requires_key && (
            <div>
              <label className="block text-zinc-500 mb-1 font-mono uppercase text-[10px]">
                API Key (Stored locally in browser only)
              </label>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiConfig.api_key || ""}
                    onChange={(e) => handleKeyChange(e.target.value)}
                    placeholder={selectedProvider.key_hint}
                    className="w-full rounded-md bg-black border border-zinc-800 pl-2.5 pr-8 py-1.5 text-zinc-200 font-mono focus:outline-none focus:border-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                    aria-label="Toggle API key visibility"
                  >
                    {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {apiConfig.api_key && (
                  <button
                    type="button"
                    onClick={() => handleKeyChange("")}
                    className="p-1.5 rounded-md border border-zinc-800 bg-black text-zinc-400 hover:text-white hover:border-zinc-600"
                    title="Clear API Key"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || (selectedProvider.requires_key && !apiConfig.api_key?.trim())}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-white hover:text-black disabled:opacity-40 px-3 py-1.5 text-[11px] font-mono font-medium text-white transition"
            >
              {testing ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
              <span>{testing ? "Testing..." : "Test Connection"}</span>
            </button>

            {testResult && (
              <span className="text-[11px] font-mono text-white flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> {testResult}
              </span>
            )}
          </div>

          {testError && (
            <div className="rounded border border-zinc-600 bg-black px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="break-all">{testError}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
