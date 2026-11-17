import tree_sitter_cpp as tscpp
from tree_sitter import Language, Parser

CPP_LANGUAGE = Language(tscpp.language())
parser = Parser()
parser.language = CPP_LANGUAGE

def get_ast_from_string(code_string):
    code_bytes = bytes(code_string, "utf8")
    tree = parser.parse(code_bytes)
    return tree.root_node

# --- 1. THE SPATIAL TRACKER ---
def extract_positional_fingerprint(node, fingerprint):
    feature_map = {
        'for_statement': 'for_loops',
        'while_statement': 'while_loops',
        'if_statement': 'if_statements',
        'function_definition': 'functions',
        'switch_statement': 'switch_statements',
        'array_declarator': 'arrays',
        'call_expression': 'function_calls'
    }

    # If we find a feature, save its exact start and end line numbers
    if node.type in feature_map:
        key = feature_map[node.type]
        fingerprint[key].append({
            "start": node.start_point[0] + 1, # +1 for Monaco UI compatibility
            "end": node.end_point[0] + 1
        })

    # Keep digging through the tree
    for child in node.children:
        extract_positional_fingerprint(child, fingerprint)

# --- 2. THE MATCHING ENGINE ---
def compare_positional_fingerprints(fp1, fp2):
    WEIGHTS = {
        "for_loops": 1.0, "if_statements": 1.0, "while_loops": 1.5,
        "functions": 2.0, "function_calls": 2.0, "arrays": 3.0, "switch_statements": 4.0
    }
    
    total_differences = 0
    total_features = 0
    
    # We will store the line numbers of any suspicious structures they share
    shared_blocks_1 = []
    shared_blocks_2 = []
    
    for key in fp1.keys():
        weight = WEIGHTS.get(key, 1.0)
        
        # The total count is now just the length of our coordinate arrays
        val1 = len(fp1[key])
        val2 = len(fp2[key])
        
        total_differences += abs(val1 - val2) * weight
        total_features += max(val1, val2) * weight
        
        # If they BOTH used this structural feature, grab the line numbers so we can highlight them!
        if val1 > 0 and val2 > 0:
            shared_blocks_1.extend(fp1[key])
            shared_blocks_2.extend(fp2[key])
            
    if total_features == 0:
        return 100.0, [], []
        
    similarity_score = (1 - (total_differences / total_features)) * 100
    return round(similarity_score, 2), shared_blocks_1, shared_blocks_2

# --- 3. TESTING THE SPATIAL TRACKER ---
if __name__ == "__main__":
    print("--- AST Spatial Tracking Engine ---")
    
    code1 = """
    #include <iostream>
    int main() {
        int arr1[10];
        for(int i=0; i<10; i++) {}
        return 0;
    }
    """
    
    code2 = """
    #include <iostream>
    int main() {
        int my_sneaky_array[10];
        for(int x=0; x<10; x++) {}
        return 0;
    }
    """
    
    node1 = get_ast_from_string(code1)
    node2 = get_ast_from_string(code2)
    
    # Notice the dictionaries now hold empty arrays [] instead of 0
    fp1 = { "for_loops": [], "while_loops": [], "if_statements": [], "functions": [], "switch_statements": [], "arrays": [], "function_calls": [] }
    fp2 = { "for_loops": [], "while_loops": [], "if_statements": [], "functions": [], "switch_statements": [], "arrays": [], "function_calls": [] }
    
    extract_positional_fingerprint(node1, fp1)
    extract_positional_fingerprint(node2, fp2)
    
    score, match1, match2 = compare_positional_fingerprints(fp1, fp2)
    
    print(f"Similarity Score: {score}%")
    print(f"Student 1 Copied Lines: {match1}")
    print(f"Student 2 Copied Lines: {match2}")
