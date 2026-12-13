import { useState, useMemo } from 'react';

const MAX_GRAPH_NODES = 24;

function shortName(filename) {
  const base = filename.split('/').pop() || filename;
  return base.length > 18 ? `${base.slice(0, 15)}…` : base;
}

function edgeColor(score) {
  if (score >= 95) return '#f43f5e'; // High-confidence copy (rose)
  if (score >= 85) return '#f59e0b'; // Strong match (amber)
  return '#6366f1';                  // Moderate match (indigo)
}

export default function RingGraph({ cluster, onSelectPair }) {
  const [hoveredNode, setHoveredNode] = useState(null);
  const [hoveredPairIdx, setHoveredPairIdx] = useState(null);

  const { nodes, edges, truncated } = useMemo(() => {
    const degreeMap = {};
    cluster.members.forEach((m) => { degreeMap[m] = 0; });
    cluster.pairs.forEach((p) => {
      degreeMap[p.student_1] = (degreeMap[p.student_1] || 0) + 1;
      degreeMap[p.student_2] = (degreeMap[p.student_2] || 0) + 1;
    });

    const sortedMembers = [...cluster.members].sort((a, b) => (degreeMap[b] || 0) - (degreeMap[a] || 0));
    const truncatedFlag = sortedMembers.length > MAX_GRAPH_NODES;
    const visibleMembers = sortedMembers.slice(0, MAX_GRAPH_NODES);
    const visibleSet = new Set(visibleMembers);

    const maxDeg = Math.max(1, ...visibleMembers.map((m) => degreeMap[m] || 0));
    const cx = 340;
    const cy = 195;
    const radius = visibleMembers.length === 2 ? 120 : Math.min(135, 85 + visibleMembers.length * 4);

    const posMap = {};
    const computedNodes = visibleMembers.map((id, i) => {
      const angle = (2 * Math.PI * i) / visibleMembers.length - Math.PI / 2;
      const x = cx + radius * Math.cos(angle);
      const y = cy + radius * Math.sin(angle);
      const deg = degreeMap[id] || 0;
      const isHub = visibleMembers.length >= 3 && deg === maxDeg && deg >= 2;
      const r = 11 + Math.min(8, deg * 1.5);

      // Push label slightly outward along the radial vector
      const labelOffset = r + 15;
      const lx = cx + (radius + labelOffset) * Math.cos(angle);
      const ly = cy + (radius + labelOffset) * Math.sin(angle);
      const cosA = Math.cos(angle);
      const textAnchor = Math.abs(cosA) < 0.25 ? 'middle' : cosA > 0 ? 'start' : 'end';

      const node = { id, x, y, lx, ly, textAnchor, deg, r, isHub };
      posMap[id] = node;
      return node;
    });

    const computedEdges = cluster.pairs
      .filter((p) => visibleSet.has(p.student_1) && visibleSet.has(p.student_2))
      .map((pair, idx) => ({
        idx,
        pair,
        src: posMap[pair.student_1],
        dst: posMap[pair.student_2],
        color: edgeColor(pair.similarity_score),
        width: pair.similarity_score >= 95 ? 3.2 : pair.similarity_score >= 85 ? 2.4 : 1.7,
      }));

    return { nodes: computedNodes, edges: computedEdges, truncated: truncatedFlag };
  }, [cluster]);

  const activeEdge = hoveredPairIdx !== null ? edges.find((e) => e.idx === hoveredPairIdx) : null;
  const activeNode = hoveredNode ? nodes.find((n) => n.id === hoveredNode) : null;

  return (
    <div className="ring-graph-wrapper">
      <div className="ring-graph-meta">
        <div className="ring-graph-legend">
          <span><i style={{ background: '#f43f5e' }} /> ≥ 95%</span>
          <span><i style={{ background: '#f59e0b' }} /> 85–94%</span>
          <span><i style={{ background: '#6366f1' }} /> &lt; 85%</span>
          <span className="legend-hub"><i /> Hub Student</span>
        </div>
        <span className="ring-graph-hint">
          {truncated
            ? `Showing top ${MAX_GRAPH_NODES} of ${cluster.size} students · Click any edge to inspect code`
            : 'Click any edge to inspect code side-by-side'}
        </span>
      </div>

      <div className="ring-graph-canvas">
        <svg viewBox="0 0 680 390" className="ring-graph-svg" role="img" aria-label={`Plagiarism Ring ${cluster.cluster_id}`}>
          {/* Edges */}
          {edges.map((e) => {
            const isEdgeHovered = hoveredPairIdx === e.idx;
            const isAdjacentToNode =
              hoveredNode && (e.pair.student_1 === hoveredNode || e.pair.student_2 === hoveredNode);
            const dimmed =
              (hoveredNode && !isAdjacentToNode) ||
              (hoveredPairIdx !== null && !isEdgeHovered);

            const mx = (e.src.x + e.dst.x) / 2;
            const my = (e.src.y + e.dst.y) / 2;

            return (
              <g
                key={e.idx}
                className="graph-edge-group"
                onMouseEnter={() => setHoveredPairIdx(e.idx)}
                onMouseLeave={() => setHoveredPairIdx(null)}
                onClick={() => onSelectPair(e.pair)}
              >
                {/* Invisible wide click target */}
                <line
                  x1={e.src.x}
                  y1={e.src.y}
                  x2={e.dst.x}
                  y2={e.dst.y}
                  stroke="transparent"
                  strokeWidth="14"
                />
                {/* Visible similarity edge */}
                <line
                  x1={e.src.x}
                  y1={e.src.y}
                  x2={e.dst.x}
                  y2={e.dst.y}
                  stroke={e.color}
                  strokeWidth={isEdgeHovered ? e.width + 1.5 : e.width}
                  strokeOpacity={dimmed ? 0.14 : isEdgeHovered ? 1 : 0.78}
                  strokeLinecap="round"
                />
                {/* Show inline % label on small rings or when hovered */}
                {(nodes.length <= 6 || isEdgeHovered) && !dimmed && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <rect x="-24" y="-10" width="48" height="19" rx="5" fill="#0b0f19" stroke={e.color} strokeWidth="1" />
                    <text
                      x="0"
                      y="3"
                      textAnchor="middle"
                      fill="#f1f5f9"
                      fontSize="10.5"
                      fontWeight="700"
                    >
                      {e.pair.similarity_score}%
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {nodes.map((n) => {
            const isHovered = hoveredNode === n.id;
            const isConnectedToHoveredEdge =
              activeEdge && (activeEdge.pair.student_1 === n.id || activeEdge.pair.student_2 === n.id);
            const isConnectedToHoveredNode =
              hoveredNode &&
              (hoveredNode === n.id ||
                edges.some(
                  (e) =>
                    (e.pair.student_1 === hoveredNode && e.pair.student_2 === n.id) ||
                    (e.pair.student_2 === hoveredNode && e.pair.student_1 === n.id)
                ));
            const dimmed =
              (hoveredNode && !isConnectedToHoveredNode) ||
              (activeEdge && !isConnectedToHoveredEdge);

            return (
              <g
                key={n.id}
                className="graph-node-group"
                opacity={dimmed ? 0.25 : 1}
                onMouseEnter={() => setHoveredNode(n.id)}
                onMouseLeave={() => setHoveredNode(null)}
              >
                {n.isHub && (
                  <circle
                    cx={n.x}
                    cy={n.y}
                    r={n.r + 5}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="1.5"
                    strokeDasharray="3 3"
                  />
                )}
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={isHovered ? n.r + 2 : n.r}
                  fill={n.isHub ? '#1e293b' : '#111827'}
                  stroke={isHovered || isConnectedToHoveredEdge ? '#38bdf8' : n.isHub ? '#f59e0b' : '#6366f1'}
                  strokeWidth={isHovered ? 3 : 2}
                />
                <text
                  x={n.x}
                  y={n.y + 4}
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize="10.5"
                  fontWeight="700"
                  pointerEvents="none"
                >
                  {n.deg}
                </text>
                <text
                  x={n.lx}
                  y={n.ly + 4}
                  textAnchor={n.textAnchor}
                  fill={isHovered || isConnectedToHoveredEdge ? '#38bdf8' : '#cbd5e1'}
                  fontSize="11.5"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                  fontWeight={isHovered ? '700' : '500'}
                  pointerEvents="none"
                >
                  {shortName(n.id)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Live Hover Status Bar */}
      <div className="ring-graph-footer">
        {activeEdge ? (
          <span>
            <strong className="mono-file">{activeEdge.pair.student_1}</strong>
            {' ↔ '}
            <strong className="mono-file">{activeEdge.pair.student_2}</strong>
            {' · '}
            <strong style={{ color: activeEdge.color }}>{activeEdge.pair.similarity_score}% match</strong>
            {' — Click to open in Monaco'}
          </span>
        ) : activeNode ? (
          <span>
            <strong className="mono-file">{activeNode.id}</strong>
            {' · '}
            Connected to <strong>{activeNode.deg}</strong> {activeNode.deg === 1 ? 'submission' : 'submissions'}
            {activeNode.isHub ? ' (Highest-degree hub in ring)' : ''}
          </span>
        ) : (
          <span style={{ color: '#64748b' }}>
            Hover a node to trace its links, or click any colored edge to inspect the matching AST blocks.
          </span>
        )}
      </div>
    </div>
  );
}
