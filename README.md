# ASTra — AST-Based C++ Code Similarity & Anti-Plagiarism Engine

A high-performance, full-stack application built for competitive programming organizers to detect structural plagiarism in C++ submissions. 

Unlike traditional string-matching tools, this engine uses **Abstract Syntax Trees (AST)** via Tree-sitter to analyze the mathematical and logical structure of the code. It successfully defeats common cheating tactics like variable renaming and whitespace manipulation.

## ✨ Features
* **Pairwise Batch Processing:** Upload a folder of 50+ `.cpp` submissions, and the engine automatically calculates `N(N-1)/2` combinations in memory.
* **Weighted Spatial Highlighting:** Identifies identical logic blocks (like nested loops or arrays) and uses Monaco Editor's Decoration API to visually highlight the exact copied lines, similar to Stanford's MOSS.
* **CSV Reporting:** Instantly export flagged suspicious pairs to a CSV file.

## 🛠️ Tech Stack
* **Backend:** Python 3.11, FastAPI, Tree-sitter (C++)
* **Frontend:** React, Vite, Monaco Editor (VS Code Engine)
* **Infrastructure:** Docker & Docker Compose

## 🚀 How to Run (Local Development)
This project is fully containerized. You do not need to install Python or Node locally.

1. Clone the repository:
   ```bash
   git clone [https://github.com/Arpitmurailya18/code-comparator.git](https://github.com/Arpitmurailya18/code-comparator.git)
   cd code-comparator
