import gc
import os
import time
import hashlib
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
import tree_sitter_cpp as tscpp
import tree_sitter_python as tspython
from tree_sitter import Language, Parser

LANGUAGES = {
    "cpp": Language(tscpp.language()),
    "python": Language(tspython.language()),
}
AST_PARSE_WORKERS = max(1, int(os.getenv("AST_PARSE_WORKERS", "1")))
_thread_local = threading.local()

SUPPORTED_EXTENSIONS = (".cpp", ".cc", ".cxx", ".py")

def detect_language(filename: str) -> str:
    return "python" if filename.lower().endswith(".py") else "cpp"

def get_thread_parser(lang: str = "cpp"):
    lang = lang if lang in LANGUAGES else "cpp"
    if not hasattr(_thread_local, "parsers"):
        _thread_local.parsers = {}
    if lang not in _thread_local.parsers:
        p = Parser()
        p.language = LANGUAGES[lang]
        _thread_local.parsers[lang] = p
    return _thread_local.parsers[lang]

IGNORED_NODES = {
    "comment", 
    "type_qualifier", 
    "storage_class_specifier", 
    "preproc_include",
    "using_declaration",
    "import_statement",
    "import_from_statement",
    }

LOOP_TYPES = {"for_statement", "while_statement", "do_statement", "for_range_loop"}
LITERAL_NUM_TYPES = {"number_literal", "integer", "float"}
LITERAL_STR_TYPES = {"string_literal", "string"}
TYPE_TYPES = {"primitive_type", "sized_type_specifier", "type_identifier"}

MIN_SUBTREE_SIZE = 3
MAX_SUBTREE_SIZE = 25
MIN_HIGHLIGHT_SIZE = 5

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

def canonical_node_type(node_type: str) -> str:
    if node_type in LOOP_TYPES:
        return "LOOP"
    if node_type == "identifier":
        return "VAR"
    if node_type in LITERAL_NUM_TYPES:
        return "NUM"
    if node_type in LITERAL_STR_TYPES:
        return "STR"
    if node_type in TYPE_TYPES:
        return "TYPE"
    return node_type

def get_ast_from_string(code_string: str, lang: str = "cpp"):
    code_bytes = bytes(code_string, "utf8")
    tree = get_thread_parser(lang).parse(code_bytes)
    return tree.root_node


def hash_subtrees(node, subtrees, node_counts):
    if not node.is_named or node.type in IGNORED_NODES:
        return None, 0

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


def analyze_code(code_string, lang="cpp"):
    root = get_ast_from_string(code_string, lang)
    subtrees = defaultdict(list)
    node_counts = defaultdict(int)
    hash_subtrees(root, subtrees, node_counts)
    return {
        "subtrees": dict(subtrees),
        "node_counts": dict(node_counts)
    }


def find_boilerplate_hashes(all_fingerprints, max_doc_freq=0.65):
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


def compare_universal_fingerprints(fp1, fp2, ignored_hashes=None, include_highlights=True):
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

        if include_highlights and val1 > 0 and val2 > 0 and sample["size"] >= MIN_HIGHLIGHT_SIZE:
            for item in list1:
                shared_blocks_1.append({"start": item["start"], "end": item["end"]})
            for item in list2:
                shared_blocks_2.append({"start": item["start"], "end": item["end"]})

    subtree_score = 0.0 if sub_total == 0 else (1 - (sub_diff / sub_total)) * 100

    nc1, nc2 = fp1["node_counts"], fp2["node_counts"]
    all_types = set(nc1.keys()) | set(nc2.keys())
    node_diff = sum(abs(nc1.get(t, 0) - nc2.get(t, 0)) for t in all_types)
    node_total = sum(max(nc1.get(t, 0), nc2.get(t, 0)) for t in all_types)
    node_score = 0.0 if node_total == 0 else (1 - (node_diff / node_total)) * 100

    final_score = (0.55 * subtree_score) + (0.45 * node_score)
    return round(final_score, 2), shared_blocks_1, shared_blocks_2


# --- DSU (Union-Find) ---
def build_plagiarism_clusters(suspicious_pairs, min_merged_density=0.50, min_cross_density=0.40):
    """
    Kruskal-ordered, density-constrained DSU.
    Merges strongest matches first and blocks weak bridge edges that would
    chain unrelated groups into a single low-density mega-ring.
    Returns: (clusters, bridge_pairs)
    """
    if not suspicious_pairs:
        return [], []

    adj = defaultdict(dict)
    for pair in suspicious_pairs:
        u, v = pair["student_1"], pair["student_2"]
        adj[u][v] = pair
        adj[v][u] = pair

    parent = {u: u for u in adj}
    members = {u: {u} for u in adj}
    comp_edges = {u: [] for u in adj}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    sorted_pairs = sorted(suspicious_pairs, key=lambda x: x["similarity_score"], reverse=True)

    for pair in sorted_pairs:
        u, v = pair["student_1"], pair["student_2"]
        ra, rb = find(u), find(v)
        if ra == rb:
            continue

        # Count all flagged edges bridging component ra and component rb
        small, large = (ra, rb) if len(members[ra]) <= len(members[rb]) else (rb, ra)
        cross_pairs = [
            edge_pair
            for node in members[small]
            for nbr, edge_pair in adj[node].items()
            if nbr in members[large]
        ]

        size_a, size_b = len(members[ra]), len(members[rb])
        merged_size = size_a + size_b
        merged_edge_count = len(comp_edges[ra]) + len(comp_edges[rb]) + len(cross_pairs)
        max_merged_edges = merged_size * (merged_size - 1) // 2

        cross_density = len(cross_pairs) / (size_a * size_b)
        merged_density = merged_edge_count / max_merged_edges

        if cross_density >= min_cross_density and merged_density >= min_merged_density:
            parent[small] = large
            members[large].update(members[small])
            comp_edges[large].extend(comp_edges[small])
            comp_edges[large].extend(cross_pairs)
            del members[small]
            del comp_edges[small]

    # Any flagged pair whose endpoints stayed in different components is a cut bridge
    bridge_pairs = [
        p for p in sorted_pairs
        if find(p["student_1"]) != find(p["student_2"])
    ]

    clusters = []
    for root, comp_members in members.items():
        c_pairs = comp_edges[root]
        if not c_pairs:
            continue
        c_pairs.sort(key=lambda x: x["similarity_score"], reverse=True)
        scores = [p["similarity_score"] for p in c_pairs]
        k = len(comp_members)
        max_possible_edges = k * (k - 1) // 2
        density = round((len(c_pairs) / max_possible_edges) * 100, 1) if max_possible_edges > 0 else 100.0

        clusters.append({
            "members": sorted(comp_members),
            "size": k,
            "max_similarity": max(scores),
            "avg_similarity": round(sum(scores) / len(scores), 2),
            "density": density,
            "is_loose_chain": k >= 4 and density < 55.0,
            "pairs": c_pairs
        })

    clusters.sort(key=lambda c: (c["size"], c["max_similarity"]), reverse=True)
    for idx, c in enumerate(clusters, start=1):
        c["cluster_id"] = idx

    return clusters, bridge_pairs


# --- Fast Inverted-Index Batch Engine with Progress Reporting ---
def run_fast_batch_engine(file_dict, threshold=80.0, max_doc_freq=0.65, progress_cb=None):
    def report(pct, msg):
        if progress_cb:
            progress_cb(pct, msg)
        # Yield Python GIL briefly so Uvicorn answers /health and /jobs/{id} on 0.1 vCPU
        time.sleep(0.005)

    filenames = list(file_dict.keys())
    file_langs = [detect_language(name) for name in filenames]
    n = len(filenames)
    total_possible_pairs = n * (n - 1) // 2

    # Stage 1: Parse ASTs (5% - 35%)
    fingerprints = {}
    if AST_PARSE_WORKERS == 1 or n < 50:
        for idx, name in enumerate(filenames):
            # Sequential path
            fingerprints[name] = analyze_code(file_dict[name], lang=detect_language(name))
            if idx % 20 == 0 or idx == n - 1:
                pct = 5 + int(((idx + 1) / n) * 30)
                report(pct, f"Parsing C++ ASTs ({idx + 1}/{n} files)...")
    else:
        with ThreadPoolExecutor(max_workers=AST_PARSE_WORKERS) as pool:
            # ThreadPoolExecutor path
            futures = {
                pool.submit(analyze_code, file_dict[name], detect_language(name)): name
                for name in filenames
            }
            done = 0
            for fut in as_completed(futures):
                name = futures[fut]
                fingerprints[name] = fut.result()
                done += 1
                if done % 20 == 0 or done == n:
                    pct = 5 + int((done / n) * 30)
                    report(pct, f"Parsing C++ ASTs ({done}/{n} files, {AST_PARSE_WORKERS} threads)...")

    # Stage 2: Boilerplate Filter & Inverted Index (35% - 65%)
    report(38, "Filtering common competitive programming boilerplate...")
    boilerplate_hashes = find_boilerplate_hashes(fingerprints, max_doc_freq=max_doc_freq)
    boilerplate_count = len(boilerplate_hashes)

    inverted_index = defaultdict(list)
    hash_weight = {}
    file_total_weight = [0.0] * n

    for i, name in enumerate(filenames):
        sub = fingerprints[name]["subtrees"]
        for h, occs in sub.items():
            if h in boilerplate_hashes:
                continue
            w = min(occs[0]["size"], 6)
            cnt = len(occs)
            hash_weight[h] = w
            file_total_weight[i] += cnt * w
            inverted_index[h].append((i, cnt))

    candidates = []
    min_subtree_needed = max(0.0, (threshold - 45.0) / 0.55)

    for i in range(n):
        if file_total_weight[i] == 0:
            continue

        shared_weight = defaultdict(float)
        sub_i = fingerprints[filenames[i]]["subtrees"]

        for h, occs_i in sub_i.items():
            if h in boilerplate_hashes:
                continue
            w = hash_weight[h]
            cnt_i = len(occs_i)
            for j, cnt_j in inverted_index[h]:
                if j > i and file_langs[j] == file_langs[i]:
                    shared_weight[j] += min(cnt_i, cnt_j) * w

        wi = file_total_weight[i]
        for j, inter_w in shared_weight.items():
            union_w = wi + file_total_weight[j] - inter_w
            if union_w <= 0:
                continue
            exact_subtree_score = (inter_w / union_w) * 100.0
            if exact_subtree_score >= min_subtree_needed:
                candidates.append((i, j))

        if i % 25 == 0 or i == n - 1:
            pct = 40 + int(((i + 1) / n) * 25)
            report(pct, f"Indexing & pruning pairs ({i + 1}/{n} files)...")

    # Free inverted index before verification to lower peak RAM
    del inverted_index, hash_weight, file_total_weight

    # Stage 3: Full Hybrid Comparison on Candidates (highlights computed on-demand later)
    results = []
    num_candidates = len(candidates)
    report(66, f"Pruned {total_possible_pairs - num_candidates} pairs. Verifying {num_candidates} candidates...")

    for idx, (i, j) in enumerate(candidates):
        name1, name2 = filenames[i], filenames[j]
        score, _, _ = compare_universal_fingerprints(
            fingerprints[name1],
            fingerprints[name2],
            ignored_hashes=boilerplate_hashes,
            include_highlights=False,
        )
        if score >= threshold:
            results.append({
                "student_1": name1,
                "student_2": name2,
                "similarity_score": score,
            })

        if num_candidates > 0 and (idx % 50 == 0 or idx == num_candidates - 1):
            pct = 66 + int(((idx + 1) / num_candidates) * 29)
            report(pct, f"Verifying candidates ({idx + 1}/{num_candidates})...")

    # Release AST fingerprints from RAM before clustering and JSON serialization
    del fingerprints, candidates, boilerplate_hashes
    gc.collect()

    results.sort(key=lambda x: x["similarity_score"], reverse=True)

    # Stage 4: Build Density-Constrained Plagiarism Clusters (95% - 100%)
    report(96, "Grouping plagiarism rings (Density-Constrained DSU)...")
    clusters, bridge_pairs = build_plagiarism_clusters(results)

    flagged_names = {r["student_1"] for r in results} | {r["student_2"] for r in results}
    flagged_files_content = {name: file_dict[name] for name in flagged_names}

    report(100, "Scan complete.")

    return {
        "suspicious_pairs": results,
        "clusters": clusters,
        "bridge_pairs_cut": len(bridge_pairs),
        "total_comparisons_made": total_possible_pairs,
        "candidates_verified": num_candidates,
        "boilerplate_subtrees_ignored": boilerplate_count,
        "files_content": flagged_files_content,
    }
