import io
import json
import uuid
import zipfile
import threading
from typing import List, Optional

import jwt
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Depends, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import engine, Base, get_db, SessionLocal
from models import User, ScanHistory
from auth import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    SECRET_KEY,
    ALGORITHM,
)
from engine import (
    analyze_code,
    compare_universal_fingerprints,
    run_fast_batch_engine,
)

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

# --- In-Memory Job Tracker & Concurrency Lock ---
JOBS = {}
JOB_LOCK = threading.Lock()
ACTIVE_JOB_ID = None


def get_optional_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(optional_security),
    db: Session = Depends(get_db),
) -> Optional[User]:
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


# --- Background Worker ---
def execute_scan_job(job_id: str, file_dict: dict, threshold: float, scan_name: str, user_id: Optional[int]):
    global ACTIVE_JOB_ID

    def update_progress(pct: int, msg: str):
        JOBS[job_id]["progress"] = pct
        JOBS[job_id]["message"] = msg

    try:
        result = run_fast_batch_engine(
            file_dict=file_dict,
            threshold=threshold,
            max_doc_freq=0.65,
            progress_cb=update_progress,
        )

        # Save to SQLite using a fresh thread-safe session if logged in
        if user_id is not None:
            db = SessionLocal()
            try:
                record = ScanHistory(
                    user_id=user_id,
                    scan_name=scan_name,
                    threshold=threshold,
                    total_comparisons=result["total_comparisons_made"],
                    flagged_count=len(result["suspicious_pairs"]),
                    boilerplate_ignored=result["boilerplate_subtrees_ignored"],
                    results_json=json.dumps(result),
                )
                db.add(record)
                db.commit()
            finally:
                db.close()

        JOBS[job_id]["status"] = "completed"
        JOBS[job_id]["progress"] = 100
        JOBS[job_id]["message"] = "Scan complete."
        JOBS[job_id]["result"] = result

    except Exception as e:
        JOBS[job_id]["status"] = "failed"
        JOBS[job_id]["error"] = str(e)
        JOBS[job_id]["message"] = f"Scan failed: {str(e)}"
    finally:
        with JOB_LOCK:
            if ACTIVE_JOB_ID == job_id:
                ACTIVE_JOB_ID = None


def start_background_scan(file_dict: dict, threshold: float, scan_name: str, user_id: Optional[int]):
    global ACTIVE_JOB_ID

    with JOB_LOCK:
        if ACTIVE_JOB_ID is not None:
            raise HTTPException(
                status_code=409,
                detail="Another scan is already in progress. Please wait for it to finish."
            )
        job_id = str(uuid.uuid4())
        ACTIVE_JOB_ID = job_id
        JOBS[job_id] = {
            "job_id": job_id,
            "status": "running",
            "progress": 0,
            "message": "Starting scan...",
            "scan_name": scan_name,
            "result": None,
            "error": None,
        }

    worker = threading.Thread(
        target=execute_scan_job,
        args=(job_id, file_dict, threshold, scan_name, user_id),
        daemon=True,
    )
    worker.start()
    return {"job_id": job_id, "status": "running"}


# --- Comparison Endpoints ---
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
    current_user: Optional[User] = Depends(get_optional_user),
):
    file_dict = {f.filename: f.source_code for f in submission.files}
    if len(file_dict) < 2:
        raise HTTPException(status_code=400, detail="Please upload at least 2 C++ files.")

    user_id = current_user.id if current_user else None
    return start_background_scan(
        file_dict, submission.threshold, f"Batch Scan ({len(file_dict)} files)", user_id
    )


@app.post("/compare-zip")
async def compare_zip(
    file: UploadFile = File(...),
    threshold: float = Form(80.0),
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

    user_id = current_user.id if current_user else None
    return start_background_scan(file_dict, threshold, file.filename, user_id)


# --- Job Polling Endpoints ---
@app.get("/jobs/active")
def get_active_job():
    with JOB_LOCK:
        if ACTIVE_JOB_ID and ACTIVE_JOB_ID in JOBS:
            return JOBS[ACTIVE_JOB_ID]
    return {"active": False}


@app.get("/jobs/{job_id}")
def get_job_status(job_id: str):
    if job_id not in JOBS:
        raise HTTPException(status_code=404, detail="Job not found.")
    return JOBS[job_id]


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
