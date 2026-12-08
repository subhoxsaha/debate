"""FastAPI REST and WebSocket integration tests."""

from fastapi.testclient import TestClient

from backend.app.main import app

client = TestClient(app)


def test_health_and_debate_rest_endpoints():
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"

    ready_resp = client.get("/api/ready")
    assert ready_resp.status_code == 200
    assert ready_resp.json()["status"] == "ready"

    spa_resp = client.get("/")
    assert spa_resp.status_code == 200
    assert "DEBATE AI" in spa_resp.text

    create_resp = client.post(
        "/api/debates",
        json={
            "question": "A train travels 60 mph for 2 hours. What is the total distance?",
            "mode": "hybrid_full",
            "max_rounds": 2,
            "token_budget": 3500,
        },
    )
    assert create_resp.status_code == 200
    session = create_resp.json()
    assert session["status"] == "completed"
    sid = session["session_id"]

    get_resp = client.get(f"/api/debates/{sid}")
    assert get_resp.status_code == 200
    assert get_resp.json()["session_id"] == sid

    list_resp = client.get("/api/debates")
    assert list_resp.status_code == 200
    assert any(s["session_id"] == sid for s in list_resp.json())


def test_websocket_streaming_and_benchmark_endpoint():
    with client.websocket_connect("/ws/debates") as ws:
        ws.send_json(
            {
                "question": "Should we use a CNN, Vision Transformer or hybrid architecture for detecting small objects on an RTX 2050?",
                "mode": "hybrid_full",
                "max_rounds": 2,
                "token_budget": 4500,
            }
        )
        events = []
        while True:
            msg = ws.receive_json()
            events.append(msg["type"])
            if msg["type"] in ("completed", "error"):
                break
        assert "session_started" in events
        assert "phase_started" in events
        assert "selection" in events
        assert "agent_thinking" in events
        assert "argument" in events
        assert "judge" in events
        assert "synthesis" in events
        assert "completed" in events

    bench_resp = client.post(
        "/api/benchmarks/run",
        json={
            "dataset": "math",
            "experiments": ["E1", "E6"],
            "token_budget": 4000,
            "max_items_per_dataset": 4,
        },
    )
    assert bench_resp.status_code == 200
    data = bench_resp.json()
    assert len(data["summaries"]) == 2
