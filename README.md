# DEBATE AI — Collaborative Intelligence Through Multi-Agent Reasoning

**DEBATE AI** is a research-grade Multi-Agent Debate & Reasoning Engine implementing **Hybrid Debate and Collaboration with Adaptive Agent Selection**, built with **FastAPI**, **LangGraph**, **SymPy**, and a monochrome **React + Tailwind CSS** web console.

Instead of relying on a single LLM call or fixed all-agent round-robin chatter, DEBATE AI dynamically selects specialized agents by domain and complexity, grounds quantitative claims with automated SymPy/AST verification, enforces structured argument schemas, stops early on semantic convergence or diminishing evidence novelty, evaluates arguments with an evidence-first judge (explicitly preserving unresolved disagreements), and benchmarks itself across **E1–E6** ablations on **GSM8K**, **MATH**, and **GPQA**.

---

## System Architecture

```mermaid
flowchart LR
    Q["User Challenge & Constraints"] --> C["Adaptive Classifier & UCB1 Router"]
    Q --> V["SymPy / AST Verifier"]
    C --> R0["Round 0: Independent Reasoning"]
    V --> R0
    R0 --> D["Debate Rounds: Critic -> Researcher -> Alternative -> Proposer"]
    D --> S{"Intelligent Stop?"}
    S -- "Continue" --> D
    S -- "Converged / No Novelty / Budget" --> J["Evidence-Based Judge (6-Axis Rubric)"]
    J --> Y["Synthesizer (Answer + Unresolved Disagreements)"]
```

### Specialized Agent Roster
| Agent | Role | Responsibility |
| :--- | :--- | :--- |
| **Agent A — Proposer** | `proposer` | Develops initial structured hypothesis and revises against verified feedback. |
| **Agent B — Critic** | `critic` | Identifies logical gaps, arithmetic slips, hidden assumptions, and edge cases. |
| **Agent C — Researcher** | `researcher` | Supplies domain evidence, hardware/runtime constraints, and SymPy/AST checks. |
| **Agent D — Alternative** | `alternative` | Proposes competing paradigms and trade-offs to prevent premature lock-in. |
| **Agent E — Judge** | `judge` | Evaluates 6 rubric dimensions and flags consensus without evidence. |
| **Agent F — Synthesizer** | `synthesizer` | Produces the calibrated conclusion, caveats, and preserved disagreements. |

---

## Core Research Contributions

1. **Adaptive Agent Selection ([classifier.py](backend/app/engine/classifier.py)):** Classifies queries (`mathematical`, `coding`, `technical`, `scientific`, `subjective`, `general`) and complexity, activates minimal effective debaters, and updates `(problem_type, agent_subset)` utility weights online via UCB1.
2. **Structured Argument Schema ([schemas.py](backend/app/schemas.py)):** Every turn emits `{ claim, reasoning, evidence, assumptions, limitations, confidence, proposed_answer, rebuttals }`, enabling targeted `RebuttalLink` tracking.
3. **Intelligent Stopping ([stopping.py](backend/app/engine/stopping.py)):** Terminates early on symbolic answer equivalence + n-gram cosine convergence, low evidence novelty, marginal quality saturation, or token/call budget limits.
4. **Evidence-Based Judge & Disagreement Preservation ([judge.py](backend/app/engine/judge.py)):** Scores `factual_correctness`, `logical_consistency`, `evidence_quality`, `counterargument_handling`, `uncertainty_calibration`, and `claim_support_ratio`. Enforces `consensus_without_evidence_warning` (*agreement alone does not establish truth*) and surfaces `unresolved_disagreements`.
5. **Symbolic & Arithmetic Grounding ([verifier.py](backend/app/engine/verifier.py)):** Uses SymPy and safe AST evaluation to verify algebraic equations and arithmetic expressions, and to grade symbolically equivalent answers (`0.5 == 1/2`).

---

## E1–E6 Experiment Matrix

| ID | System | Active Debaters | Structured Schema | Adaptive Selection | Early Stopping |
| :--- | :--- | :--- | :---: | :---: | :---: |
| **E1** | Single LLM | Proposer | Optional | No | N/A |
| **E2** | Independent Multi-Agent | Proposer, Researcher, Alternative | Yes | No | N/A |
| **E3** | Fixed-Round Debate | All 4 debaters + Judge + Synth | No (prose) | No | No |
| **E4** | Structured Criticism Debate | All 4 debaters + Judge + Synth | Yes | No | No |
| **E5** | Adaptive Agent Selection | Dynamic subset | Yes | Yes | No |
| **E6** | **Full Proposed DEBATE AI** | **Dynamic subset** | **Yes** | **Yes** | **Yes** |

### Offline Simulator Baseline (`token_budget=4000`, 26 items across GSM8K, MATH, GPQA)
> *Measured using `SimulatorAdapter` for reproducible CI/ablation verification (`benchmarks/results_latest.json`). Run with `--strategy api` or `--strategy shared_local` for live LLM evaluation.*

| Experiment | Accuracy | Quality | Avg Tokens | Avg Calls | Avg Rounds |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **E1** Single LLM | 77.5% | 0.852 | 151.5 | 1.00 | 1.00 |
| **E2** Independent | 100.0% | 0.852 | 602.5 | 4.00 | 1.00 |
| **E3** Fixed Debate | 100.0% | 0.877 | 2264.8 | 18.00 | 4.00 |
| **E4** Structured Debate | 100.0% | 0.922 | 2831.0 | 18.00 | 4.00 |
| **E5** Adaptive Fixed | 100.0% | 0.922 | 1358.4 | 10.83 | 4.00 |
| **E6** Full DEBATE AI | **100.0%** | **0.897** | **1006.6** | **8.11** | **2.74** |

---

## Model Backends & Free LLM API

- **Frontend-Only Free LLM API (`api`):** Pre-defined free providers (`Groq`, `Google Gemini`, `OpenRouter :free`, and `Local Ollama`) configured directly in the UI's **Free LLM API** panel. Keys are stored only in browser `localStorage`, validated against `FREE_LLM_PRESETS`, and redacted (`***`) before database persistence—never read from server environment variables.
- **Local 4-bit Quantized Hugging Face (`shared_local`):** Optimized for **4 GB VRAM GPUs (e.g., NVIDIA RTX 2050)** using 4-bit NF4 `bitsandbytes`, sequential `asyncio.Lock` execution, capped context (`1536` input / `384` new tokens), automatic JSON repair, and CUDA cache cleanup.
- **Hybrid (`hybrid`):** Combines local 4-bit `proposer`/`critic`/`synthesizer` with external API `researcher`/`alternative`/`judge`.
- **Simulator (`simulator`):** Zero-dependency deterministic engine for instant demos and automated tests.

---

## Web Application & API Endpoints

The React + Tailwind monochrome console (with desktop split view and compact mobile bottom-tab navigation) includes **Debate Room** (live background compute pipeline + WebSocket stream), **Agents**, **Argument Map**, **Timeline**, **Judge & Verdict**, and **Benchmarks**.

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, default strategy, and storage backend (`sqlite` / `postgres`) |
| `GET /api/ready` | Database readiness probe |
| `GET /api/models/status` | Live CUDA GPU/VRAM, installed packages, and `FREE_LLM_PRESETS` |
| `POST /api/models/test` | Verify a frontend-supplied free LLM API key and preset model |
| `POST /api/debates` / `GET /api/debates` | Run or list persisted debate sessions |
| `WS /ws/debates` | Real-time streaming (`phase_started`, `selection`, `verification_checks`, `agent_thinking`, `argument`, `round_complete`, `judge`, `synthesis`, `heartbeat`) |
| `POST /api/benchmarks/jobs` & `GET /api/benchmarks/jobs/{id}` | Non-blocking E1–E6 benchmark runner with progress polling |
| `GET /api/policy/arms` | Inspect learned UCB1 adaptive selection rewards |

---

## Quick Start

### 1. Local Development
```bash
git clone https://github.com/subhoxsaha/debate.git
cd debate

# Backend (Python 3.11+)
uv venv .venv && source .venv/bin/activate
uv pip install -e ".[dev]"
uvicorn backend.app.main:app --reload --port 8000

# Frontend (in a second terminal)
cd frontend
npm install && npm run dev
```
Open `http://localhost:5173`.

### 2. Unified Single-Command Production Server
Builds `frontend/dist` (if needed) and serves both the UI and API/WebSockets from FastAPI on port `8000`:
```bash
./scripts/start.sh
```
Open `http://localhost:8000`.

### 3. Local RTX 2050 4-bit Quantized Setup
```bash
uv pip install -e ".[local-hf]"
```
Then select **RTX 2050 4-bit** in the UI (defaults to `Qwen/Qwen2.5-1.5B-Instruct`).

### 4. Benchmark CLI
```bash
python -m benchmarks.run_suite --dataset all --budget 4000 --limit 10 --output benchmarks/results_latest.json
```

### 5. Run Tests
```bash
pytest backend/tests -v
```

---

## Cloud & Container Deployment

### Docker Compose (App + PostgreSQL 16)
```bash
cp .env.example .env
docker compose up --build -d
```

### Free Cloud Deployment (Render + Neon/Supabase)
This repository includes [Dockerfile](Dockerfile) (multi-stage Node + Python 3.12 with `--proxy-headers` and `/api/ready` healthcheck) and a [render.yaml](render.yaml) Blueprint:
1. Create a free PostgreSQL database on **Neon** or **Supabase** (optional; falls back gracefully to SQLite if omitted).
2. On **Render**, create a **Blueprint** or **Docker Web Service** from your fork, set **Health Check Path** to `/api/ready`, and optionally set `DEBATE_POSTGRES_DSN`.
3. Open your deployed URL, expand **Free LLM API**, select **Groq** / **Google Gemini** / **OpenRouter**, paste your free API key, click **Test Connection**, and launch a debate.

---

## Project Structure

```text
.
├── Dockerfile                  # Multi-stage frontend build + FastAPI runtime
├── docker-compose.yml          # App + PostgreSQL 16 stack
├── render.yaml                 # Render Docker Blueprint
├── pyproject.toml              # Python dependencies & [dev], [local-hf], [benchmarks], [postgres] extras
├── docs/RESEARCH_PROPOSAL.md   # Finalized research proposal & 12-week roadmap
├── scripts/start.sh            # Unified production launcher
├── backend/
│   ├── app/
│   │   ├── main.py             # FastAPI REST, WebSocket heartbeats, async benchmark jobs, SPA static serving
│   │   ├── config.py           # Settings & input sanitization
│   │   ├── schemas.py          # Pydantic schemas & ApiOverrideConfig
│   │   ├── storage.py          # PostgreSQL + SQLite dual persistence with key redaction
│   │   ├── models/             # OpenAICompatibleAdapter, LocalHFAdapter, SimulatorAdapter, ModelRegistry
│   │   └── engine/             # Classifier/UCB1, LangGraph orchestrator, stopping, judge, SymPy verifier
│   └── tests/                  # Automated unit & integration test suite (20 tests)
├── benchmarks/
│   ├── datasets.py             # GSM8K, MATH, GPQA loaders + offline splits
│   ├── experiments.py          # E1–E6 ablation suite runner
│   ├── metrics.py              # SymPy-backed grading & efficiency metrics
│   ├── run_suite.py            # CLI benchmark runner
│   └── data/                   # Bundled GSM8K, MATH, GPQA sample JSONL files
└── frontend/                   # React + Vite + Tailwind CSS monochrome UI
```
