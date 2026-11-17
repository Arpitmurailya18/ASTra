from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List
from itertools import combinations

# IMPORTING THE NEW SPATIAL FUNCTIONS
from engine import get_ast_from_string, extract_positional_fingerprint, compare_positional_fingerprints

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

class CodeSubmission(BaseModel):
    source_code_1: str
    source_code_2: str

# 1. Update the Single Compare Endpoint
@app.post("/compare")
def compare_code(submission: CodeSubmission):
    node1 = get_ast_from_string(submission.source_code_1)
    node2 = get_ast_from_string(submission.source_code_2)
    
    # Initialize with arrays instead of 0
    fp1 = { "for_loops": [], "while_loops": [], "if_statements": [], "functions": [], "switch_statements": [], "arrays": [], "function_calls": [] }
    fp2 = { "for_loops": [], "while_loops": [], "if_statements": [], "functions": [], "switch_statements": [], "arrays": [], "function_calls": [] }
    
    extract_positional_fingerprint(node1, fp1)
    extract_positional_fingerprint(node2, fp2)
    
    score, match1, match2 = compare_positional_fingerprints(fp1, fp2)
    
    return {
        "similarity_score": score,
        "shared_blocks_1": match1,
        "shared_blocks_2": match2
    }

# 2. Update the Batch Compare Endpoint
@app.post("/compare-batch")
def compare_batch(submission: BatchSubmission):
    fingerprints = {}
    results = []
    
    for file_obj in submission.files:
        node = get_ast_from_string(file_obj.source_code)
        
        fp = { "for_loops": [], "while_loops": [], "if_statements": [], "functions": [], "switch_statements": [], "arrays": [], "function_calls": [] }
        extract_positional_fingerprint(node, fp)
        fingerprints[file_obj.filename] = fp

    for (name1, fp1), (name2, fp2) in combinations(fingerprints.items(), 2):
        score, match1, match2 = compare_positional_fingerprints(fp1, fp2)
        
        if score >= 80.0:
            results.append({
                "student_1": name1,
                "student_2": name2,
                "similarity_score": score,
                # SEND THE EXACT LINE NUMBERS TO REACT
                "shared_blocks_1": match1, 
                "shared_blocks_2": match2
            })
            
    results.sort(key=lambda x: x["similarity_score"], reverse=True)
    
    return {
        "suspicious_pairs": results, 
        "total_comparisons_made": len(submission.files) * (len(submission.files) - 1) // 2
    }
