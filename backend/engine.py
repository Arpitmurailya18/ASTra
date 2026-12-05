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


def analyze_code(code_string):
    root = get_ast_from_string(code_string)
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

    nc1, nc2 = fp1["node_counts"], fp2["node_counts"]
    all_types = set(nc1.keys()) | set(nc2.keys())
    node_diff = sum(abs(nc1.get(t, 0) - nc2.get(t, 0)) for t in all_types)
    node_total = sum(max(nc1.get(t, 0), nc2.get(t, 0)) for t in all_types)
    node_score = 0.0 if node_total == 0 else (1 - (node_diff / node_total)) * 100

    final_score = (0.55 * subtree_score) + (0.45 * node_score)
    return round(final_score, 2), shared_blocks_1, shared_blocks_2


# --- DSU (Union-Find) Transitive Clustering ---
def build_plagiarism_clusters(suspicious_pairs):
    """
    Groups transitive matches (A-B and B-C -> {A, B, C}) using Disjoint Set Union,
    and computes graph density to distinguish tight copy rings from loose chains.
    """
    parent = {}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for pair in suspicious_pairs:
        u, v = pair["student_1"], pair["student_2"]
        if u not in parent:
            parent[u] = u
        if v not in parent:
            parent[v] = v
        union(u, v)

    members_by_root = defaultdict(set)
    pairs_by_root = defaultdict(list)

    for pair in suspicious_pairs:
        root = find(pair["student_1"])
        members_by_root[root].add(pair["student_1"])
        members_by_root[root].add(pair["student_2"])
        pairs_by_root[root].append(pair)

    clusters = []
    for root, members in members_by_root.items():
        c_pairs = sorted(pairs_by_root[root], key=lambda x: x["similarity_score"], reverse=True)
        scores = [p["similarity_score"] for p in c_pairs]
        k = len(members)
        max_possible_edges = k * (k - 1) // 2
        density = round((len(c_pairs) / max_possible_edges) * 100, 1) if max_possible_edges > 0 else 100.0

        clusters.append({
            "members": sorted(members),
            "size": k,
            "max_similarity": max(scores),
            "avg_similarity": round(sum(scores) / len(scores), 2),
            "density": density,
            "is_loose_chain": k >= 4 and density < 35.0,
            "pairs": c_pairs
        })

    clusters.sort(key=lambda c: (c["size"], c["max_similarity"]), reverse=True)
    for idx, c in enumerate(clusters, start=1):
        c["cluster_id"] = idx

    return clusters


# --- Fast Inverted-Index Batch Engine with Progress Reporting ---
def run_fast_batch_engine(file_dict, threshold=80.0, max_doc_freq=0.65, progress_cb=None):
    """
    1. Parses all files into AST fingerprints (0% -> 35%)
    2. Filters boilerplate & builds Inverted Index (35% -> 65%)
    3. Exact mathematical pruning + full comparison on candidates only (65% -> 95%)
    4. Builds DSU Plagiarism Clusters (95% -> 100%)
    """
    def report(pct, msg):
        if progress_cb:
            progress_cb(pct, msg)

    filenames = list(file_dict.keys())
    n = len(filenames)
    total_possible_pairs = n * (n - 1) // 2

    # Stage 1: Parse ASTs (0% - 35%)
    fingerprints = {}
    for idx, name in enumerate(filenames):
        fingerprints[name] = analyze_code(file_dict[name])
        if idx % 20 == 0 or idx == n - 1:
            pct = int(((idx + 1) / n) * 35)
            report(pct, f"Parsing C++ ASTs ({idx + 1}/{n} files)...")

    # Stage 2: Boilerplate Filter & Inverted Index (35% - 65%)
    report(38, "Filtering common competitive programming boilerplate...")
    boilerplate_hashes = find_boilerplate_hashes(fingerprints, max_doc_freq=max_doc_freq)

    inverted_index = defaultdict(list)  # hash -> list of (file_idx, count)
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

    # Accumulate exact weighted intersection via inverted index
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
                if j > i:
                    shared_weight[j] += min(cnt_i, cnt_j) * w

        wi = file_total_weight[i]
        for j, inter_w in shared_weight.items():
            union_w = wi + file_total_weight[j] - inter_w
            if union_w <= 0:
                continue
            exact_subtree_score = (inter_w / union_w) * 100.0
            # Exact upper bound: only keep pairs that can mathematically reach `threshold`
            if exact_subtree_score >= min_subtree_needed:
                candidates.append((i, j))

        if i % 25 == 0 or i == n - 1:
            pct = 40 + int(((i + 1) / n) * 25)
            report(pct, f"Indexing & pruning pairs ({i + 1}/{n} files)...")

    # Stage 3: Full Hybrid Comparison ONLY on Surviving Candidates (65% - 95%)
    results = []
    num_candidates = len(candidates)
    report(66, f"Pruned {total_possible_pairs - num_candidates} pairs. Verifying {num_candidates} candidates...")

    for idx, (i, j) in enumerate(candidates):
        name1, name2 = filenames[i], filenames[j]
        score, match1, match2 = compare_universal_fingerprints(
            fingerprints[name1], fingerprints[name2], ignored_hashes=boilerplate_hashes
        )
        if score >= threshold:
            results.append({
                "student_1": name1,
                "student_2": name2,
                "similarity_score": score,
                "shared_blocks_1": match1,
                "shared_blocks_2": match2,
            })

        if num_candidates > 0 and (idx % 50 == 0 or idx == num_candidates - 1):
            pct = 66 + int(((idx + 1) / num_candidates) * 29)
            report(pct, f"Verifying candidates ({idx + 1}/{num_candidates})...")

    results.sort(key=lambda x: x["similarity_score"], reverse=True)

    # Stage 4: Build Transitive Plagiarism Clusters via DSU (95% - 100%)
    report(96, "Grouping transitive plagiarism rings (DSU)...")
    clusters = build_plagiarism_clusters(results)

    flagged_names = {r["student_1"] for r in results} | {r["student_2"] for r in results}
    flagged_files_content = {name: file_dict[name] for name in flagged_names}

    report(100, "Scan complete.")

    return {
        "suspicious_pairs": results,
        "clusters": clusters,
        "total_comparisons_made": total_possible_pairs,
        "candidates_verified": num_candidates,
        "boilerplate_subtrees_ignored": len(boilerplate_hashes),
        "files_content": flagged_files_content,
    }
