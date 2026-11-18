import hashlib
from collections import defaultdict
import tree_sitter_cpp as tscpp
from tree_sitter import Language, Parser

CPP_LANGUAGE = Language(tscpp.language())
parser = Parser()
parser.language = CPP_LANGUAGE

IGNORED_NODES = {"comment", "type_qualifier", "storage_class_specifier"}
MIN_SUBTREE_SIZE = 3
MAX_SUBTREE_SIZE = 25
MIN_HIGHLIGHT_SIZE = 5

# Normalize equivalent C++ constructs so trivial rewrites produce the same hash
NODE_NORMALIZATION = {
    "primitive_type": "TYPE",
    "type_identifier": "TYPE",
    "sized_type_specifier": "TYPE",
    "auto": "TYPE",
    "for_statement": "LOOP",
    "for_range_loop": "LOOP",
    "while_statement": "LOOP",
    "do_statement": "LOOP",
}

def get_ast_from_string(code_string):
    code_bytes = bytes(code_string, "utf8")
    tree = parser.parse(code_bytes)
    return tree.root_node

def hash_subtrees(node, subtrees, node_counts):
    """
    Post-order traversal with AST normalization.
    Populates both `subtrees` (for structural matching) and `node_counts` (for hybrid scoring).
    """
    if not node.is_named or node.type in IGNORED_NODES:
        return None, 0

    # Unwrap single-statement { ... } blocks so brace style never breaks hashes
    if node.type == "compound_statement":
        named_children = [c for c in node.children if c.is_named and c.type not in IGNORED_NODES]
        if len(named_children) == 1:
            return hash_subtrees(named_children[0], subtrees, node_counts)

    norm_type = NODE_NORMALIZATION.get(node.type, node.type)
    if norm_type != "translation_unit":
        node_counts[norm_type] += 1

    child_hashes = []
    subtree_size = 1

    for child in node.children:
        c_hash, c_size = hash_subtrees(child, subtrees, node_counts)
        if c_hash is not None:
            child_hashes.append(c_hash)
            subtree_size += c_size

    signature = f"{norm_type}({','.join(child_hashes)})"
    node_hash = hashlib.blake2b(signature.encode("utf-8"), digest_size=8).hexdigest()

    if MIN_SUBTREE_SIZE <= subtree_size <= MAX_SUBTREE_SIZE and norm_type != "translation_unit":
        subtrees[node_hash].append({
            "type": norm_type,
            "size": subtree_size,
            "start": node.start_point[0] + 1,
            "end": node.end_point[0] + 1
        })

    return node_hash, subtree_size

def analyze_code(code_string):
    root = get_ast_from_string(code_string)
    subtrees = defaultdict(list)
    node_counts = defaultdict(int)
    hash_subtrees(root, subtrees, node_counts)
    return {
        "subtrees": dict(subtrees),
        "node_counts": dict(node_counts)
    }

def find_boilerplate_hashes(all_fingerprints, max_doc_freq=0.5):
    total_files = len(all_fingerprints)
    if total_files < 4:
        return set()

    doc_freq = defaultdict(int)
    for fp in all_fingerprints.values():
        for h in fp["subtrees"].keys():
            doc_freq[h] += 1

    return {
        h for h, count in doc_freq.items()
        if (count / total_files) > max_doc_freq
    }

def compare_universal_fingerprints(fp1, fp2, ignored_hashes=None):
    if ignored_hashes is None:
        ignored_hashes = set()

    sub1, sub2 = fp1["subtrees"], fp2["subtrees"]
    all_hashes = (set(sub1.keys()) | set(sub2.keys())) - ignored_hashes

    sub_diff = 0.0
    sub_total = 0.0
    shared_blocks_1 = []
    shared_blocks_2 = []

    for h in all_hashes:
        list1 = sub1.get(h, [])
        list2 = sub2.get(h, [])
        val1, val2 = len(list1), len(list2)

        sample = list1[0] if list1 else list2[0]
        weight = min(sample["size"], 6)

        sub_diff += abs(val1 - val2) * weight
        sub_total += max(val1, val2) * weight

        if val1 > 0 and val2 > 0 and sample["size"] >= MIN_HIGHLIGHT_SIZE:
            for item in list1:
                shared_blocks_1.append({"start": item["start"], "end": item["end"]})
            for item in list2:
                shared_blocks_2.append({"start": item["start"], "end": item["end"]})

    subtree_score = 0.0 if sub_total == 0 else (1 - (sub_diff / sub_total)) * 100

    # Universal normalized node profile score (resilient to local refactors)
    nc1, nc2 = fp1["node_counts"], fp2["node_counts"]
    all_types = set(nc1.keys()) | set(nc2.keys())
    node_diff = sum(abs(nc1.get(t, 0) - nc2.get(t, 0)) for t in all_types)
    node_total = sum(max(nc1.get(t, 0), nc2.get(t, 0)) for t in all_types)
    node_score = 0.0 if node_total == 0 else (1 - (node_diff / node_total)) * 100

    # Hybrid score: 55% exact normalized subtrees + 45% structural node distribution
    final_score = (0.55 * subtree_score) + (0.45 * node_score)
    return round(final_score, 2), shared_blocks_1, shared_blocks_2
