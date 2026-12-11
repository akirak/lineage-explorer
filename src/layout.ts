import dagre from '@dagrejs/dagre';
import type { XYPosition } from '@xyflow/react';

export const NODE_W = 264;
export const NODE_H = 62;

export const TABLE_W = 280;
export const TABLE_HEADER_H = 54;
export const TABLE_ROW_H = 28;

export const tableHeight = (rows: number) => TABLE_HEADER_H + Math.max(rows, 1) * TABLE_ROW_H + 8;

type Size = { width: number; height: number };

export function layoutNodes<N extends { id: string }>(
  nodes: N[],
  edges: { source: string; target: string }[],
  size: (n: N) => Size = () => ({ width: NODE_W, height: NODE_H }),
): (N & { position: XYPosition })[] {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 28, ranksep: 104, marginx: 28, marginy: 28 });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach((n) => g.setNode(n.id, size(n)));
  edges.forEach((e) => {
    if (g.hasNode(e.source) && g.hasNode(e.target)) g.setEdge(e.source, e.target);
  });
  dagre.layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id);
    return { ...n, position: { x: p.x - p.width / 2, y: p.y - p.height / 2 } };
  });
}

export function traverse(
  startIds: Iterable<string>,
  adjacency: Map<string, string[]>,
  maxDepth = Infinity,
): Set<string> {
  const seen = new Set<string>();
  if (maxDepth <= 0) return seen;
  // Breadth-first so each node is discovered at its shortest distance from the seeds.
  const queue = [...startIds].map((id) => ({ id, depth: 0 }));
  let head = 0;
  while (head < queue.length) {
    const { id, depth } = queue[head++];
    if (depth >= maxDepth) continue;
    for (const next of adjacency.get(id) || []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push({ id: next, depth: depth + 1 });
      }
    }
  }
  return seen;
}

export function adjacency(edges: { source: string; target: string }[]) {
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const e of edges) {
    if (!up.has(e.target)) up.set(e.target, []);
    up.get(e.target)!.push(e.source);
    if (!down.has(e.source)) down.set(e.source, []);
    down.get(e.source)!.push(e.target);
  }
  return { up, down };
}
