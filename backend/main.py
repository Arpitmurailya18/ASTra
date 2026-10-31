from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List
from itertools import combinations

# Import the logic we just built!
from engine import get_ast_from_string, extract_fingerprint, compare_fingerprints

app = FastAPI()

# Configure CORS to allow React (Vite uses 5173, Docker uses 3000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 1. Define the exact JSON structure we expect from the frontend
class CodeSubmission(BaseModel):
    source_code_1: str
    source_code_2: str

# Represents a single student's file
class FileData(BaseModel):
    filename: str
    source_code: str

# Represents the massive batch upload payload
class BatchSubmission(BaseModel):
    files: List[FileData]

# 2. Create the API Endpoint
@app.post("/compare")
def compare_code(submission: CodeSubmission):
    # Parse both strings entirely in memory
    node1 = get_ast_from_string(submission.source_code_1)
    node2 = get_ast_from_string(submission.source_code_2)
    
    # Setup blank fingerprints with all our high-resolution features
    fp1 = {
        "for_loops": 0, "while_loops": 0, "if_statements": 0, "functions": 0,
        "switch_statements": 0, "arrays": 0, "function_calls": 0
    }
    fp2 = {
        "for_loops": 0, "while_loops": 0, "if_statements": 0, "functions": 0,
        "switch_statements": 0, "arrays": 0, "function_calls": 0
    }
    
    # Extract the logic
    extract_fingerprint(node1, fp1)
    extract_fingerprint(node2, fp2)
    
    # Calculate the similarity score
    similarity = compare_fingerprints(fp1, fp2)
    
    # Return the data as JSON
    return {
        "similarity_score": similarity,
        "fingerprint_1": fp1,
        "fingerprint_2": fp2
    }


@app.post("/compare-batch")
def compare_batch(submission: BatchSubmission):
    fingerprints = {}
    results = []
    
    # 1. Generate fingerprints for ALL files first (O(N) complexity)
    for file_obj in submission.files:
        node = get_ast_from_string(file_obj.source_code)
        
        # Initialize a blank fingerprint
        fp = {
            "for_loops": 0, "while_loops": 0, "if_statements": 0, "functions": 0,
            "switch_statements": 0, "arrays": 0, "function_calls": 0
        }
        
        extract_fingerprint(node, fp)
        fingerprints[file_obj.filename] = fp

    # 2. Compare every file against every other file O(N^2) complexity
    # combinations() pairs up every unique combination without repeating
    for (name1, fp1), (name2, fp2) in combinations(fingerprints.items(), 2):
        score = compare_fingerprints(fp1, fp2)
        
        # Only flag them if they are highly suspicious (e.g., > 80% similar)
        if score >= 80.0:
            results.append({
                "student_1": name1,
                "student_2": name2,
                "similarity_score": score
            })
            
    # 3. Sort the results so the most egregious cheaters are at the top
    results.sort(key=lambda x: x["similarity_score"], reverse=True)
    
    return {"suspicious_pairs": results, "total_comparisons_made": len(submission.files) * (len(submission.files) - 1) // 2}
