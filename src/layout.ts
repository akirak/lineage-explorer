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

/** One vertical column in the namespace-column layout. */
export type NamespaceColumn = {
  namespace: string;
  x: number;
  y: number;
  width: number;
};

/** Gap between namespace columns and nodes in the namespace-column layout. */
export const NAMESPACE_COL_GAP = 104;
export const NAMESPACE_NODE_GAP = 28;
export const NAMESPACE_MARGIN = 28;
/** Vertical space reserved above each column's nodes for its header controls. */
export const NAMESPACE_HEADER_H = 44;

/**
 * Arrange every node of a namespace in a single vertical column. Columns are
 * laid out left to right in `order`; namespaces missing from `order` follow in
 * alphabetical order. Nodes keep their input order within each column.
 */
export function layoutNamespaceColumns<N extends { id: string }>(
  nodes: N[],
  namespaceOf: (node: N) => string,
  size: (n: N) => Size = () => ({ width: NODE_W, height: NODE_H }),
  order: string[] = [],
): { nodes: (N & { position: XYPosition })[]; columns: NamespaceColumn[] } {
  const groups = new Map<string, N[]>();
  for (const node of nodes) {
    const namespace = namespaceOf(node);
    const group = groups.get(namespace);
    if (group) group.push(node);
    else groups.set(namespace, [node]);
  }

  const seen = new Set<string>();
  const namespaces: string[] = [];
  for (const namespace of order) {
    if (groups.has(namespace) && !seen.has(namespace)) {
      seen.add(namespace);
      namespaces.push(namespace);
    }
  }
  for (const namespace of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
    if (!seen.has(namespace)) namespaces.push(namespace);
  }

  const positions = new Map<string, XYPosition>();
  const columns: NamespaceColumn[] = [];
  let x = NAMESPACE_MARGIN;
  for (const namespace of namespaces) {
    const members = groups.get(namespace)!;
    const sizes = members.map(size);
    const width = Math.max(...sizes.map((s) => s.width));
    const top = NAMESPACE_MARGIN + NAMESPACE_HEADER_H;
    let y = top;
    members.forEach((member, index) => {
      const memberSize = sizes[index];
      positions.set(member.id, { x: x + (width - memberSize.width) / 2, y });
      y += memberSize.height + NAMESPACE_NODE_GAP;
    });
    columns.push({ namespace, x, y: NAMESPACE_MARGIN, width });
    x += width + NAMESPACE_COL_GAP;
  }

  return {
    nodes: nodes.map((node) => ({
      ...node,
      position: positions.get(node.id) ?? { x: 0, y: 0 },
    })),
    columns,
  };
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
