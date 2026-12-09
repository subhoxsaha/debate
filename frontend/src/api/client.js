const API_BASE = "";

async function requestJson(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { detail: text };
      }
    }
    if (!res.ok) {
      throw new Error(data.detail || text || `Request failed (${res.status})`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchHealth() {
  return requestJson(`${API_BASE}/api/health`);
}

export async function fetchModelStatus() {
  return requestJson(`${API_BASE}/api/models/status`);
}

export async function testFreeApiConfig(cfg) {
  return requestJson(
    `${API_BASE}/api/models/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    },
    20000
  );
}

export async function listDebates(limit = 15, offset = 0) {
  return requestJson(`${API_BASE}/api/debates?limit=${limit}&offset=${offset}`);
}

export async function getDebateSession(sessionId) {
  return requestJson(`${API_BASE}/api/debates/${sessionId}`);
}

export async function runDebateRest(payload) {
  return requestJson(
    `${API_BASE}/api/debates`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    120000
  );
}

export async function enqueueDebateJob(payload) {
  return requestJson(`${API_BASE}/api/debates/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function listDebateJobs(limit = 30) {
  return requestJson(`${API_BASE}/api/debates/jobs?limit=${limit}`);
}

export async function getDebateJob(jobId) {
  return requestJson(`${API_BASE}/api/debates/jobs/${jobId}`);
}

export async function cancelDebateJob(jobId) {
  return requestJson(`${API_BASE}/api/debates/jobs/${jobId}/cancel`, {
    method: "POST",
  });
}

export async function listPolicyArms() {
  return requestJson(`${API_BASE}/api/policy/arms`);
}

export async function runBenchmarks(payload) {
  return requestJson(
    `${API_BASE}/api/benchmarks/run`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    180000
  );
}

export async function startBenchmarkJob(payload) {
  return requestJson(`${API_BASE}/api/benchmarks/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function listBenchmarkJobs(limit = 20) {
  return requestJson(`${API_BASE}/api/benchmarks/jobs?limit=${limit}`);
}

export async function getBenchmarkJob(jobId) {
  return requestJson(`${API_BASE}/api/benchmarks/jobs/${jobId}`);
}

export async function cancelBenchmarkJob(jobId) {
  return requestJson(`${API_BASE}/api/benchmarks/jobs/${jobId}/cancel`, {
    method: "POST",
  });
}

export async function listBenchmarkRuns() {
  return requestJson(`${API_BASE}/api/benchmarks/runs`);
}

export function attachDebateWebSocket(sessionId, fromSeq, onEvent, onDisconnect) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${window.location.host}/ws/debates/${encodeURIComponent(
    sessionId
  )}?from_seq=${Math.max(0, fromSeq || 0)}`;
  const ws = new WebSocket(wsUrl);
  let terminalSeen = false;

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "completed" || msg.type === "error" || msg.type === "cancelled") {
        terminalSeen = true;
      }
      onEvent?.(msg);
    } catch (err) {
      onDisconnect?.(err);
    }
  };
  ws.onerror = () => {
    if (!terminalSeen) {
      onDisconnect?.(new Error("WebSocket stream interrupted; using REST polling fallback."));
    }
  };
  ws.onclose = () => {
    if (!terminalSeen) {
      onDisconnect?.(new Error("WebSocket closed before completion; using REST polling fallback."));
    }
  };
  return ws;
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
    onError?.(new Error("WebSocket connection failed. Falling back to REST polling."));
  };
  return ws;
}
