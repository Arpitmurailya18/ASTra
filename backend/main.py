import io
import zipfile
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List
from itertools import combinations

from engine import analyze_code, find_boilerplate_hashes, compare_universal_fingerprints

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class FileData(BaseModel):
    filename: str
    source_code: str

class BatchSubmission(BaseModel):
    files: List[FileData]
    threshold: float = 80.0

class CodeSubmission(BaseModel):
    source_code_1: str
    source_code_2: str

def run_batch_analysis(file_dict: dict, threshold: float):
    """Shared batch comparison logic used by both /compare-batch and /compare-zip."""
    fingerprints = {
        name: analyze_code(code) for name, code in file_dict.items()
    }

    boilerplate_hashes = find_boilerplate_hashes(fingerprints, max_doc_freq=0.5)
    results = []

    for (name1, fp1), (name2, fp2) in combinations(fingerprints.items(), 2):
        score, match1, match2 = compare_universal_fingerprints(
            fp1, fp2, ignored_hashes=boilerplate_hashes
        )
        if score >= threshold:
            results.append({
                "student_1": name1,
                "student_2": name2,
                "similarity_score": score,
                "shared_blocks_1": match1,
                "shared_blocks_2": match2
            })

    results.sort(key=lambda x: x["similarity_score"], reverse=True)

    # Only send back source code for flagged students (keeps JSON payload small)
    flagged_names = set()
    for r in results:
        flagged_names.add(r["student_1"])
        flagged_names.add(r["student_2"])

    flagged_files_content = {name: file_dict[name] for name in flagged_names}

    return {
        "suspicious_pairs": results,
        "total_comparisons_made": len(file_dict) * (len(file_dict) - 1) // 2,
        "boilerplate_subtrees_ignored": len(boilerplate_hashes),
        "files_content": flagged_files_content
    }

@app.post("/compare")
def compare_code(submission: CodeSubmission):
    fp1 = analyze_code(submission.source_code_1)
    fp2 = analyze_code(submission.source_code_2)
    score, match1, match2 = compare_universal_fingerprints(fp1, fp2)
    return {
        "similarity_score": score,
        "shared_blocks_1": match1,
        "shared_blocks_2": match2
    }

@app.post("/compare-batch")
def compare_batch(submission: BatchSubmission):
    file_dict = {f.filename: f.source_code for f in submission.files}
    return run_batch_analysis(file_dict, submission.threshold)

@app.post("/compare-zip")
async def compare_zip(
    file: UploadFile = File(...),
    threshold: float = Form(80.0)
):
    if not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Please upload a valid .zip file.")

    contents = await file.read()
    file_dict = {}

    try:
        with zipfile.ZipFile(io.BytesIO(contents)) as zf:
            for info in zf.infolist():
                # Skip folders, macOS metadata, and hidden files
                if info.is_dir() or "__MACOSX" in info.filename or info.filename.startswith("."):
                    continue
                if info.filename.lower().endswith((".cpp", ".cc", ".cxx")):
                    raw_bytes = zf.read(info.filename)
                    file_dict[info.filename] = raw_bytes.decode("utf-8", errors="replace")
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Corrupted or invalid ZIP archive.")

    if len(file_dict) < 2:
        raise HTTPException(
            status_code=400,
            detail="ZIP archive must contain at least 2 C++ (.cpp) files."
        )

    return run_batch_analysis(file_dict, threshold)
