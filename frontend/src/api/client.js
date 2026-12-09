const API_BASE = "";

export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/api/health`);
  if (!res.ok) throw new Error("Failed to check backend health");
  return res.json();
}

export async function fetchModelStatus() {
  const res = await fetch(`${API_BASE}/api/models/status`);
  if (!res.ok) throw new Error("Failed to inspect model runtime status");
  return res.json();
}

export async function testFreeApiConfig(cfg) {
  const res = await fetch(`${API_BASE}/api/models/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || "API test failed");
  }
  return data;
}

export async function listDebates(limit = 20) {
  const res = await fetch(`${API_BASE}/api/debates?limit=${limit}`);
  if (!res.ok) throw new Error("Failed to load debate history");
  return res.json();
}

export async function runDebateRest(payload) {
  const res = await fetch(`${API_BASE}/api/debates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Failed to execute debate");
  }
  return res.json();
}

export async function listPolicyArms() {
  const res = await fetch(`${API_BASE}/api/policy/arms`);
  if (!res.ok) throw new Error("Failed to load adaptive policy arms");
  return res.json();
}

export async function runBenchmarks(payload) {
  const res = await fetch(`${API_BASE}/api/benchmarks/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Failed to run benchmark suite");
  }
  return res.json();
}

export async function startBenchmarkJob(payload) {
  const res = await fetch(`${API_BASE}/api/benchmarks/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Failed to start benchmark job");
  }
  return res.json();
}

export async function getBenchmarkJob(jobId) {
  const res = await fetch(`${API_BASE}/api/benchmarks/jobs/${jobId}`);
  if (!res.ok) {
    throw new Error("Failed to check benchmark job status");
  }
  return res.json();
}

export async function listBenchmarkRuns() {
  const res = await fetch(`${API_BASE}/api/benchmarks/runs`);
  if (!res.ok) throw new Error("Failed to load benchmark runs");
  return res.json();
}

export function streamDebateWebSocket(payload, onEvent, onError) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${window.location.host}/ws/debates`;
  const ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    ws.send(JSON.stringify(payload));
  };
  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      onEvent(msg);
    } catch (err) {
      onError?.(err);
    }
  };
  ws.onerror = () => {
    onError?.(new Error("WebSocket connection failed. Falling back or check backend server."));
  };
  return ws;
}
