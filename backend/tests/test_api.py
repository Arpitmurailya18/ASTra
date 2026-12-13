import io
import os
import time
import zipfile
import tempfile

# Isolate test DB before importing main/database
_tmp_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
_tmp_db.close()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp_db.name}"

from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def _poll_until_done(job_id: str, timeout: float = 10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/jobs/{job_id}")
        assert res.status_code == 200
        data = res.json()
        if data["status"] in ("completed", "failed"):
            return data
        time.sleep(0.05)
    raise AssertionError(f"Job {job_id} did not finish within {timeout}s")


def test_health_and_status_endpoints():
    for path in ("/health", "/status"):
        res = client.get(path)
        assert res.status_code == 200
        assert res.json()["status"] == "ok"


def test_auth_register_login_and_validation():
    # Missing / short name rejected
    bad = client.post("/register", json={"name": "A", "email": "short@test.com", "password": "password123"})
    assert bad.status_code == 400

    # Valid registration
    reg = client.post("/register", json={
        "name": "CodeForces Judge",
        "email": "judge@test.com",
        "password": "password123",
    })
    assert reg.status_code == 200
    reg_data = reg.json()
    assert reg_data["name"] == "CodeForces Judge"
    assert "access_token" in reg_data

    # Duplicate email rejected
    dup = client.post("/register", json={
        "name": "Duplicate",
        "email": "judge@test.com",
        "password": "password123",
    })
    assert dup.status_code == 400

    # Valid login returns saved name
    login = client.post("/login", json={"email": "judge@test.com", "password": "password123"})
    assert login.status_code == 200
    assert login.json()["name"] == "CodeForces Judge"

    # Protected history rejects unauthenticated requests
    unauth = client.get("/history")
    assert unauth.status_code in (401, 403)


def test_single_pair_compare():
    code = "int main() { int a = 1, b = 2; return a + b; }"
    res = client.post("/compare", json={"source_code_1": code, "source_code_2": code})
    assert res.status_code == 200
    data = res.json()
    assert data["similarity_score"] == 100.0
    assert isinstance(data["shared_blocks_1"], list)


def test_zip_validation_and_corrupted_archive():
    # Reject non-.zip extension immediately
    res = client.post(
        "/compare-zip",
        files={"file": ("not_a_zip.txt", b"hello", "text/plain")},
        data={"threshold": "80"},
    )
    assert res.status_code == 400

    # Corrupted .zip fails gracefully inside background worker
    res = client.post(
        "/compare-zip",
        files={"file": ("broken.zip", b"not valid zip bytes", "application/zip")},
        data={"threshold": "80"},
    )
    assert res.status_code == 200
    job = _poll_until_done(res.json()["job_id"])
    assert job["status"] == "failed"
    assert "Corrupted" in job["error"]


def test_guest_zip_scan_and_claim_history():
    buf = io.BytesIO()
    sample_cpp = (
        "#include <iostream>\nusing namespace std;\n"
        "int main(){ int n; cin>>n; long long s=0; for(int i=0;i<n;i++) s+=i; cout<<s; return 0; }\n"
    )
    other_cpp = (
        "#include <iostream>\nusing namespace std;\n"
        "int gcd(int a,int b){ return b ? gcd(b, a%b) : a; }\n"
        "int main(){ int x,y; cin>>x>>y; cout<<gcd(x,y); return 0; }\n"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("student1.cpp", sample_cpp)
        zf.writestr("student2.cpp", sample_cpp.replace("s", "total"))
        zf.writestr("student3.cpp", other_cpp)
    buf.seek(0)

    # 1. Run scan as guest
    upload = client.post(
        "/compare-zip",
        files={"file": ("contest.zip", buf.getvalue(), "application/zip")},
        data={"threshold": "80"},
    )
    assert upload.status_code == 200
    job_id = upload.json()["job_id"]
    job = _poll_until_done(job_id)
    assert job["status"] == "completed"
    assert len(job["result"]["suspicious_pairs"]) == 1

    # 2. Register and claim guest scan into Saved History
    reg = client.post("/register", json={
        "name": "Contest Admin",
        "email": "admin@test.com",
        "password": "password123",
    })
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    claim = client.post(f"/history/claim/{job_id}", headers=headers)
    assert claim.status_code == 200
    assert claim.json()["saved"] is True

    hist = client.get("/history", headers=headers)
    assert hist.status_code == 200
    items = hist.json()
    assert len(items) == 1
    assert items[0]["scan_name"] == "contest.zip"
