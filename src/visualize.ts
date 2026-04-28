import { readFile, writeFile, mkdir } from "fs/promises";

interface GraphNode {
  id: string;
  label: string;
  toolkit: string;
  description: string;
  requiredParams: string[];
}

interface GraphEdge {
  from: string;
  to: string;
  param: string;
  reason: string;
}

interface DependencyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  generatedAt: string;
}

const graph: DependencyGraph = JSON.parse(await readFile("data/graph.json", "utf-8"));

const googleCount = graph.nodes.filter((n) => n.toolkit === "googlesuper").length;
const githubCount = graph.nodes.filter((n) => n.toolkit === "github").length;

// Only include nodes that have at least one edge (dependency relationship)
const connectedIds = new Set<string>();
for (const e of graph.edges) {
  connectedIds.add(e.from);
  connectedIds.add(e.to);
}
const displayNodes = graph.nodes.filter((n) => connectedIds.has(n.id));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tool Dependency Graph</title>
  <script src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1117; color: #e2e8f0; height: 100vh; display: flex; flex-direction: column; }
    header { padding: 14px 20px; background: #161b22; border-bottom: 1px solid #30363d; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    header h1 { font-size: 1.1rem; font-weight: 600; color: #f0f6fc; }
    .badge { font-size: 0.75rem; padding: 2px 8px; border-radius: 9999px; font-weight: 500; }
    .badge-google { background: #1e3a5f; color: #79c0ff; }
    .badge-github { background: #2d1a47; color: #d2a8ff; }
    .badge-edges { background: #1e3d27; color: #56d364; }
    .layout { display: flex; flex: 1; overflow: hidden; }
    #graph { flex: 1; }
    #sidebar { width: 320px; background: #161b22; border-left: 1px solid #30363d; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    #sidebar h2 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; color: #8b949e; }
    #detail { display: none; }
    #detail.visible { display: block; }
    .detail-name { font-size: 1rem; font-weight: 600; color: #f0f6fc; word-break: break-all; }
    .detail-toolkit { font-size: 0.75rem; margin-top: 4px; }
    .detail-desc { font-size: 0.82rem; color: #8b949e; margin-top: 8px; line-height: 1.5; }
    .section-title { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: #8b949e; margin-top: 12px; margin-bottom: 4px; }
    .dep-item { background: #0d1117; border: 1px solid #30363d; border-radius: 6px; padding: 8px 10px; margin-bottom: 6px; }
    .dep-arrow { font-size: 0.75rem; color: #8b949e; }
    .dep-tool { font-size: 0.8rem; font-weight: 600; color: #79c0ff; cursor: pointer; }
    .dep-tool:hover { text-decoration: underline; }
    .dep-param { font-size: 0.75rem; color: #56d364; font-family: monospace; }
    .dep-reason { font-size: 0.72rem; color: #8b949e; margin-top: 2px; }
    .no-deps { font-size: 0.82rem; color: #484f58; font-style: italic; }
    #legend { margin-top: auto; padding-top: 16px; border-top: 1px solid #30363d; }
    .legend-item { display: flex; align-items: center; gap: 8px; font-size: 0.78rem; color: #8b949e; margin-bottom: 6px; }
    .legend-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; }
    #search-wrap { position: relative; }
    #search { width: 100%; background: #0d1117; border: 1px solid #30363d; border-radius: 6px; padding: 6px 10px; color: #e2e8f0; font-size: 0.85rem; outline: none; }
    #search:focus { border-color: #58a6ff; }
    #placeholder { font-size: 0.82rem; color: #484f58; font-style: italic; }
  </style>
</head>
<body>
<header>
  <h1>Tool Dependency Graph</h1>
  <span class="badge badge-google">GoogleSuper: ${googleCount} tools</span>
  <span class="badge badge-github">GitHub: ${githubCount} tools</span>
  <span class="badge badge-edges">${graph.edges.length} dependencies</span>
  <span style="margin-left:auto;font-size:0.72rem;color:#484f58">Generated ${new Date(graph.generatedAt).toLocaleString()}</span>
</header>
<div class="layout">
  <div id="graph"></div>
  <div id="sidebar">
    <h2>Tool Details</h2>
    <div id="search-wrap"><input id="search" type="text" placeholder="Search tools…" /></div>
    <div id="placeholder">Click any node to inspect its dependencies.</div>
    <div id="detail">
      <div class="detail-name" id="d-name"></div>
      <div class="detail-toolkit" id="d-toolkit"></div>
      <div class="detail-desc" id="d-desc"></div>
      <div class="section-title">Requires output from</div>
      <div id="d-deps"></div>
      <div class="section-title">Provides input to</div>
      <div id="d-consumers"></div>
    </div>
    <div id="legend">
      <div class="legend-item"><div class="legend-dot" style="background:#1f6feb"></div>Google Super tool</div>
      <div class="legend-item"><div class="legend-dot" style="background:#7c3aed"></div>GitHub tool</div>
      <div class="legend-item" style="margin-top:4px">
        <svg width="28" height="10"><line x1="0" y1="5" x2="28" y2="5" stroke="#f97316" stroke-width="2" marker-end="url(#arr)"/><defs><marker id="arr" markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#f97316"/></marker></defs></svg>
        dependency edge
      </div>
    </div>
  </div>
</div>
<script>
const GRAPH = ${JSON.stringify({ nodes: displayNodes, edges: graph.edges })};

const nodeMap = new Map(GRAPH.nodes.map(n => [n.id, n]));

// Build adjacency
const depMap = new Map(); // tool -> [{param, from, reason}]
const consumerMap = new Map(); // tool -> [{param, to, reason}]
for (const e of GRAPH.edges) {
  if (!depMap.has(e.to)) depMap.set(e.to, []);
  depMap.get(e.to).push({ param: e.param, from: e.from, reason: e.reason });
  if (!consumerMap.has(e.from)) consumerMap.set(e.from, []);
  consumerMap.get(e.from).push({ param: e.param, to: e.to, reason: e.reason });
}

const nodes = new vis.DataSet(GRAPH.nodes.map(n => ({
  id: n.id,
  label: n.label.replace(/_/g, '_\\n'),
  title: n.description,
  color: {
    background: n.toolkit === 'googlesuper' ? '#1f6feb' : '#7c3aed',
    border: n.toolkit === 'googlesuper' ? '#58a6ff' : '#a78bfa',
    highlight: { background: n.toolkit === 'googlesuper' ? '#388bfd' : '#9d5fe8', border: '#f0f6fc' },
    hover: { background: n.toolkit === 'googlesuper' ? '#2d7dd2' : '#6d28d9', border: '#f0f6fc' },
  },
  font: { color: '#f0f6fc', size: 11 },
  shape: 'box',
  borderWidth: 1,
  borderWidthSelected: 2,
  margin: 8,
})));

const edges = new vis.DataSet(GRAPH.edges.map((e, i) => ({
  id: i,
  from: e.from,
  to: e.to,
  arrows: 'to',
  color: { color: '#f97316', opacity: 0.6, highlight: '#fb923c' },
  width: 1.5,
  smooth: { type: 'dynamic' },
  title: e.param + ': ' + e.reason,
})));

const container = document.getElementById('graph');
const network = new vis.Network(container, { nodes, edges }, {
  layout: { improvedLayout: true },
  physics: {
    enabled: true,
    solver: 'forceAtlas2Based',
    forceAtlas2Based: { gravitationalConstant: -60, centralGravity: 0.003, springLength: 160, springConstant: 0.07, damping: 0.5 },
    stabilization: { iterations: 200 },
  },
  interaction: { hover: true, tooltipDelay: 100, navigationButtons: true, keyboard: true },
});

function showDetail(nodeId) {
  const n = nodeMap.get(nodeId);
  if (!n) return;
  document.getElementById('placeholder').style.display = 'none';
  const d = document.getElementById('detail');
  d.className = 'visible';
  document.getElementById('d-name').textContent = n.id;
  const tk = document.getElementById('d-toolkit');
  tk.innerHTML = \`<span class="badge \${n.toolkit === 'googlesuper' ? 'badge-google' : 'badge-github'}">\${n.toolkit}</span>\`;
  document.getElementById('d-desc').textContent = n.description || '—';

  const deps = depMap.get(nodeId) ?? [];
  const depsEl = document.getElementById('d-deps');
  if (deps.length === 0) {
    depsEl.innerHTML = '<div class="no-deps">No dependencies — user provides all inputs.</div>';
  } else {
    depsEl.innerHTML = deps.map(dep => \`
      <div class="dep-item">
        <div class="dep-arrow">needs <span class="dep-param">\${dep.param}</span> from</div>
        <div class="dep-tool" onclick="focusNode('\${dep.from}')">\${dep.from}</div>
        <div class="dep-reason">\${dep.reason}</div>
      </div>\`).join('');
  }

  const consumers = consumerMap.get(nodeId) ?? [];
  const consEl = document.getElementById('d-consumers');
  if (consumers.length === 0) {
    consEl.innerHTML = '<div class="no-deps">No known consumers.</div>';
  } else {
    consEl.innerHTML = consumers.map(c => \`
      <div class="dep-item">
        <div class="dep-arrow">provides <span class="dep-param">\${c.param}</span> to</div>
        <div class="dep-tool" onclick="focusNode('\${c.to}')">\${c.to}</div>
        <div class="dep-reason">\${c.reason}</div>
      </div>\`).join('');
  }
}

window.focusNode = function(id) {
  network.focus(id, { scale: 1.2, animation: { duration: 500 } });
  network.selectNodes([id]);
  showDetail(id);
};

network.on('click', (params) => {
  if (params.nodes.length > 0) showDetail(params.nodes[0]);
});

// Search
document.getElementById('search').addEventListener('input', function() {
  const q = this.value.trim().toLowerCase();
  if (!q) { nodes.update(GRAPH.nodes.map(n => ({ id: n.id, opacity: 1 }))); return; }
  const matches = GRAPH.nodes.filter(n => n.id.toLowerCase().includes(q) || n.description.toLowerCase().includes(q));
  const matchIds = new Set(matches.map(n => n.id));
  nodes.update(GRAPH.nodes.map(n => ({ id: n.id, opacity: matchIds.has(n.id) ? 1 : 0.15 })));
  if (matches.length === 1) focusNode(matches[0]?.id);
});
</script>
</body>
</html>`;

await mkdir("output", { recursive: true });
await writeFile("output/graph.html", html);
console.log(`Visualization written to output/graph.html`);
console.log(`  ${displayNodes.length} connected nodes, ${graph.edges.length} edges`);
