import io
import json
import zipfile
from typing import List, Optional
from itertools import combinations

import jwt
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Depends, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import engine, Base, get_db
from models import User, ScanHistory
from auth import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    SECRET_KEY,
    ALGORITHM,
)
from engine import analyze_code, find_boilerplate_hashes, compare_universal_fingerprints

# Create SQLite tables automatically on startup
Base.metadata.create_all(bind=engine)

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

optional_security = HTTPBearer(auto_error=False)

def get_optional_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(optional_security),
    db: Session = Depends(get_db),
) -> Optional[User]:
    """Returns the logged-in User if a valid Bearer token is sent, otherwise None."""
    if not credentials:
        return None
    try:
        payload = jwt.decode(credentials.credentials, SECRET_KEY, algorithms=[ALGORITHM])
        user_id = int(payload.get("sub"))
        return db.query(User).filter(User.id == user_id).first()
    except (jwt.PyJWTError, TypeError, ValueError):
        return None


# --- Request Schemas ---
class AuthRequest(BaseModel):
    email: str
    password: str

class FileData(BaseModel):
    filename: str
    source_code: str

class BatchSubmission(BaseModel):
    files: List[FileData]
    threshold: float = 80.0

class CodeSubmission(BaseModel):
    source_code_1: str
    source_code_2: str


# --- Auth Endpoints ---
@app.post("/register")
def register(req: AuthRequest, db: Session = Depends(get_db)):
    email = req.email.strip().lower()
    if len(req.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=400, detail="Email is already registered.")

    user = User(email=email, hashed_password=hash_password(req.password))
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.email)
    return {"access_token": token, "email": user.email}


@app.post("/login")
def login(req: AuthRequest, db: Session = Depends(get_db)):
    email = req.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(req.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")

    token = create_access_token(user.id, user.email)
    return {"access_token": token, "email": user.email}


# --- Core Comparison Logic ---
def run_batch_analysis(file_dict: dict, threshold: float):
    fingerprints = {name: analyze_code(code) for name, code in file_dict.items()}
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
                "shared_blocks_2": match2,
            })

    results.sort(key=lambda x: x["similarity_score"], reverse=True)

    flagged_names = {r["student_1"] for r in results} | {r["student_2"] for r in results}
    flagged_files_content = {name: file_dict[name] for name in flagged_names}

    return {
        "suspicious_pairs": results,
        "total_comparisons_made": len(file_dict) * (len(file_dict) - 1) // 2,
        "boilerplate_subtrees_ignored": len(boilerplate_hashes),
        "files_content": flagged_files_content,
    }


def save_scan_if_logged_in(db: Session, user: Optional[User], scan_name: str, threshold: float, result: dict):
    if not user:
        return
    record = ScanHistory(
        user_id=user.id,
        scan_name=scan_name,
        threshold=threshold,
        total_comparisons=result["total_comparisons_made"],
        flagged_count=len(result["suspicious_pairs"]),
        boilerplate_ignored=result["boilerplate_subtrees_ignored"],
        results_json=json.dumps(result),
    )
    db.add(record)
    db.commit()


@app.post("/compare")
def compare_code(submission: CodeSubmission):
    fp1 = analyze_code(submission.source_code_1)
    fp2 = analyze_code(submission.source_code_2)
    score, match1, match2 = compare_universal_fingerprints(fp1, fp2)
    return {
        "similarity_score": score,
        "shared_blocks_1": match1,
        "shared_blocks_2": match2,
    }


@app.post("/compare-batch")
def compare_batch(
    submission: BatchSubmission,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_optional_user),
):
    file_dict = {f.filename: f.source_code for f in submission.files}
    result = run_batch_analysis(file_dict, submission.threshold)
    save_scan_if_logged_in(
        db, current_user, f"Batch Scan ({len(file_dict)} files)", submission.threshold, result
    )
    return result


@app.post("/compare-zip")
async def compare_zip(
    file: UploadFile = File(...),
    threshold: float = Form(80.0),
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_optional_user),
):
    if not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Please upload a valid .zip file.")

    contents = await file.read()
    file_dict = {}

    try:
        with zipfile.ZipFile(io.BytesIO(contents)) as zf:
            for info in zf.infolist():
                if info.is_dir() or "__MACOSX" in info.filename or info.filename.startswith("."):
                    continue
                if info.filename.lower().endswith((".cpp", ".cc", ".cxx")):
                    file_dict[info.filename] = zf.read(info.filename).decode("utf-8", errors="replace")
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Corrupted or invalid ZIP archive.")

    if len(file_dict) < 2:
        raise HTTPException(status_code=400, detail="ZIP archive must contain at least 2 C++ (.cpp) files.")

    result = run_batch_analysis(file_dict, threshold)
    save_scan_if_logged_in(db, current_user, file.filename, threshold, result)
    return result


# --- Scan History Endpoints (Protected) ---
@app.get("/history")
def get_history(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    scans = (
        db.query(ScanHistory)
        .filter(ScanHistory.user_id == current_user.id)
        .order_by(ScanHistory.created_at.desc())
        .all()
    )
    return [
        {
            "id": s.id,
            "scan_name": s.scan_name,
            "threshold": s.threshold,
            "total_comparisons": s.total_comparisons,
            "flagged_count": s.flagged_count,
            "boilerplate_ignored": s.boilerplate_ignored,
            "created_at": s.created_at.isoformat(),
        }
        for s in scans
    ]


@app.get("/history/{scan_id}")
def get_scan_detail(
    scan_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    scan = (
        db.query(ScanHistory)
        .filter(ScanHistory.id == scan_id, ScanHistory.user_id == current_user.id)
        .first()
    )
    if not scan:
        raise HTTPException(status_code=404, detail="Scan not found.")
    return json.loads(scan.results_json)


@app.delete("/history/{scan_id}")
def delete_scan(
    scan_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    scan = (
        db.query(ScanHistory)
        .filter(ScanHistory.id == scan_id, ScanHistory.user_id == current_user.id)
        .first()
    )
    if not scan:
        raise HTTPException(status_code=404, detail="Scan not found.")
    db.delete(scan)
    db.commit()
    return {"deleted": True}
