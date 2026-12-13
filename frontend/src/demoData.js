// Realistic C++ competitive programming samples for one-click demos
const CP_TEMPLATE = `#include <bits/stdc++.h>
using namespace std;
#define fast_io ios_base::sync_with_stdio(false); cin.tie(NULL);
`;

export const DEMO_PAIR = {
  name1: 'ansh_dp.cpp',
  code1: `${CP_TEMPLATE}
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
`,
  name2: 'arun_dp.cpp',
  code2: `${CP_TEMPLATE}
// Completely renamed variables, types changed to long long, for -> while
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
`
};

export const DEMO_PAIR_PYTHON = {
  name1: 'asfaan_knapsack.py',
  code1: `import sys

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

if __name__ == "__main__":
    solve()
`,
  name2: 'krishna_knapsack.py',
  code2: `import sys

# Renamed variables and swapped outer loops to while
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

if __name__ == "__main__":
    knapsack()
`
};

// 8-file mini contest: 3-student Ring (alice, bob, charlie), 2-student Copy (dave, eve), 1 Original (frank)
export const DEMO_CONTEST_FILES = [
  { filename: 'ansh_ring1.cpp', source_code: DEMO_PAIR.code1 },
  { filename: 'arun_ring1.cpp', source_code: DEMO_PAIR.code2 },
  {
    filename: 'chinmay_ring1.cpp',
    source_code: `${CP_TEMPLATE}
using ll = long long;
int main() {
    fast_io;
    ll num, maxW;
    cin >> num >> maxW;
    vector<ll> weight(num), reward(num);
    for (ll i = 0; i < num; ++i) {
        cin >> weight[i] >> reward[i];
    }
    vector<ll> ans(maxW + 1, 0);
    for (ll i = 0; i < num; ++i) {
        for (ll c = maxW; c >= weight[i]; --c) {
            if (ans[c - weight[i]] + reward[i] > ans[c]) {
                ans[c] = ans[c - weight[i]] + reward[i];
            }
        }
    }
    cout << ans[maxW] << "\\n";
    return 0;
}
`
  },
  {
    filename: 'himanshu_ring2.cpp',
    source_code: `${CP_TEMPLATE}
int solve_bfs(int n, vector<vector<int>>& adj, int src, int dst) {
    vector<int> dist(n + 1, -1);
    queue<int> q;
    dist[src] = 0;
    q.push(src);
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
    return dist[dst];
}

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
    cout << solve_bfs(n, adj, 1, n) << "\\n";
    return 0;
}
`
  },
  {
    filename: 'raghav_ring2.cpp',
    source_code: `${CP_TEMPLATE}
long long shortest_path(long long nodes, vector<vector<long long>>& g, long long s, long long t) {
    vector<long long> d(nodes + 1, -1);
    queue<long long> que;
    d[s] = 0;
    que.push(s);
    while (!que.empty()) {
        long long curr = que.front();
        que.pop();
        for (auto nxt : g[curr]) {
            if (d[nxt] == -1) {
                d[nxt] = d[curr] + 1;
                que.push(nxt);
            }
        }
    }
    return d[t];
}

int main() {
    fast_io;
    long long nodes, edges;
    cin >> nodes >> edges;
    vector<vector<long long>> g(nodes + 1);
    long long i = 0;
    while (i < edges) {
        long long a, b;
        cin >> a >> b;
        g[a].push_back(b);
        g[b].push_back(a);
        i++;
    }
    cout << shortest_path(nodes, g, 1, nodes) << "\\n";
    return 0;
}
`
  },
  {
    filename: 'arpit_original.cpp',
    source_code: `${CP_TEMPLATE}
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
`
  },

  { filename: 'asfaan_ring3.py', source_code: DEMO_PAIR_PYTHON.code1 },
  { filename: 'krishna_ring3.py', source_code: DEMO_PAIR_PYTHON.code2 },
];
