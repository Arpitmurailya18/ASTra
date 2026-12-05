# ASTra — C++ AST Plagiarism & Code Similarity Engine

ASTra is a full-stack, Abstract Syntax Tree (AST) plagiarism detection engine built for competitive programming contests. Instead of comparing raw text or token streams, it parses C++ source files with Tree-sitter, normalizes equivalent language constructs, filters shared contest boilerplate automatically, and groups transitive collusion rings using Disjoint Set Union (DSU).

---

## Benchmarks (Real Contest Datasets at ≥ 80% Threshold)

| Submissions ($N$) | Possible Pairs $\binom{N}{2}$ | Candidates Verified | Search Space Pruned | Flagged Pairs | Plagiarism Rings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **961** | 461,280 | 192 | **99.96%** | 103 | 30 |
| **2,000** | 1,999,000 | 490 | **99.975%** | 244 | 68 |

---

## Core Architecture & Features

* **Normalized C++ AST Engine (`tree-sitter-cpp`):** Strips comments and qualifiers (`const`), unwraps single-statement `{ ... }` blocks, and normalizes equivalent types (`int`, `ll`, `auto`) and loops (`for`, `while`, `for-range`) before bottom-up BLAKE2b subtree hashing.
* **Automatic Boilerplate Filtering:** Uses Document Frequency filtering (analogous to Stanford MOSS's `-m` flag) to ignore AST subtrees appearing in `>65%` of submissions—automatically stripping shared fast I/O and competitive programming templates.
* **Sub-Quadratic Scaling (Inverted Index + Exact Pruning):** Maps non-boilerplate subtree hashes to file postings and applies an exact mathematical upper bound to skip non-matching pairs without false negatives.
* **Transitive Plagiarism Rings (DSU + Graph Density):** Groups transitive matches ($A \sim B, B \sim C \implies \{A, B, C\}$) via Union-Find and computes ring edge density $\frac{E}{k(k-1)/2}$ to distinguish tight copy rings from loose chains.
* **Async Background Jobs & Concurrency Lock:** Runs heavy batch and `.zip` scans in a background worker thread with live progress polling (`GET /jobs/{job_id}`), UI locking (`409 Conflict` on overlapping scans), and automatic session resume on page refresh.
* **Production Hardening:** Enforces bounded stream reads to block zip bombs (25 MB compressed / 100 MB uncompressed / 512 KB per file / 3,000 files max), TTL-based in-memory job eviction, and a `GET /health` endpoint.
* **Interactive Review & Persistence:** Side-by-side Monaco Editor with line-level red subtree highlights, dynamic threshold slider, CSV report export, JWT + bcrypt authentication, and SQLite/SQLAlchemy scan history.

---

## Tech Stack

* **Backend:** Python 3.11, FastAPI, Tree-sitter (`tree-sitter-cpp`), SQLAlchemy, SQLite, PyJWT, bcrypt
* **Frontend:** React, Vite, Monaco Editor (`@monaco-editor/react`)
* **Infrastructure:** Docker & Docker Compose

---

## Quick Start (Docker Compose)

```bash
git clone [https://github.com/](https://github.com/)Arpitmurailya18/ASTra.git
cd ASTra
docker compose up --build
