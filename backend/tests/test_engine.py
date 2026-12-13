from engine import (
    analyze_code,
    compare_universal_fingerprints,
    find_boilerplate_hashes,
    build_plagiarism_clusters,
    run_fast_batch_engine,
)

CP_HEADER = """
#include <bits/stdc++.h>
using namespace std;
#define fast_io ios_base::sync_with_stdio(false); cin.tie(NULL);
"""

DP_ORIGINAL = CP_HEADER + """
int main() {
    fast_io;
    int n, cap;
    cin >> n >> cap;
    vector<int> wt(n), val(n);
    for (int i = 0; i < n; i++) cin >> wt[i] >> val[i];
    vector<int> dp(cap + 1, 0);
    for (int i = 0; i < n; i++) {
        for (int w = cap; w >= wt[i]; w--) {
            if (dp[w - wt[i]] + val[i] > dp[w]) {
                dp[w] = dp[w - wt[i]] + val[i];
            }
        }
    }
    cout << dp[cap] << "\\n";
    return 0;
}
"""

DP_OBFUSCATED = CP_HEADER + """
// Renamed vars, long long instead of int, while instead of for
int main() {
    fast_io;
    long long items, limit;
    cin >> items >> limit;
    vector<long long> cost(items), profit(items);
    long long idx = 0;
    while (idx < items) {
        cin >> cost[idx] >> profit[idx];
        idx++;
    }
    vector<long long> best(limit + 1, 0);
    long long k = 0;
    while (k < items) {
        long long rem = limit;
        while (rem >= cost[k]) {
            if (best[rem - cost[k]] + profit[k] > best[rem]) {
                best[rem] = best[rem - cost[k]] + profit[k];
            }
            rem--;
        }
        k++;
    }
    cout << best[limit] << "\\n";
    return 0;
}
"""

BFS_SOLUTION = CP_HEADER + """
int main() {
    fast_io;
    int n, m;
    cin >> n >> m;
    vector<vector<int>> adj(n + 1);
    for (int i = 0; i < m; i++) {
        int u, v;
        cin >> u >> v;
        adj[u].push_back(v);
        adj[v].push_back(u);
    }
    vector<int> dist(n + 1, -1);
    queue<int> q;
    dist[1] = 0;
    q.push(1);
    while (!q.empty()) {
        int u = q.front();
        q.pop();
        for (int v : adj[u]) {
            if (dist[v] == -1) {
                dist[v] = dist[u] + 1;
                q.push(v);
            }
        }
    }
    cout << dist[n] << "\\n";
    return 0;
}
"""

MODPOW_SOLUTION = CP_HEADER + """
long long power_mod(long long base, long long exp, long long mod) {
    long long res = 1;
    base %= mod;
    while (exp > 0) {
        if (exp & 1) res = (res * base) % mod;
        base = (base * base) % mod;
        exp >>= 1;
    }
    return res;
}
int main() {
    fast_io;
    int t;
    cin >> t;
    while (t--) {
        long long a, b;
        cin >> a >> b;
        cout << power_mod(a, b, 1000000007LL) << "\\n";
    }
    return 0;
}
"""


def test_ast_normalization_catches_obfuscation():
    fp1 = analyze_code(DP_ORIGINAL)
    fp2 = analyze_code(DP_OBFUSCATED)
    score, blocks1, blocks2 = compare_universal_fingerprints(fp1, fp2, include_highlights=True)

    assert score >= 80.0
    assert len(blocks1) > 0
    assert len(blocks2) > 0


def test_distinct_algorithms_score_low():
    fp1 = analyze_code(DP_ORIGINAL)
    fp2 = analyze_code(MODPOW_SOLUTION)
    score, _, _ = compare_universal_fingerprints(fp1, fp2)

    assert score < 60.0


def test_boilerplate_filter_strips_shared_template():
    files = {
        "a.cpp": DP_ORIGINAL,
        "b.cpp": BFS_SOLUTION,
        "c.cpp": MODPOW_SOLUTION,
        "d.cpp": DP_OBFUSCATED,
    }
    fps = {name: analyze_code(code) for name, code in files.items()}
    boilerplate = find_boilerplate_hashes(fps, max_doc_freq=0.65)

    assert len(boilerplate) > 0


def test_inverted_index_pruning_matches_brute_force_exact():
    """Proves sub-quadratic pruning has zero false negatives vs O(N^2) brute force."""
    files = {
        "alice.cpp": DP_ORIGINAL,
        "bob.cpp": DP_OBFUSCATED,
        "charlie.cpp": DP_ORIGINAL.replace("dp", "memo"),
        "dave.cpp": BFS_SOLUTION,
        "eve.cpp": BFS_SOLUTION.replace("dist", "d").replace("adj", "g"),
        "frank.cpp": MODPOW_SOLUTION,
    }
    threshold = 75.0
    fast_result = run_fast_batch_engine(files, threshold=threshold, max_doc_freq=0.65)

    # Compute ground-truth O(N^2) brute-force pairs
    names = list(files.keys())
    fps = {name: analyze_code(files[name]) for name in names}
    boilerplate = find_boilerplate_hashes(fps, max_doc_freq=0.65)

    brute_pairs = set()
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            score, _, _ = compare_universal_fingerprints(
                fps[names[i]], fps[names[j]], ignored_hashes=boilerplate, include_highlights=False
            )
            if score >= threshold:
                brute_pairs.add((tuple(sorted([names[i], names[j]])), score))

    fast_pairs = {
        (tuple(sorted([p["student_1"], p["student_2"]])), p["similarity_score"])
        for p in fast_result["suspicious_pairs"]
    }

    assert fast_pairs == brute_pairs
    assert len(fast_result["clusters"]) == 2


def test_density_constrained_dsu_cuts_weak_bridge():
    """Two tight 3-cliques linked by 1 weak bridge edge must NOT merge into a 6-node mega-ring."""
    pairs = [
        # Clique 1: A, B, C
        {"student_1": "A", "student_2": "B", "similarity_score": 98.0},
        {"student_1": "B", "student_2": "C", "similarity_score": 97.0},
        {"student_1": "A", "student_2": "C", "similarity_score": 96.0},
        # Clique 2: D, E, F
        {"student_1": "D", "student_2": "E", "similarity_score": 95.0},
        {"student_1": "E", "student_2": "F", "similarity_score": 94.0},
        {"student_1": "D", "student_2": "F", "similarity_score": 93.0},
        # Single weak bridge between Clique 1 and Clique 2
        {"student_1": "C", "student_2": "D", "similarity_score": 80.5},
    ]

    clusters, bridge_pairs = build_plagiarism_clusters(pairs)

    assert len(clusters) == 2
    assert sorted(c["size"] for c in clusters) == [3, 3]
    assert all(c["density"] == 100.0 for c in clusters)
    assert len(bridge_pairs) == 1
    assert {bridge_pairs[0]["student_1"], bridge_pairs[0]["student_2"]} == {"C", "D"}


PY_DP_ORIGINAL = """
import sys

def solve():
    n, cap = map(int, sys.stdin.readline().split())
    wt, val = [], []
    for _ in range(n):
        w, v = map(int, sys.stdin.readline().split())
        wt.append(w)
        val.append(v)
    dp = [0] * (cap + 1)
    for i in range(n):
        for w in range(cap, wt[i] - 1, -1):
            if dp[w - wt[i]] + val[i] > dp[w]:
                dp[w] = dp[w - wt[i]] + val[i]
    print(dp[cap])
"""

PY_DP_OBFUSCATED = """
import sys

# Completely renamed identifiers and swapped outer loop to while
def knapsack():
    items, limit = map(int, sys.stdin.readline().split())
    cost, profit = [], []
    k = 0
    while k < items:
        c, p = map(int, sys.stdin.readline().split())
        cost.append(c)
        profit.append(p)
        k += 1
    best = [0] * (limit + 1)
    idx = 0
    while idx < items:
        for rem in range(limit, cost[idx] - 1, -1):
            if best[rem - cost[idx]] + profit[idx] > best[rem]:
                best[rem] = best[rem - cost[idx]] + profit[idx]
        idx += 1
    print(best[limit])
"""


def test_python_ast_normalization_catches_obfuscation():
    fp1 = analyze_code(PY_DP_ORIGINAL, lang="python")
    fp2 = analyze_code(PY_DP_OBFUSCATED, lang="python")
    score, blocks1, blocks2 = compare_universal_fingerprints(fp1, fp2, include_highlights=True)

    assert score >= 75.0
    assert len(blocks1) > 0
    assert len(blocks2) > 0


def test_mixed_language_batch_isolates_cpp_and_python():
    files = {
        "alice.cpp": DP_ORIGINAL,
        "bob.cpp": DP_OBFUSCATED,
        "py_alice.py": PY_DP_ORIGINAL,
        "py_bob.py": PY_DP_OBFUSCATED,
    }
    result = run_fast_batch_engine(files, threshold=75.0, max_doc_freq=0.65)
    pair_sets = [{p["student_1"], p["student_2"]} for p in result["suspicious_pairs"]]

    assert {"alice.cpp", "bob.cpp"} in pair_sets
    assert {"py_alice.py", "py_bob.py"} in pair_sets
    # No cross-language pairs should ever be flagged
    for p in result["suspicious_pairs"]:
        assert p["student_1"].endswith(".py") == p["student_2"].endswith(".py")