# DEBATE AI — Collaborative Intelligence Through Multi-Agent Reasoning

**DEBATE AI** is a research-grade Multi-Agent Debate & Reasoning Engine implementing **Hybrid Debate and Collaboration with Adaptive Agent Selection**.

Instead of relying on a single LLM call or noisy all-agent round-robin chatter, DEBATE AI dynamically selects specialized agents, enforces structured argument representation, detects convergence/diminishing returns to stop early, evaluates arguments with an evidence-first judge (preserving unresolved disagreements), and benchmarks itself across **E1–E6** ablation setups on **GSM8K**, **MATH**, and **GPQA**.

---

## Key Features

- **Six Specialized Agents:** `proposer`, `critic`, `researcher`, `alternative`, `judge`, `synthesizer`.
- **Four Core Research Mechanisms:**
  1. **Adaptive Agent Selection:** Classifies problem domain (`mathematical`, `technical`, `coding`, `scientific`, `subjective`) and difficulty, activates minimal effective agents, and refines agent selection via online UCB utility updates.
  2. **Structured Argument Schema:** Every claim includes `claim`, `reasoning`, `evidence`, `assumptions`, `limitations`, `confidence`, and `rebuttals`.
  3. **Intelligent Stopping:** Halts when claim convergence, evidence novelty decay, judge-quality delta saturation, or token/call budget limits are reached.
  4. **Evidence-Based Judge & Disagreement Preservation:** Evaluates 6 verification dimensions, explicitly distinguishes consensus from truth (`consensus_without_evidence_warning`), and preserves `unresolved_disagreements` in the final output.
- **Hybrid Model Layer (RTX 2050 4 GB VRAM Ready):**
  - `simulator`: Zero-dependency deterministic reasoning/debate engine for instant demos, CI, and ablation verification.
  - `shared_local`: Sequential 4-bit NF4 quantized Hugging Face inference (`bitsandbytes`) with short context caps for 4 GB VRAM GPUs.
  - `api` & `hybrid`: OpenAI-compatible / Ollama external APIs combined with local models for cross-model diversity experiments.
- **Interactive Web Application (React + Tailwind CSS):**
  - **Debate Room** (real-time WebSocket streaming)
  - **Agent Profiles** (roles, model diversity bindings, confidence meters)
  - **Argument Map** (claims, evidence, assumptions, limitations, and rebuttal links)
  - **Round Timeline** (replay rounds with convergence & novelty telemetry)
  - **Judge Panel** (6-axis scoring, anti-groupthink check, preserved disagreements)
  - **Research Dashboard** (E1–E6 comparison charts, compute-budget frontiers, live benchmark runner)

---

## Project Structure

```text
.
├── docs/RESEARCH_PROPOSAL.md   # Finalized research proposal & experimental design
├── pyproject.toml              # Python dependencies & optional local-hf / postgres extras
├── backend/
│   ├── app/
│   │   ├── main.py             # FastAPI + WebSocket streaming API
│   │   ├── config.py           # Environment & RTX 2050 hardware settings
│   │   ├── schemas.py          # Pydantic schemas for arguments, rounds, verdicts, experiments
│   │   ├── storage.py          # SQLite (default) / PostgreSQL-ready persistence
│   │   ├── models/             # Unified ModelAdapter (simulator, local_hf, api, hybrid registry)
│   │   └── engine/             # Classifier, LangGraph debate loop, stopping, evidence judge
│   └── tests/                  # Automated unit & integration tests
├── benchmarks/
│   ├── datasets.py             # GSM8K, MATH, GPQA loaders + bundled offline samples
│   ├── experiments.py          # E1–E6 ablation suite runner
│   ├── metrics.py              # Accuracy, reasoning quality, unsupported-claim rate, efficiency
│   ├── run_suite.py            # CLI benchmark runner
│   └── data/                   # Offline sample JSONL benchmarks
└── frontend/                   # React + Vite + Tailwind CSS live visualization UI
```

---

## Quick Start

### 1. Backend Setup
```bash
cd /home/subh/Desktop/project
uv venv .venv
source .venv/bin/activate
uv pip install -e ".[dev]"
```

Run the backend server:
```bash
uvicorn backend.app.main:app --reload --port 8000
```

Run tests:
```bash
pytest backend/tests -v
```

### 2. Run E1–E6 Benchmarks (CLI)
```bash
python -m benchmarks.run_suite --dataset all --budget 4000 --output benchmarks/results_latest.json
```

### 3. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` in your browser.

### 4. Deployment Options

#### Option A: Single-Command Unified Production Server (SQLite)
FastAPI automatically serves the compiled `frontend/dist` bundle alongside `/api/*` and `/ws/*`:
```bash
cd /home/subh/Desktop/project
./scripts/start.sh
```
Open `http://localhost:8000`.

#### Option B: Docker Compose (FastAPI + React + PostgreSQL)
```bash
cp .env.example .env
docker compose up --build -d
```
This launches PostgreSQL 16 (`db`) and the unified DEBATE AI container (`app`) on port `8000` with healthchecks (`/api/health`, `/api/ready`).

#### Option C: Single Container (PaaS: Render / Railway / Fly.io / Cloud Run)
Build directly from the multi-stage `Dockerfile`. Configure `PORT`, `DEBATE_MODEL_STRATEGY`, optional `DEBATE_POSTGRES_DSN` (or `DATABASE_URL`), and optional `DEBATE_API_KEY`.

### 5. Enabling Local RTX 2050 4-bit Inference or External APIs
- **Local 4-bit Hugging Face (RTX 2050 4 GB):**
  ```bash
  uv pip install -e ".[local-hf]"
  export DEBATE_MODEL_STRATEGY=shared_local
  export DEBATE_LOCAL_MODEL_ID=Qwen/Qwen2.5-1.5B-Instruct
  ```
- **Hybrid (Local + OpenAI-Compatible / Gemini / Ollama):**
  ```bash
  export DEBATE_MODEL_STRATEGY=hybrid
  export DEBATE_API_BASE_URL=https://api.openai.com/v1
  export DEBATE_API_KEY=your_key
  export DEBATE_API_MODEL=gpt-4o-mini
  ```
