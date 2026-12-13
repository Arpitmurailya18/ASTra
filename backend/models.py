from datetime import datetime, timezone
from sqlalchemy import Column, Integer, String, Float, Text, DateTime, ForeignKey
from sqlalchemy.orm import relationship
from database import Base

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=True)
    email = Column(String, unique=True, index=True, nullable=False)
    hashed_password = Column(String, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    scans = relationship("ScanHistory", back_populates="owner", cascade="all, delete-orphan")


class ScanHistory(Base):
    __tablename__ = "scan_history"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    scan_name = Column(String, nullable=False)          # e.g., "ICPC_Round1.zip" or "Batch Scan (12 files)"
    threshold = Column(Float, default=80.0)
    total_comparisons = Column(Integer, default=0)
    flagged_count = Column(Integer, default=0)
    boilerplate_ignored = Column(Integer, default=0)
    results_json = Column(Text, nullable=False)         # Stores suspicious_pairs & flagged file contents
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    owner = relationship("User", back_populates="scans")
