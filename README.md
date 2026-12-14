# ASTra — C++ & Python AST Plagiarism Detection Engine

[![ASTra CI](https://github.com/Arpitmurailya18/ASTra/actions/workflows/ci.yml/badge.svg)](https://github.com/Arpitmurailya18/ASTra/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-000000?logo=vercel)](https://astra-umber-pi.vercel.app)
[![Python 3.11](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-Vite-61DAFB?logo=react&logoColor=black)](https://react.dev/)

**ASTra** is a full-stack Abstract Syntax Tree (AST) plagiarism detection engine built for competitive programming contests and university assignments. Instead of comparing raw text or token streams, it parses **C++** and **Python** submissions with Tree-sitter, normalizes obfuscated constructs, strips shared boilerplate automatically, prunes 99.96%+ of non-matching pairs via an inverted index, and visualizes collusion rings as interactive graphs.

**Live App:** [https://astra-umber-pi.vercel.app](https://astra-umber-pi.vercel.app) *(includes a one-click 8-file mixed C++ & Python sample contest — no login or files required)*

---

## Benchmarks (Real Contest Datasets at ≥ 80% Threshold)

| Submissions ($N$) | Possible Pairs $\binom{N}{2}$ | Candidates Verified | Search Space Pruned | Flagged Pairs | Plagiarism Rings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **961** | 461,280 | 192 | **99.96%** | 103 | 30 |
| **2,000** | 1,999,000 | 490 | **99.975%** | 244 | 68 |

---

## Core Architecture & Engineering Highlights

- **Multi-Language Normalized AST Engine (`tree-sitter-cpp` & `tree-sitter-python`):** Strips comments, imports, and qualifiers; unwraps single-statement blocks; and normalizes variable identifiers, numeric/string literals, primitive types (`int`, `long long`, `auto`), and loops (`for`, `while`, `for-range`) before bottom-up BLAKE2b subtree hashing. Mixed `.cpp`/`.py` batches are automatically isolated by language.
- **Hybrid Structural Scoring:** Combines normalized subtree hash overlap ($0.55$ weight) with AST node-profile similarity ($0.45$ weight) to catch heavy obfuscation while keeping distinct algorithms low.
- **Automatic Boilerplate Filtering:** Uses Document Frequency filtering (analogous to Stanford MOSS's `-m` flag) to ignore AST subtrees appearing in `>65%` of submissions—automatically stripping shared fast I/O macros and competitive programming templates.
- **Sub-Quadratic Scaling (Exact Inverted-Index Pruning):** Maps non-boilerplate subtree hashes to file postings and applies an exact mathematical upper bound to skip non-matching pairs with **zero false negatives** compared to brute-force $O(N^2)$ (verified in CI).
- **Density-Constrained DSU Clustering & Bridge-Cutting:** Sorts flagged edges in Kruskal order and enforces cross-edge density before merging components via Disjoint Set Union (DSU), cutting weak bridge edges to prevent loose chain artifacts.
- **Interactive SVG Ring Graph & Monaco Inspector:** Visualizes each multi-student ring with hub-degree highlighting and clickable similarity edges that jump straight into a side-by-side Monaco Editor with red AST subtree highlights and per-language workspaces.
- **Async Background Jobs & Production Hardening:**
  - Background worker thread with thread-local Tree-sitter parsers, live progress polling (`GET /jobs/{job_id}`), concurrency locking (`409 Conflict`), and automatic session resume on reload.
  - Bounded stream extraction against zip bombs (**25 MB** compressed ZIP / **100 MB** uncompressed text / **512 KB** per file / **3,000** files max) plus TTL-based in-memory job eviction (`MAX_STORED_JOBS = 3`) for 512 MB cloud containers.
  - `/status` health alias alongside `/health` to bypass browser ad-blocker telemetry filters.
- **Authentication & Session Hygiene:** JWT + `bcrypt` authentication with Name/Organization profiles, automatic guest-scan claiming into **Saved History** upon login/registration, and full workspace wiping on logout.

---

## Tech Stack & Cloud Deployment

| Layer | Technologies |
| :--- | :--- |
| **Backend** | Python 3.11, FastAPI, `tree-sitter-cpp`, `tree-sitter-python`, SQLAlchemy, PyJWT, `bcrypt` |
| **Frontend** | React, Vite, Monaco Editor (`@monaco-editor/react`), custom zero-dependency SVG Ring Graph |
| **Database** | Neon PostgreSQL (production) / SQLite (local development) |
| **Infrastructure & CI** | Docker & Docker Compose, Vercel (frontend), Render (Docker backend), UptimeRobot, GitHub Actions (`pytest` + Vite build) |

---

## Screenshots

<!-- Drop screenshots into docs/screenshots/ and uncomment below -->
<!--
![ASTra Contest Scanner & KPI Dashboard](docs/screenshots/scanner-dashboard.png)
![Interactive SVG Plagiarism Ring Graph](docs/screenshots/ring-graph.png)
![Side-by-Side Monaco AST Inspector](docs/screenshots/monaco-inspector.png)
-->

---

## Quick Start (Docker Compose)

```bash
git clone [https://github.com/Arpitmurailya18/ASTra.git](https://github.com/Arpitmurailya18/ASTra.git)
cd ASTra
docker compose up --build
```

- **Frontend:** `http://localhost:3000`
- **Backend API & Docs:** `http://localhost:8000/docs`

### Running the Automated Test Suite (`pytest`)

The 11-test suite verifies C++ & Python AST normalization, boilerplate filtering, exact score equivalence between inverted-index pruning and brute-force $O(N^2)$, DSU bridge-cutting, auth validation, zip-bomb rejection, and guest-scan history claiming.

```bash
docker compose exec backend sh -c "pip install -q -r requirements-dev.txt && pytest -v"
```

---

## Environment Variables

| Variable | Service | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | Backend | PostgreSQL connection string (defaults to local SQLite if unset) |
| `JWT_SECRET_KEY` | Backend | Secret key used to sign JWT access tokens |
| `ALLOWED_ORIGINS` | Backend | Comma-separated CORS origins (e.g., `https://astra-umber-pi.vercel.app,http://localhost:3000`) |
| `AST_PARSE_WORKERS` | Backend | Worker threads for AST parsing (default `1` for 512 MB instances) |
| `VITE_API_URL` | Frontend | Deployed backend base URL (defaults to `http://localhost:8000`) |