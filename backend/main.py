import gc
import io
import os
import json
import time
import uuid
import zipfile
import threading
from typing import List, Optional

import jwt
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Depends, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy import inspect, text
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


def ensure_schema_updates():
    inspector = inspect(engine)
    if "users" in inspector.get_table_names():
        columns = [col["name"] for col in inspector.get_columns("users")]
        if "name" not in columns:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE users ADD COLUMN name VARCHAR(120)"))


ensure_schema_updates()

app = FastAPI(title="ASTra C++ & Python Plagiarism Engine")

# --- Production Limits ---
SUPPORTED_EXTENSIONS = (".cpp", ".cc", ".cxx", ".py")
MAX_ZIP_UPLOAD_BYTES = 25 * 1024 * 1024      # 25 MB compressed ZIP limit
MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024   # 100 MB total extracted text limit
MAX_SINGLE_FILE_BYTES = 512 * 1024           # 512 KB per source file
MAX_FILES_PER_SCAN = 3000                    # Max submissions per batch/ZIP
JOB_TTL_SECONDS = 600                        # Evict finished jobs from RAM after 10 mins
MAX_STORED_JOBS = 3                          # Keep at most 3 completed jobs in RAM (512 MB safe)

DEFAULT_ORIGINS = "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173"
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", DEFAULT_ORIGINS).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

optional_security = HTTPBearer(auto_error=False)

JOBS = {}
JOB_LOCK = threading.Lock()
ACTIVE_JOB_ID = None


def cleanup_old_jobs():
    """Evicts expired or excess completed/failed jobs from RAM (call under JOB_LOCK)."""
    now = time.time()
    finished_ids = [
        jid for jid, job in JOBS.items()
        if jid != ACTIVE_JOB_ID and job["status"] in ("completed", "failed")
    ]

    for jid in finished_ids:
        finished_at = JOBS[jid].get("finished_at") or 0
        if now - finished_at > JOB_TTL_SECONDS:
            del JOBS[jid]

    remaining = sorted(
        [
            (jid, JOBS[jid].get("finished_at") or 0)
            for jid in JOBS
            if jid != ACTIVE_JOB_ID and JOBS[jid]["status"] in ("completed", "failed")
        ],
        key=lambda x: x[1],
        reverse=True,
    )
    for jid, _ in remaining[MAX_STORED_JOBS:]:
        del JOBS[jid]


def extract_zip_bytes(contents: bytes) -> dict:
    """Safely extracts C++ & Python files from raw ZIP bytes with zip-bomb protection."""
    file_dict = {}
    total_uncompressed = 0

    try:
        with zipfile.ZipFile(io.BytesIO(contents)) as zf:
            for info in zf.infolist():
                if info.is_dir() or "__MACOSX" in info.filename or info.filename.startswith("."):
                    continue
                if not info.filename.lower().endswith(SUPPORTED_EXTENSIONS):
                    continue

                if len(file_dict) >= MAX_FILES_PER_SCAN:
                    raise ValueError(f"ZIP archive exceeds maximum limit of {MAX_FILES_PER_SCAN} source files.")

                with zf.open(info) as member_file:
                    raw_bytes = member_file.read(MAX_SINGLE_FILE_BYTES + 1)

                if len(raw_bytes) > MAX_SINGLE_FILE_BYTES:
                    continue

                total_uncompressed += len(raw_bytes)
                if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
                    raise ValueError("Uncompressed ZIP contents exceed the 100 MB safety limit.")

                file_dict[info.filename] = raw_bytes.decode("utf-8", errors="replace")
    except zipfile.BadZipFile:
        raise ValueError("Corrupted or invalid ZIP archive.")

    if len(file_dict) < 2:
        raise ValueError("ZIP archive must contain at least 2 supported source files (.cpp, .py).")

    return file_dict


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
    name: Optional[str] = None


class FileData(BaseModel):
    filename: str
    source_code: str


class BatchSubmission(BaseModel):
    files: List[FileData]
    threshold: float = 80.0


class CodeSubmission(BaseModel):
    source_code_1: str
    source_code_2: str
    language: str = "cpp"


# --- Health Check ---
@app.get("/health")
@app.get("/status")
def health_check():
    return {
        "status": "ok",
        "supported_languages": ["cpp", "python"],
        "active_job": ACTIVE_JOB_ID is not None,
        "jobs_in_memory": len(JOBS),
    }


# --- Auth Endpoints ---
@app.post("/register")
def register(req: AuthRequest, db: Session = Depends(get_db)):
    name = (req.name or "").strip()
    email = req.email.strip().lower()
    if len(name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your name or organization (min 2 characters).")
    if len(req.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=400, detail="Email is already registered.")

    user = User(name=name, email=email, hashed_password=hash_password(req.password))
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.email)
    return {"access_token": token, "email": user.email, "name": user.name or ""}


@app.post("/login")
def login(req: AuthRequest, db: Session = Depends(get_db)):
    email = req.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(req.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")

    token = create_access_token(user.id, user.email)
    return {"access_token": token, "email": user.email, "name": user.name or ""}


# --- Background Worker ---
def execute_scan_job(
    job_id: str,
    file_dict: Optional[dict],
    threshold: float,
    scan_name: str,
    user_id: Optional[int],
    zip_bytes: Optional[bytes] = None,
):
    global ACTIVE_JOB_ID

    def update_progress(pct: int, msg: str):
        if job_id in JOBS:
            JOBS[job_id]["progress"] = pct
            JOBS[job_id]["message"] = msg

    try:
        if zip_bytes is not None:
            update_progress(2, f"Extracting {scan_name}...")
            file_dict = extract_zip_bytes(zip_bytes)
            zip_bytes = None  # Release compressed buffer immediately
            gc.collect()

        result = run_fast_batch_engine(
            file_dict=file_dict,
            threshold=threshold,
            max_doc_freq=0.65,
            progress_cb=update_progress,
        )

        # Free full batch dict now that only flagged files are needed in result
        file_dict = None
        gc.collect()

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
        JOBS[job_id]["finished_at"] = time.time()

    except Exception as e:
        JOBS[job_id]["status"] = "failed"
        JOBS[job_id]["error"] = str(e)
        JOBS[job_id]["message"] = f"Scan failed: {str(e)}"
        JOBS[job_id]["finished_at"] = time.time()
    finally:
        with JOB_LOCK:
            if ACTIVE_JOB_ID == job_id:
                ACTIVE_JOB_ID = None
            cleanup_old_jobs()
        gc.collect()


def start_background_scan(
    file_dict: Optional[dict],
    threshold: float,
    scan_name: str,
    user_id: Optional[int],
    zip_bytes: Optional[bytes] = None,
):
    global ACTIVE_JOB_ID

    with JOB_LOCK:
        cleanup_old_jobs()
        if ACTIVE_JOB_ID is not None:
            raise HTTPException(
                status_code=409,
                detail="Another scan is already in progress. Please wait for it to finish.",
            )
        job_id = str(uuid.uuid4())
        ACTIVE_JOB_ID = job_id
        JOBS[job_id] = {
            "job_id": job_id,
            "status": "running",
            "progress": 0,
            "message": "Starting scan...",
            "scan_name": scan_name,
            "threshold": threshold,
            "saved_to_history": user_id is not None,
            "claimed_by": [user_id] if user_id is not None else [],
            "result": None,
            "error": None,
            "finished_at": None,
        }

    worker = threading.Thread(
        target=execute_scan_job,
        args=(job_id, file_dict, threshold, scan_name, user_id, zip_bytes),
        daemon=True,
    )
    worker.start()
    return {"job_id": job_id, "status": "running"}


# --- Comparison Endpoints ---
@app.post("/compare")
def compare_code(submission: CodeSubmission):
    if len(submission.source_code_1.encode("utf-8")) > MAX_SINGLE_FILE_BYTES or \
       len(submission.source_code_2.encode("utf-8")) > MAX_SINGLE_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Single file exceeds 512 KB limit.")

    lang = "python" if submission.language.strip().lower() in ("python", "py") else "cpp"
    fp1 = analyze_code(submission.source_code_1, lang=lang)
    fp2 = analyze_code(submission.source_code_2, lang=lang)
    score, match1, match2 = compare_universal_fingerprints(fp1, fp2, include_highlights=True)
    return {
        "similarity_score": score,
        "language": lang,
        "shared_blocks_1": match1,
        "shared_blocks_2": match2,
    }


@app.post("/compare-batch")
def compare_batch(
    submission: BatchSubmission,
    current_user: Optional[User] = Depends(get_optional_user),
):
    if len(submission.files) < 2:
        raise HTTPException(status_code=400, detail="Please upload at least 2 supported source files (.cpp, .py).")
    if len(submission.files) > MAX_FILES_PER_SCAN:
        raise HTTPException(status_code=413, detail=f"Batch exceeds maximum limit of {MAX_FILES_PER_SCAN} files.")

    file_dict = {}
    total_bytes = 0
    for f in submission.files:
        if not f.filename.lower().endswith(SUPPORTED_EXTENSIONS):
            continue
        size = len(f.source_code.encode("utf-8"))
        if size > MAX_SINGLE_FILE_BYTES:
            continue
        total_bytes += size
        if total_bytes > MAX_UNCOMPRESSED_BYTES:
            raise HTTPException(status_code=413, detail="Batch payload exceeds 100 MB limit.")
        file_dict[f.filename] = f.source_code

    if len(file_dict) < 2:
        raise HTTPException(
            status_code=400,
            detail="At least 2 valid source files (.cpp, .py) under 512 KB are required.",
        )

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

    # Bounded read only — extraction happens inside the background worker
    contents = await file.read(MAX_ZIP_UPLOAD_BYTES + 1)
    if len(contents) > MAX_ZIP_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="ZIP archive exceeds the 25 MB upload limit.")

    user_id = current_user.id if current_user else None
    return start_background_scan(
        file_dict=None,
        threshold=threshold,
        scan_name=file.filename,
        user_id=user_id,
        zip_bytes=contents,
    )


# --- Job Polling Endpoints ---
@app.get("/jobs/active")
def get_active_job():
    with JOB_LOCK:
        if ACTIVE_JOB_ID and ACTIVE_JOB_ID in JOBS:
            return JOBS[ACTIVE_JOB_ID]
    return {"active": False}


@app.get("/jobs/{job_id}")
def get_job_status(job_id: str):
    with JOB_LOCK:
        if job_id not in JOBS:
            raise HTTPException(status_code=404, detail="Job not found or expired.")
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
            "created_at": (
                s.created_at.isoformat() + "Z"
                if s.created_at.tzinfo is None
                else s.created_at.isoformat()
            ),
        }
        for s in scans
    ]


@app.post("/history/claim/{job_id}")
def claim_guest_scan(
    job_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    with JOB_LOCK:
        job = JOBS.get(job_id)
        if not job or job["status"] != "completed" or job["result"] is None:
            raise HTTPException(status_code=404, detail="Completed scan job not found or expired.")
        if current_user.id in job.get("claimed_by", []):
            return {"saved": True, "already_saved": True}

        scan_name = job["scan_name"]
        threshold = job.get("threshold", 80.0)
        result = job["result"]
        job.setdefault("claimed_by", []).append(current_user.id)
        job["saved_to_history"] = True

    record = ScanHistory(
        user_id=current_user.id,
        scan_name=scan_name,
        threshold=threshold,
        total_comparisons=result["total_comparisons_made"],
        flagged_count=len(result["suspicious_pairs"]),
        boilerplate_ignored=result["boilerplate_subtrees_ignored"],
        results_json=json.dumps(result),
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return {"saved": True, "id": record.id}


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