import tree_sitter_cpp as tscpp
from tree_sitter import Language, Parser

CPP_LANGUAGE = Language(tscpp.language())
parser = Parser()
parser.language = CPP_LANGUAGE

def get_ast_from_string(code_string):
    """
    Takes a raw C++ code string, converts it to bytes, and returns the AST root node.
    """
    code_bytes = bytes(code_string, "utf8")
    tree = parser.parse(code_bytes)
    return tree.root_node

def extract_fingerprint(node, fingerprint):
    if node.type == 'for_statement':
        fingerprint['for_loops'] += 1
    elif node.type == 'while_statement':
        fingerprint['while_loops'] += 1
    elif node.type == 'if_statement':
        fingerprint['if_statements'] += 1
    elif node.type == 'function_definition':
        fingerprint['functions'] += 1
    elif node.type == 'switch_statement':
        fingerprint['switch_statements'] += 1
    elif node.type == 'array_declarator':
        fingerprint['arrays'] += 1
    elif node.type == 'call_expression':
        fingerprint['function_calls'] += 1

    for child in node.children:
        extract_fingerprint(child, fingerprint)

def compare_fingerprints(fp1, fp2):
    total_differences = 0
    total_features = 0
    
    for key in fp1.keys():
        val1 = fp1[key]
        val2 = fp2[key]
        total_differences += abs(val1 - val2)
        total_features += max(val1, val2)
        
    if total_features == 0:
        return 100.0 
        
    similarity_score = (1 - (total_differences / total_features)) * 100
    return round(similarity_score, 2)

# --- TESTING THE MEMORY-BASED ENGINE ---
if __name__ == "__main__":
    print("--- AST Code Comparator Engine (Memory Mode) ---")
    
    # 1. Define raw C++ strings directly in Python
    code1 = """
    #include <iostream>
    using namespace std;
    int main() {
        int n; cin >> n;
        int sum = 0;
        for (int i = 1; i <= n; i++) sum += i;
        cout << sum << "\\n";
        return 0;
    }
    """
    
    code2 = """
    #include <iostream>
    using namespace std;
    int main() {
        int limit; cin >> limit;
        int total = 0, counter = 1;
        while (counter <= limit) {
            total += counter;
            counter++;
        }
        cout << total << "\\n";
        return 0;
    }
    """
    
    # 2. Parse the strings in memory
    node1 = get_ast_from_string(code1)
    node2 = get_ast_from_string(code2)
    
    # 3. Setup blank fingerprints
    fp1 = {
        "for_loops": 0, "while_loops": 0, "if_statements": 0, "functions": 0,
        "switch_statements": 0, "arrays": 0, "function_calls": 0
    }
    fp2 = {
        "for_loops": 0, "while_loops": 0, "if_statements": 0, "functions": 0,
        "switch_statements": 0, "arrays": 0, "function_calls": 0
    }
    
    # 4. Extract logic
    extract_fingerprint(node1, fp1)
    extract_fingerprint(node2, fp2)
    
    # 5. Compare
    similarity = compare_fingerprints(fp1, fp2)
    
    print(f"Code 1 Fingerprint: {fp1}")
    print(f"Code 2 Fingerprint: {fp2}")
    print(f"-> Structural Similarity Score: {similarity}%")
