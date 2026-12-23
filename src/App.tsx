import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  Panel,
  ViewportPortal,
  useReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@base-ui-components/react/button';
import { Toggle } from '@base-ui-components/react/toggle';
import { ToggleGroup } from '@base-ui-components/react/toggle-group';
import { Select } from '@base-ui-components/react/select';
import { Checkbox } from '@base-ui-components/react/checkbox';
import { Toolbar } from '@base-ui-components/react/toolbar';
import { Tooltip } from '@base-ui-components/react/tooltip';
import { Toast } from '@base-ui-components/react/toast';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  Columns3,
  Copy,
  Database,
  GitBranch,
  ListFilter,
  LocateFixed,
  Maximize2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Table2,
  Workflow,
  X,
} from 'lucide-react';
import type { ColumnEdge, Crud, DatasetField, DatasetNode, Graph, LineageEdge, LineageNode } from '../shared/types.ts';
import type { ExplorerSearch, LineageDegree, LineageDirection, Mode } from './search.ts';
import {
  countFilters,
  describeFilter,
  hasActiveFilters,
  nodeMatchesFilter,
  nodeMatchesFilters,
} from './filters.ts';
import { createFilterSet, updateFilterSet, useFilterSets } from './filterStore.ts';
import { useGraph } from './useGraph.ts';
import {
  NODE_W,
  NODE_H,
  TABLE_W,
  adjacency,
  layoutNamespaceColumns,
  layoutNodes,
  tableHeight,
  traverse,
} from './layout.ts';
import { inHandle, nodeTypes, outHandle, type LineageFlowNode, type Role, type TableFlowNode } from './nodes.tsx';
import NamespacePicker from './NamespacePicker.tsx';

const EDGE_IDLE = '#94a3a8';
const EDGE_ACTIVE = '#0f766e';
const EDGE_VIEW = '#7c5cbf';
const EDGE_VIEW_ACTIVE = '#5b3d99';

// Output edges carry the job_output.crud marker: create, update, or delete.
const EDGE_CRUD: Record<Crud, { idle: string; active: string }> = {
  C: { idle: '#25794d', active: '#165a36' },
  U: { idle: '#b7791f', active: '#8a5810' },
  D: { idle: '#c0392b', active: '#8c2218' },
};
const CRUD_LABEL: Record<Crud, string> = { C: 'Create', U: 'Update', D: 'Delete' };
const CRUD_LEGEND: Crud[] = ['C', 'U', 'D'];

const DIRECTION_OPTIONS: { value: LineageDirection; label: string; title: string }[] = [
  { value: 'all', label: 'All', title: 'Upstream and downstream nodes' },
  { value: 'downstream', label: 'Downstream', title: 'Downstream only' },
  { value: 'upstream', label: 'Upstream', title: 'Upstream only' },
];
function ToolbarIconButton({ label, children, ...props }: ComponentProps<typeof Toolbar.Button> & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<Toolbar.Button {...props} />} aria-label={label}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner className="popup-positioner" sideOffset={8}>
          <Tooltip.Popup className="tooltip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

const colKey = (datasetId: string, field: string) => `${datasetId}\u0001${field}`;
const splitColKey = (key: string) => {
  const i = key.lastIndexOf('\u0001');
  return i < 0 ? null : { datasetId: key.slice(0, i), field: key.slice(i + 1) };
};

const transformationLabel = (e: ColumnEdge) =>
  [e.transformationType, e.transformationSubtype].filter(Boolean).join(' · ') || 'Unknown transformation';

const isIndirect = (e: ColumnEdge) => e.transformationType?.toUpperCase() === 'INDIRECT';

function RequiredMark() {
  return (
    <span className="field-required" title="Required">
      <span aria-hidden="true">*</span>
      <span className="sr-only">Required</span>
    </span>
  );
}

type TableCell = string | number | null | undefined;
type TableData = { headers: string[]; rows: TableCell[][] };

const tableCellText = (cell: TableCell) => String(cell ?? '').replace(/[\t\r\n]+/g, ' ').trim();

/** Tab-separated values paste as a table into spreadsheets and document editors. */
const tableToTsv = ({ headers, rows }: TableData) =>
  [headers, ...rows].map((row) => row.map(tableCellText).join('\t')).join('\n');

const tableToHtml = ({ headers, rows }: TableData) => {
  const escapeHtml = (cell: TableCell) =>
    tableCellText(cell).replace(/[&<>"]/g, (char) =>
      char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : '&quot;',
    );
  const head = headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
};

async function copyTableToClipboard(table: TableData) {
  const text = tableToTsv(table);
  const html = tableToHtml(table);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return;
    } catch {
      // Fall back to plain text when the browser rejects rich clipboard writes.
    }
  }
  await navigator.clipboard.writeText(text);
}

type SearchMatch = {
  id: string;
  kind: 'job' | 'dataset' | 'column';
  name: string;
  title?: string | null;
  archetype?: string | null;
  context: string;
};
type Selection =
  | { kind: 'node'; node: LineageNode }
  | { kind: 'column'; dataset: DatasetNode; field: DatasetField };

type PinnedItem =
  | { kind: 'node'; key: string; node: LineageNode }
  | { kind: 'column'; key: string; dataset: DatasetNode; field: DatasetField };

function edgeStyle(
  active: boolean,
  hasSelection: boolean,
  dashed = false,
  view = false,
  crud: Crud | null = null,
) {
  const color = view
    ? active
      ? EDGE_VIEW_ACTIVE
      : EDGE_VIEW
    : crud
      ? EDGE_CRUD[crud][active ? 'active' : 'idle']
      : active
        ? EDGE_ACTIVE
        : EDGE_IDLE;
  return {
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 15, height: 15 },
    style: {
      stroke: color,
      strokeWidth: active ? 2.25 : 1.35,
      strokeDasharray: dashed || view ? '5 4' : undefined,
      opacity: hasSelection && !active ? 0.16 : 1,
    },
  };
}

function Explorer() {
  const { setCenter, fitView } = useReactFlow();
  const {
    mode,
    degree,
    direction,
    selected,
    pinned,
    isolate,
    filterSet,
    layout,
    columns: columnOrder,
  } = useSearch({
    from: '/',
  });
  const navigate = useNavigate({ from: '/' });
  const pendingCenter = useRef<string | null>(null);
  const { graph, error, loading, reload } = useGraph();
  // Surface assembly warnings in the graph view's console, once per distinct set.
  const loggedWarnings = useRef('');
  useEffect(() => {
    const warnings = graph?.warnings ?? [];
    if (warnings.length === 0) return;
    const signature = warnings.join('\n');
    if (signature === loggedWarnings.current) return;
    loggedWarnings.current = signature;
    for (const warning of warnings) console.warn(`[lineage] ${warning}`);
  }, [graph]);
  const savedFilterSets = useFilterSets();
  const activeSet = useMemo(
    () => savedFilterSets.find((set) => set.id === filterSet) ?? null,
    [savedFilterSets, filterSet],
  );
  const filters = useMemo(
    () => (Array.isArray(activeSet?.filters) ? activeSet.filters : []),
    [activeSet],
  );
  const namespaces = useMemo(
    () => (Array.isArray(activeSet?.namespaces) ? activeSet.namespaces : []),
    [activeSet],
  );

  // Re-run the queries against the Quack server; in dev the rebuild-db
  // plugin re-points it at the newest parquet build after every rebuild.
  const refreshDatabase = useCallback(async () => {
    await reload();
  }, [reload]);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const selectedId = selected || null;
  const updateSearch = useCallback(
    (patch: Partial<ExplorerSearch> | ((prev: ExplorerSearch) => Partial<ExplorerSearch>)) =>
      navigate({
        search: (prev) => {
          const current = prev as ExplorerSearch;
          return { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
        },
      }),
    [navigate],
  );

  const select = useCallback((id: string | null) => updateSearch({ selected: id ?? '' }), [updateSearch]);

  const changeNamespaces = (next: string[]) => {
    if (activeSet) {
      updateFilterSet(activeSet.id, { namespaces: next });
    } else if (next.length > 0) {
      const set = createFilterSet('Untitled filter set', next, []);
      updateSearch({ filterSet: set.id });
    }
  };

  const setMode = (next: Mode) => {
    if (next === mode) return;
    updateSearch((prev) => {
      let selected = prev.selected;
      // A selected column maps to its dataset in table mode; a selected job has no counterpart in column mode.
      if (next === 'table') {
        const col = splitColKey(selected);
        if (col) selected = col.datasetId;
      } else if (selected.startsWith('job:')) {
        selected = '';
      }
      return { mode: next, selected };
    });
  };

  const availableNamespaces = useMemo(
    () => (graph ? [...new Set(graph.nodes.map((n) => n.namespace))].sort() : []),
    [graph],
  );
  const namespaceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!graph) return counts;
    for (const n of graph.nodes) {
      counts.set(n.namespace, (counts.get(n.namespace) ?? 0) + 1);
    }
    return counts;
  }, [graph]);
  const scoped = useMemo<Graph>(() => {
    if (!graph) return { nodes: [], edges: [], columnEdges: [], skippedNodes: [], warnings: [] };
    if (namespaces.length === 0 && !hasActiveFilters(filters)) return graph;
    const wanted = new Set(namespaces);
    const nodes = graph.nodes.filter(
      (n) => (wanted.size === 0 || wanted.has(n.namespace)) && nodeMatchesFilters(n, filters),
    );
    const ids = new Set(nodes.map((n) => n.id));
    return {
      nodes,
      edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
      columnEdges: graph.columnEdges.filter((e) => ids.has(e.source) && ids.has(e.target)),
      skippedNodes: graph.skippedNodes,
      warnings: graph.warnings,
    };
  }, [graph, namespaces, filters]);

  const activeFilterCount = useMemo(() => countFilters(filters), [filters]);
  const filterSummary = useMemo(
    () =>
      [
        `Namespaces: ${namespaces.length === 0 ? 'all' : namespaces.join(', ')}`,
        ...filters
          .filter((group) => group.filters.length > 0)
          .map((group) => `${group.namespace}: ${group.filters.map(describeFilter).join(' and ')}`),
      ].join('\n'),
    [filters, namespaces],
  );

  const nodeById = useMemo(() => new Map(scoped.nodes.map((n) => [n.id, n])), [scoped]);
  const datasets = useMemo(() => scoped.nodes.filter((n): n is DatasetNode => n.type === 'dataset'), [scoped]);

  // A pin is either a node id or a column key. The pinned card is independent
  // of the namespace filter, so look items up in the full graph and let the
  // card reveal one if it is currently hidden.
  const pinnedItems = useMemo<PinnedItem[]>(() => {
    if (!graph || pinned.length === 0) return [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    return pinned.flatMap<PinnedItem>((key) => {
      const col = splitColKey(key);
      if (col) {
        const dataset = byId.get(col.datasetId);
        if (dataset?.type !== 'dataset') return [];
        const field = dataset.fields.find((f) => f.name === col.field);
        return field ? [{ kind: 'column' as const, key, dataset, field }] : [];
      }
      const node = byId.get(key);
      return node ? [{ kind: 'node' as const, key, node }] : [];
    });
  }, [pinned, graph]);
  const pinnedSet = useMemo(() => new Set(pinned), [pinned]);
  const pinnedColumns = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const item of pinnedItems) {
      if (item.kind !== 'column') continue;
      const fields = map.get(item.dataset.id) ?? new Set<string>();
      fields.add(item.field.name);
      map.set(item.dataset.id, fields);
    }
    return map;
  }, [pinnedItems]);

  // ---- Table lineage -------------------------------------------------------

  const tableAdj = useMemo(() => adjacency(scoped.edges), [scoped]);

  // ---- Column lineage ------------------------------------------------------

  const colLinks = useMemo(
    () =>
      scoped.columnEdges.map((e) => ({
        edge: e,
        source: colKey(e.source, e.sourceField),
        target: colKey(e.target, e.targetField),
      })),
    [scoped],
  );
  const columnAdj = useMemo(() => adjacency(colLinks), [colLinks]);

  // Dataset-to-dataset edges used to lay out column mode: column edges plus job hops.
  const datasetLinks = useMemo(() => {
    const links = new Map<string, { source: string; target: string }>();
    const add = (source: string, target: string) => links.set(`${source}->${target}`, { source, target });
    scoped.columnEdges.forEach((e) => add(e.source, e.target));
    scoped.edges.filter((e) => e.kind === 'view').forEach((e) => add(e.source, e.target));
    for (const n of scoped.nodes) {
      if (n.type !== 'job') continue;
      for (const i of tableAdj.up.get(n.id) || []) for (const o of tableAdj.down.get(n.id) || []) add(i, o);
    }
    return [...links.values()];
  }, [scoped, tableAdj]);

  // ---- Selection -----------------------------------------------------------

  const selection = useMemo<Selection | null>(() => {
    if (!selectedId) return null;
    const node = nodeById.get(selectedId);
    if (node) return mode === 'column' && node.type === 'job' ? null : { kind: 'node', node };
    if (mode !== 'column') return null;
    const col = splitColKey(selectedId);
    const dataset = col && nodeById.get(col.datasetId);
    const field = dataset?.type === 'dataset' ? dataset.fields.find((f) => f.name === col!.field) : undefined;
    return dataset?.type === 'dataset' && field ? { kind: 'column', dataset, field } : null;
  }, [selectedId, nodeById, mode]);

  const hasSelection = selection !== null;

  // Seeds are the ids traversal starts from: the node itself in table mode, or columns in column mode.
  const seeds = useMemo<string[]>(() => {
    if (!selection) return [];
    if (mode === 'table') return [selection.kind === 'node' ? selection.node.id : selection.dataset.id];
    if (selection.kind === 'column') return [colKey(selection.dataset.id, selection.field.name)];
    const ds = selection.node as DatasetNode;
    return ds.fields.map((f) => colKey(ds.id, f.name));
  }, [selection, mode]);

  const degreeLimit = degree === 'all' ? null : Number(degree);

  const { upstream, downstream } = useMemo(() => {
    const adj = mode === 'table' ? tableAdj : columnAdj;
    return { upstream: traverse(seeds, adj.up), downstream: traverse(seeds, adj.down) };
  }, [mode, tableAdj, columnAdj, seeds]);

  const lineage = useMemo(() => new Set([...seeds, ...upstream, ...downstream]), [seeds, upstream, downstream]);

  // The degree filter is measured from every pinned item, not the current selection.
  const pinnedGroups = useMemo<{ node: LineageNode; seeds: string[] }[]>(() => {
    if (pinnedItems.length === 0) return [];
    return pinnedItems.flatMap((item) => {
      if (item.kind === 'column') {
        const node = nodeById.get(item.dataset.id);
        if (!node) return [];
        // In table mode a column pin filters from its dataset, since columns
        // only exist as graph nodes in column mode.
        return [{ node, seeds: mode === 'table' ? [node.id] : [item.key] }];
      }
      const node = item.node;
      if (!nodeById.has(node.id)) return [];
      if (mode === 'table') return [{ node, seeds: [node.id] }];
      if (node.type === 'dataset') {
        return [{ node, seeds: node.fields.map((f) => colKey(node.id, f.name)) }];
      }
      // Jobs are not drawn in column mode; start from the columns the job
      // touches, falling back to the fields of its directly connected datasets.
      const touched = scoped.columnEdges.filter((e) => e.job === node.id);
      if (touched.length > 0) {
        return [{
          node,
          seeds: [
            ...new Set(
              touched.flatMap((e) => [colKey(e.source, e.sourceField), colKey(e.target, e.targetField)]),
            ),
          ],
        }];
      }
      const connected = new Set([
        ...(tableAdj.up.get(node.id) || []),
        ...(tableAdj.down.get(node.id) || []),
      ]);
      return [{
        node,
        seeds: datasets
          .filter((d) => connected.has(d.id))
          .flatMap((d) => d.fields.map((f) => colKey(d.id, f.name))),
      }];
    });
  }, [pinnedItems, nodeById, mode, scoped.columnEdges, tableAdj, datasets]);

  const pinnedSeeds = useMemo(
    () => [...new Set(pinnedGroups.flatMap((group) => group.seeds))],
    [pinnedGroups],
  );

  const pinnedLineage = useMemo<Set<string> | null>(() => {
    // A direction filter limits the graph even when the degree limit is off.
    if ((degreeLimit === null && direction === 'all') || pinnedSeeds.length === 0) return null;
    const adj = mode === 'table' ? tableAdj : columnAdj;
    const visible = new Set<string>();
    for (const { node, seeds } of pinnedGroups) {
      // Job seeds are already one hop away from the pinned job.
      const depth =
        degreeLimit === null
          ? Infinity
          : mode === 'column' && node.type === 'job'
            ? Math.max(0, degreeLimit - 1)
            : degreeLimit;
      seeds.forEach((id) => visible.add(id));
      if (direction !== 'downstream') traverse(seeds, adj.up, depth).forEach((id) => visible.add(id));
      if (direction !== 'upstream') traverse(seeds, adj.down, depth).forEach((id) => visible.add(id));
    }
    return visible;
  }, [pinnedGroups, pinnedSeeds, mode, tableAdj, columnAdj, degreeLimit, direction]);

  const roleOf = useCallback(
    (id: string): Role => {
      if (!hasSelection) return 'none';
      if (seeds.includes(id)) return 'selected';
      if (upstream.has(id)) return 'up';
      if (downstream.has(id)) return 'down';
      return 'none';
    },
    [hasSelection, seeds, upstream, downstream],
  );

  const selectedDatasetId =
    selection?.kind === 'column' ? selection.dataset.id : selection?.kind === 'node' ? selection.node.id : null;

  // ---- Visible graph -------------------------------------------------------

  const isolating = isolate && hasSelection;
  const filtering = isolating || pinnedLineage !== null;
  const visibleLineage = isolating ? lineage : pinnedLineage;
  const visibleDatasetIds = useMemo(() => {
    if (isolating) return new Set(selectedDatasetId ? [selectedDatasetId] : []);
    const ids = new Set<string>();
    for (const item of pinnedItems) {
      if (item.kind === 'column') ids.add(item.dataset.id);
      else if (item.node.type === 'dataset') ids.add(item.node.id);
    }
    return ids;
  }, [isolating, selectedDatasetId, pinnedItems]);

  const tableVisible = useMemo(() => {
    if (!filtering || !visibleLineage) return { nodes: scoped.nodes, edges: scoped.edges };
    return {
      nodes: scoped.nodes.filter((n) => visibleLineage.has(n.id)),
      edges: scoped.edges.filter((e) => visibleLineage.has(e.source) && visibleLineage.has(e.target)),
    };
  }, [scoped, filtering, visibleLineage]);

  const columnVisible = useMemo(() => {
    if (!filtering || !visibleLineage) return { datasets, links: colLinks };
    // Keep the datasets on the lineage, but draw every column of each so the
    // tables read as real schemas; only the lineage columns get highlighted.
    const onLineage = (d: DatasetNode) => d.fields.some((f) => visibleLineage.has(colKey(d.id, f.name)));
    const kept = datasets.filter((d) => visibleDatasetIds.has(d.id) || onLineage(d));
    return {
      datasets: kept,
      links: colLinks.filter((l) => visibleLineage.has(l.source) && visibleLineage.has(l.target)),
    };
  }, [datasets, colLinks, filtering, visibleLineage, visibleDatasetIds]);

  const layoutNamespaces = useMemo(() => {
    const nodes = mode === 'table' ? tableVisible.nodes : columnVisible.datasets;
    return [...new Set(nodes.map((n) => n.namespace))].sort((a, b) => a.localeCompare(b));
  }, [mode, tableVisible.nodes, columnVisible.datasets]);
  const orderedNamespaces = useMemo(() => {
    const present = new Set(layoutNamespaces);
    const kept = columnOrder.filter((namespace) => present.has(namespace));
    const seen = new Set(kept);
    return [...kept, ...layoutNamespaces.filter((namespace) => !seen.has(namespace))];
  }, [columnOrder, layoutNamespaces]);

  const columnLayout = useMemo(() => {
    if (mode === 'table') {
      const flowNodes = tableVisible.nodes.map(
        (n) => ({ id: n.id, type: n.type, data: { ...n } }) as LineageFlowNode,
      );
      if (layout === 'namespace') {
        return layoutNamespaceColumns(
          flowNodes,
          (n) => (n.data as LineageNode).namespace,
          undefined,
          orderedNamespaces,
        );
      }
      return { nodes: layoutNodes(flowNodes, tableVisible.edges), columns: [] };
    }
    const tableNodes = columnVisible.datasets.map(
      (d) => ({ id: d.id, type: 'table', data: { ...d, fieldRoles: {}, fieldPinned: {} } }) as TableFlowNode,
    );
    const size = (n: TableFlowNode) => ({ width: TABLE_W, height: tableHeight(n.data.fields.length) });
    if (layout === 'namespace') {
      return layoutNamespaceColumns(tableNodes, (n) => n.data.namespace, size, orderedNamespaces);
    }
    return { nodes: layoutNodes(tableNodes, datasetLinks, size), columns: [] };
  }, [mode, layout, tableVisible, columnVisible, datasetLinks, orderedNamespaces]);
  const positioned = columnLayout.nodes;
  const namespaceColumns = columnLayout.columns;

  const swapColumns = useCallback(
    (index: number, delta: -1 | 1) => {
      const target = index + delta;
      if (index < 0 || target < 0 || index >= orderedNamespaces.length || target >= orderedNamespaces.length) return;
      const next = [...orderedNamespaces];
      [next[index], next[target]] = [next[target], next[index]];
      updateSearch({ columns: next });
    },
    [orderedNamespaces, updateSearch],
  );

  const namespaceOrderKey = layout === 'namespace' ? orderedNamespaces.join('\u0001') : '';

  const centerOn = useCallback(
    (id: string) => {
      const nodeId = splitColKey(id)?.datasetId ?? id;
      const n = positioned.find((p) => p.id === nodeId);
      if (!n) return;
      const [w, h] =
        n.type === 'table' ? [TABLE_W, tableHeight((n.data as TableFlowNode['data']).fields.length)] : [NODE_W, NODE_H];
      setCenter(n.position.x + w / 2, n.position.y + h / 2, { zoom: 1, duration: 400 });
    },
    [positioned, setCenter],
  );

  // Center after the graph has re-laid out, e.g. when focusNode switches lineage mode.
  useEffect(() => {
    const id = pendingCenter.current;
    if (!id) return;
    pendingCenter.current = null;
    centerOn(id);
  }, [selectedId, centerOn]);

  // Fit the viewport smoothly on first graph render and when switching mode or isolation.
  const prevFitKey = useRef('');
  useEffect(() => {
    if (positioned.length === 0) return;
    const key = `${mode}:${layout}:${namespaceOrderKey}:${isolating ? selectedId ?? '' : ''}:${pinnedLineage ? `${degree}:${direction}:${pinned.join(',')}` : ''}`;
    if (prevFitKey.current === key) return;
    const isInitial = prevFitKey.current === '';
    prevFitKey.current = key;
    if (pendingCenter.current) return;
    const timer = window.setTimeout(() => {
      fitView({ padding: 0.18, duration: isInitial ? 200 : 320 });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [positioned.length, mode, layout, namespaceOrderKey, isolating, selectedId, pinnedLineage, degree, direction, pinned, fitView]);
  const rfNodes = useMemo<Node[]>(
    () =>
      positioned.map((n) => {
        if (mode === 'table') {
          const role = roleOf(n.id);
          return { ...n, data: { ...n.data, role, dim: hasSelection && role === 'none', pinned: pinnedSet.has(n.id) } };
        }
        const d = n.data as TableFlowNode['data'];
        const fieldRoles: Record<string, Role> = {};
        const fieldPinned: Record<string, boolean> = {};
        const pinnedFields = pinnedColumns.get(n.id);
        let up = false;
        let down = false;
        for (const f of d.fields) {
          const r = roleOf(colKey(n.id, f.name));
          fieldRoles[f.name] = r;
          fieldPinned[f.name] = pinnedFields?.has(f.name) ?? false;
          up ||= r === 'up';
          down ||= r === 'down';
        }
        const role: Role = n.id === selectedDatasetId ? 'selected' : up ? 'up' : down ? 'down' : 'none';
        return {
          ...n,
          data: { ...d, fieldRoles, fieldPinned, role, dim: hasSelection && role === 'none', pinned: pinnedSet.has(n.id) },
        };
      }),
    [positioned, mode, roleOf, hasSelection, selectedDatasetId, pinnedSet, pinnedColumns],
  );

  const rfEdges = useMemo<Edge[]>(() => {
    if (mode === 'table') {
      return tableVisible.edges.map((e: LineageEdge) => ({
        ...e,
        type: 'smoothstep',
        ...edgeStyle(
          hasSelection && lineage.has(e.source) && lineage.has(e.target),
          hasSelection,
          false,
          e.kind === 'view',
          e.crud,
        ),
      }));
    }
    return columnVisible.links.map(({ edge: e, source, target }) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: outHandle(e.sourceField),
      targetHandle: inHandle(e.targetField),
      zIndex: hasSelection && lineage.has(source) && lineage.has(target) ? 1 : 0,
      ...edgeStyle(hasSelection && lineage.has(source) && lineage.has(target), hasSelection, isIndirect(e)),
    }));
  }, [mode, tableVisible, columnVisible, hasSelection, lineage]);

  // ---- Search --------------------------------------------------------------

  const matches = useMemo<SearchMatch[]>(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    const hit = (...s: string[]) => s.some((v) => v.toLowerCase().includes(term));
    const out: SearchMatch[] = [];
    for (const n of scoped.nodes) {
      if (mode === 'column' && n.type === 'job') continue;
      if (hit(n.name, n.namespace, n.title ?? '', n.description ?? '', n.archetype ?? '')) {
        out.push({
          id: n.id,
          kind: n.type,
          name: n.name,
          title: n.title,
          archetype: n.archetype,
          context: n.namespace,
        });
      }
    }
    if (mode === 'column') {
      for (const d of datasets) {
        for (const f of d.fields) {
          if (hit(f.name, f.description ?? '')) {
            out.push({ id: colKey(d.id, f.name), kind: 'column', name: f.name, context: d.title ?? d.name });
          }
        }
      }
    }
    return out.slice(0, 10);
  }, [query, scoped, datasets, mode]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [query, mode]);

  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target as globalThis.Node)) {
        setSearchOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [searchOpen]);

  const focusNode = (id: string) => {
    setQuery('');
    setSearchOpen(false);
    const col = splitColKey(id);
    const target = graph?.nodes.find((n) => n.id === (col?.datasetId ?? id));
    const nextMode: Mode = col
      ? 'column'
      : mode === 'column' && (target ? target.type === 'job' : id.startsWith('job:'))
        ? 'table'
        : mode;
    // A node selected from search or the pinned card may have been hidden by
    // the namespace filter or the inherited query filters; reveal it too.
    const revealedNamespaces =
      target && namespaces.length > 0 && !namespaces.includes(target.namespace)
        ? [...namespaces, target.namespace]
        : null;
    const revealedFilters =
      target && !nodeMatchesFilters(target, filters)
        ? filters.flatMap((group) => {
            if (group.namespace !== target.namespace) return [group];
            // Keep the rules the node passes and drop the ones hiding it. An
            // empty group no longer constrains that namespace.
            const kept = group.filters.filter((filter) => nodeMatchesFilter(target, filter));
            return kept.length > 0 ? [{ ...group, filters: kept }] : [];
          })
        : null;
    const revealed = revealedNamespaces != null || revealedFilters != null;
    if (!revealed && nextMode === mode && id === selectedId) {
      centerOn(id);
      return;
    }
    pendingCenter.current = id;
    if (revealed && activeSet) {
      updateFilterSet(activeSet.id, {
        namespaces: revealedNamespaces ?? namespaces,
        filters: revealedFilters ?? filters,
      });
    }
    updateSearch({ mode: nextMode, selected: id });
  };

  const togglePin = useCallback(
    (id: string) =>
      updateSearch((prev) => ({
        pinned: prev.pinned.includes(id) ? prev.pinned.filter((pinnedId) => pinnedId !== id) : [...prev.pinned, id],
      })),
    [updateSearch],
  );

  const clearAllPins = useCallback(() => {
    updateSearch({ pinned: [], degree: 'all', direction: 'all' });
  }, [updateSearch]);

  // Keyboard shortcuts for fast graph navigation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const isTyping =
        target != null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isTyping) return;
      if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
      } else if (event.key === 'Escape' && selectedId) {
        select(null);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        fitView({ padding: 0.18, duration: 300 });
      } else if (event.key === '1') {
        setMode('table');
      } else if (event.key === '2') {
        setMode('column');
      } else if ((event.key === 'p' || event.key === 'P') && selectedId) {
        event.preventDefault();
        togglePin(selectedId);
      } else if ((event.key === 'i' || event.key === 'I') && hasSelection) {
        event.preventDefault();
        updateSearch((prev) => ({ isolate: !prev.isolate }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, hasSelection, fitView, select, togglePin, updateSearch, mode]);

  const onNodeClick = (event: MouseEvent, n: Node) => {
    const field = (event.target as HTMLElement).closest('[data-field]')?.getAttribute('data-field');
    const id = mode === 'column' && field != null ? colKey(n.id, field) : n.id;
    // Ctrl/Cmd-click toggles the pin without changing the selection, so several
    // items can be pinned in a row. In column mode a field pins the column
    // itself; the table header pins the dataset.
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      togglePin(id);
      return;
    }
    select(id);
  };

  const graphStats = useMemo(() => {
    if (mode === 'table') {
      const jobCount = tableVisible.nodes.filter((n) => n.type === 'job').length;
      const datasetCount = tableVisible.nodes.length - jobCount;
      return { primary: `${datasetCount} datasets`, secondary: `${jobCount} jobs` };
    }
    return {
      primary: `${columnVisible.datasets.length} tables`,
      secondary: `${columnVisible.links.length} column links`,
    };
  }, [mode, tableVisible.nodes, columnVisible.datasets.length, columnVisible.links.length]);

  return (
    <main className="stage">
      <Toolbar.Root className="toolbar" aria-label="Graph controls">
        <ToggleGroup
          className="segmented compact"
          aria-label="Lineage level"
          value={[mode]}
          onValueChange={(values) => {
            // Keep the group single-select: ignore clearing the last toggle.
            const next = values[0] as Mode | undefined;
            if (next) setMode(next);
          }}
        >
          <Toggle value="table" className="segment" aria-label="Table lineage (1)" title="Table lineage (1)">
            <Table2 size={14} aria-hidden="true" />
            Table
          </Toggle>
          <Toggle value="column" className="segment" aria-label="Column lineage (2)" title="Column lineage (2)">
            <Columns3 size={14} aria-hidden="true" />
            Column
          </Toggle>
        </ToggleGroup>
        <Toggle
          className="toolbar-toggle"
          pressed={layout === 'namespace'}
          onPressedChange={(pressed) =>
            updateSearch({ layout: pressed ? 'namespace' : 'auto' })
          }
          aria-label="Arrange nodes in namespace columns"
          title="Arrange the nodes in each namespace on a single column"
        >
          <Columns2 size={14} aria-hidden="true" />
          Namespace columns
        </Toggle>
        <div className="search" ref={searchBoxRef}>
          <Search size={14} className="search-icon" aria-hidden="true" />
          <Toolbar.Input
            ref={searchInputRef}
            type="search"
            placeholder={mode === 'table' ? 'Find a job or dataset…' : 'Find a dataset or column…'}
            value={query}
            onFocus={() => setSearchOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchOpen(false);
                setQuery('');
                searchInputRef.current?.blur();
              } else if (e.key === 'ArrowDown' && matches.length > 0) {
                e.preventDefault();
                setActiveMatchIndex((prev) => (prev + 1) % matches.length);
              } else if (e.key === 'ArrowUp' && matches.length > 0) {
                e.preventDefault();
                setActiveMatchIndex((prev) => (prev - 1 + matches.length) % matches.length);
              } else if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault();
                focusNode(matches[activeMatchIndex]?.id ?? matches[0].id);
              }
            }}
            aria-label={mode === 'table' ? 'Find a job or dataset' : 'Find a dataset or column'}
          />
          {query ? (
            <button
              type="button"
              className="search-clear"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="Clear search"
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : (
            <kbd className="search-kbd" aria-hidden="true">/</kbd>
          )}
          {searchOpen && query.trim() !== '' && (
            <ul className="results" role="listbox">
              {matches.length === 0 ? (
                <li className="results-empty muted small">No matches for “{query.trim()}”</li>
              ) : (
                matches.map((m, idx) => (
                  <li key={m.id} role="option" aria-selected={idx === activeMatchIndex}>
                    <Button
                      className={`result-item${idx === activeMatchIndex ? ' active' : ''}`}
                      onMouseEnter={() => setActiveMatchIndex(idx)}
                      onClick={() => focusNode(m.id)}
                    >
                      <span className={`kind kind-${m.kind}`}>{m.kind}</span>
                      <span className="r-main">
                        <span className="r-name">
                          {m.title && m.title !== m.name ? m.title : m.name}
                        </span>
                        {m.title && m.title !== m.name && (
                          <span className="r-sub mono">{m.name}</span>
                        )}
                      </span>
                      <span className="r-ns">
                        {m.context}
                        {m.archetype && <span className="r-arch"> · {m.archetype}</span>}
                      </span>
                    </Button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
        <NamespacePicker
          namespaces={availableNamespaces}
          selected={namespaces}
          onChange={changeNamespaces}
          counts={namespaceCounts}
        />
        {activeFilterCount > 0 && (
          <div className="query-chip" title={filterSummary}>
            <ListFilter size={14} aria-hidden="true" />
            <span className="query-chip-label">
              {activeFilterCount} {activeFilterCount === 1 ? 'filter' : 'filters'}
            </span>
            <Link to="/nodes" search={{ filterSet }} className="query-chip-edit">
              Edit
            </Link>
          </div>
        )}
        {isolating && (
          <div className="isolate-chip">
            <GitBranch size={13} aria-hidden="true" />
            <span>Isolated lineage</span>
            <button
              type="button"
              className="isolate-chip-clear"
              onClick={() => updateSearch({ isolate: false })}
              aria-label="Show the full graph"
              title="Show the full graph (I)"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="toolbar-right">
          {graph && !loading && (
            <div className="graph-stats" aria-label="Visible graph summary">
              <span>{graphStats.primary}</span>
              <span className="graph-stats-dot" aria-hidden="true">·</span>
              <span>{graphStats.secondary}</span>
            </div>
          )}
          <div className="toolbar-actions">
            <ToolbarIconButton
              className="toolbar-action"
              label={loading ? 'Refreshing the database' : 'Refresh the database'}
              onClick={refreshDatabase}
              disabled={loading}
            >
              <RefreshCw size={15} className={loading ? 'spin' : undefined} aria-hidden="true" />
            </ToolbarIconButton>
            <ToolbarIconButton
              className="toolbar-action"
              label="Fit view (F)"
              onClick={() => fitView({ padding: 0.18, duration: 300 })}
            >
              <Maximize2 size={15} aria-hidden="true" />
            </ToolbarIconButton>
          </div>
        </div>
      </Toolbar.Root>

      <div className="stage-body">
        <div className="banner-stack">
          {error && (
            <div className="banner error" role="alert">
              Could not load the lineage graph: {error}. Check the Quack server (it starts with `pnpm dev`) and the table and column names in shared/schema.ts.
            </div>
          )}
          {!error && !loading && graph && graph.nodes.length === 0 && (
            <div className="banner">No jobs or datasets found. Check that the database path and tables in shared/schema.ts are correct.</div>
          )}
          {!error && !loading && graph && graph.nodes.length > 0 && scoped.nodes.length === 0 && (
            <div className="banner">
              No nodes match the current namespace filters. Clear them here or edit them in the Nodes view.
            </div>
          )}
          {!error && !loading && mode === 'column' && graph && graph.nodes.length > 0 && scoped.columnEdges.length === 0 && (
            <div className="banner">No column lineage recorded for these datasets. Check the column_lineage table in shared/schema.ts.</div>
          )}
        </div>

        <div className="canvas">
          {loading && !graph && (
            <div className="canvas-loading" role="status" aria-live="polite">
              <RefreshCw size={18} className="spin" aria-hidden="true" />
              <span>Loading lineage graph…</span>
            </div>
          )}
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            minZoom={0.1}
            maxZoom={1.75}
            onNodeClick={onNodeClick}
            onPaneClick={() => select(null)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={22} size={1.25} color="#cbd4d7" />
            <Controls showInteractive={false} showFitView={false} position="bottom-left" />
            {layout === 'namespace' && namespaceColumns.length > 0 && (
              <ViewportPortal>
                {namespaceColumns.map((column, index) => (
                  <div
                    key={column.namespace}
                    className="ns-column-head nopan"
                    style={{
                      transform: `translate(${column.x}px, ${column.y}px)`,
                      width: column.width,
                    }}
                  >
                    <span className="ns-column-title mono" title={column.namespace}>
                      {column.namespace}
                    </span>
                    <div className="ns-column-swap">
                      <button
                        type="button"
                        className="ns-swap nopan"
                        disabled={index === 0}
                        onClick={() => swapColumns(index, -1)}
                        aria-label={`Swap ${column.namespace} column left`}
                        title={
                          index > 0
                            ? `Swap with ${namespaceColumns[index - 1].namespace}`
                            : 'Leftmost column'
                        }
                      >
                        <ChevronLeft size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="ns-swap nopan"
                        disabled={index === namespaceColumns.length - 1}
                        onClick={() => swapColumns(index, 1)}
                        aria-label={`Swap ${column.namespace} column right`}
                        title={
                          index < namespaceColumns.length - 1
                            ? `Swap with ${namespaceColumns[index + 1].namespace}`
                            : 'Rightmost column'
                        }
                      >
                        <ChevronRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </ViewportPortal>
            )}
            {pinnedItems.length > 0 && (
              <Panel position="top-left" className="pinned-panel">
                <PinnedPanel
                  items={pinnedItems}
                  selectedId={selectedId}
                  degree={degree}
                  onDegreeChange={(next) => updateSearch({ degree: next })}
                  direction={direction}
                  onDirectionChange={(next) => updateSearch({ direction: next })}
                  onReveal={focusNode}
                  onUnpin={togglePin}
                  onClearAll={clearAllPins}
                />
              </Panel>
            )}
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) => {
                const role = 'role' in n.data ? n.data.role : undefined;
                if (role === 'selected') return '#142026';
                if (role === 'up') return '#3b5bdb';
                if (role === 'down') return '#c2591a';
                return n.type === 'job' ? '#0f766e' : '#9aa6ab';
              }}
              maskColor="rgba(241, 244, 246, 0.72)"
            />
          </ReactFlow>
          <div className="legend" aria-label="Legend">
            {mode === 'table' ? (
              <>
                <span><i className="swatch ds" /> Dataset</span>
                <span><i className="swatch jb" /> Job</span>
                <span><i className="line view" /> View</span>
                {CRUD_LEGEND.filter((crud) => scoped.edges.some((e) => e.crud === crud)).map((crud) => (
                  <span key={crud}>
                    <i className={`line crud-${crud.toLowerCase()}`} /> {CRUD_LABEL[crud]}
                  </span>
                ))}
              </>
            ) : (
              <>
                <span><i className="line direct" /> Direct</span>
                <span><i className="line indirect" /> Indirect</span>
              </>
            )}
            <span><i className="swatch up" /> Upstream</span>
            <span><i className="swatch down" /> Downstream</span>
          </div>
        </div>

        {selection && (
          <aside className="panel" aria-label="Details">
            <Details
              key={selectedId}
              selection={selection}
              mode={mode}
              graph={scoped}
              nodeById={nodeById}
              upstreamCount={upstream.size}
              downstreamCount={downstream.size}
              isolate={isolate}
              pinnedIds={pinned}
              onTogglePin={togglePin}
              onToggleIsolate={() => updateSearch((prev) => ({ isolate: !prev.isolate }))}
              onSwitchMode={setMode}
              onSelect={focusNode}
              onClose={() => select(null)}
            />
          </aside>
        )}
      </div>
    </main>
  );
}

interface DetailsProps {
  selection: Selection;
  mode: Mode;
  graph: Graph;
  nodeById: Map<string, LineageNode>;
  upstreamCount: number;
  downstreamCount: number;
  isolate: boolean;
  pinnedIds: string[];
  onTogglePin: (id: string) => void;
  onToggleIsolate: () => void;
  onSwitchMode: (mode: Mode) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}

function NodeLink({
  node,
  crud,
  onSelect,
}: {
  node: LineageNode | undefined;
  crud?: Crud | null;
  onSelect: (id: string) => void;
}) {
  if (!node) return null;
  return (
    <Button className="link" onClick={() => onSelect(node.id)} title={`${node.namespace}\n${node.name}`}>
      <span className="link-top">
        <span className="link-title-wrap">
          {node.type === 'job' ? (
            <Workflow size={13} className="link-icon job" aria-hidden="true" />
          ) : (
            <Database size={13} className="link-icon dataset" aria-hidden="true" />
          )}
          {node.title && node.title !== node.name ? (
            <span className="link-title">{node.title}</span>
          ) : (
            <span className="mono link-title">{node.name}</span>
          )}
        </span>
        {crud && <span className={`crud-pill crud-${crud.toLowerCase()}`}>{CRUD_LABEL[crud]}</span>}
      </span>
      {node.title && node.title !== node.name && <span className="mono muted small link-sub">{node.name}</span>}
      <span className="muted small link-sub">{node.namespace}</span>
    </Button>
  );
}

function PinnedPanel({
  items,
  selectedId,
  degree,
  onDegreeChange,
  direction,
  onDirectionChange,
  onReveal,
  onUnpin,
  onClearAll,
}: {
  items: PinnedItem[];
  selectedId: string | null;
  degree: LineageDegree;
  onDegreeChange: (degree: LineageDegree) => void;
  direction: LineageDirection;
  onDirectionChange: (direction: LineageDirection) => void;
  onReveal: (id: string) => void;
  onUnpin: (id: string) => void;
  onClearAll: () => void;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [lastDegree, setLastDegree] = useState<LineageDegree>(degree === 'all' ? '1' : degree);
  const degreeLabelId = useId();
  const collapseLabel = collapsed ? 'Expand pinned card' : 'Collapse pinned card';
  const filterSummary = [
    degree !== 'all' ? `≤${degree} ${degree === '1' ? 'hop' : 'hops'}` : null,
    direction !== 'all' ? direction : null,
  ]
    .filter(Boolean)
    .join(' · ');

  useEffect(() => {
    if (degree !== 'all') setLastDegree(degree);
  }, [degree]);

  const changeDegree = (next: LineageDegree) => {
    if (next !== 'all') setLastDegree(next);
    onDegreeChange(next);
  };

  return (
    <div
      className={`pinned-card${collapsed ? ' collapsed' : ''}`}
      role="region"
      aria-label={`Pinned items (${items.length})`}
    >
      <div className="pinned-head">
        <span className="pinned-label">
          <Pin size={12} aria-hidden="true" />
          Pinned
          <span className="pinned-count">{items.length}</span>
          {collapsed && filterSummary && <span className="pinned-scope-pill">{filterSummary}</span>}
        </span>
        <div className="pinned-head-actions">
          {items.length > 1 && (
            <Button
              className="btn-text small"
              onClick={onClearAll}
              title="Unpin all items"
            >
              Clear
            </Button>
          )}
          <Button
            className="icon-btn"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapseLabel}
            aria-expanded={!collapsed}
            title={collapseLabel}
          >
            {collapsed ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronUp size={15} aria-hidden="true" />}
          </Button>
        </div>
      </div>
      <ul className="pinned-list">
        {items.map((item) => {
          if (item.kind === 'column') {
            const { dataset, field } = item;
            const revealLabel = selectedId === item.key ? 'Center in graph' : 'Bring into view';
            return (
              <li key={item.key} className="pinned-item">
                <div className="pinned-item-main">
                  {!collapsed && (
                    <div className="pinned-badges">
                      <span className="kind kind-column">column</span>
                      {field.type && <span className="mono muted small">{field.type}</span>}
                    </div>
                  )}
                  <button
                    type="button"
                    className="pinned-name-btn mono"
                    onClick={() => onReveal(item.key)}
                    title={`${dataset.name}.${field.name}`}
                  >
                    {field.name}
                  </button>
                  {!collapsed && (
                    <div className="pinned-sub mono muted small" title={dataset.name}>
                      {dataset.title && dataset.title !== dataset.name
                        ? `${dataset.title} · ${dataset.name}`
                        : dataset.name}
                    </div>
                  )}
                  {!collapsed && <div className="pinned-sub muted small">{dataset.namespace}</div>}
                  {!collapsed && field.description && <p className="pinned-desc">{field.description}</p>}
                </div>
                <div className="pinned-item-actions">
                  <Button
                    className="icon-btn"
                    onClick={() => onReveal(item.key)}
                    aria-label={`${revealLabel}: ${dataset.name}.${field.name}`}
                    title={revealLabel}
                  >
                    <LocateFixed size={15} aria-hidden="true" />
                  </Button>
                  <Button
                    className="icon-btn"
                    onClick={() => onUnpin(item.key)}
                    aria-label={`Unpin ${dataset.name}.${field.name}`}
                    title="Unpin column"
                  >
                    <PinOff size={15} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          }
          const node = item.node;
          const title = node.title ?? node.name;
          const revealLabel = selectedId === item.key ? 'Center in graph' : 'Bring into view';
          return (
            <li key={item.key} className="pinned-item">
              <div className="pinned-item-main">
                {!collapsed && (
                  <div className="pinned-badges">
                    <span className={`kind kind-${node.type}`}>{node.type}</span>
                    {node.archetype && <span className="archetype-badge static">{node.archetype}</span>}
                  </div>
                )}
                <button
                  type="button"
                  className="pinned-name-btn mono"
                  onClick={() => onReveal(item.key)}
                  title={node.name}
                >
                  {title}
                </button>
                {!collapsed && node.title && node.title !== node.name && (
                  <div className="pinned-sub mono muted small">{node.name}</div>
                )}
                {!collapsed && <div className="pinned-sub muted small">{node.namespace}</div>}
                {!collapsed && node.description && <p className="pinned-desc">{node.description}</p>}
              </div>
              <div className="pinned-item-actions">
                <Button
                  className="icon-btn"
                  onClick={() => onReveal(item.key)}
                  aria-label={`${revealLabel}: ${title}`}
                  title={revealLabel}
                >
                  <LocateFixed size={15} aria-hidden="true" />
                </Button>
                <Button
                  className="icon-btn"
                  onClick={() => onUnpin(item.key)}
                  aria-label={`Unpin ${title}`}
                  title="Unpin node"
                >
                  <PinOff size={15} aria-hidden="true" />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {!collapsed && (
        <>
          <div className="pinned-degree">
            <span id={degreeLabelId}>Degree</span>
            <div className="pinned-degree-controls">
              <Select.Root
                value={degree === 'all' ? lastDegree : degree}
                disabled={degree === 'all'}
                onValueChange={(value) => changeDegree(value as LineageDegree)}
              >
                <Select.Trigger
                  className="select-trigger compact"
                  aria-labelledby={degreeLabelId}
                  title="Number of hops shown around each pinned item"
                >
                  <Select.Value />
                  <Select.Icon className="select-icon">
                    <ChevronDown size={13} aria-hidden="true" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Positioner className="popup-positioner" sideOffset={6} alignItemWithTrigger={false}>
                    <Select.Popup className="select-popup popup">
                      <Select.List>
                        {(['1', '2', '3', '4'] as const).map((d) => (
                          <Select.Item key={d} value={d} className="select-item">
                            <Select.ItemIndicator className="select-check">
                              <Check size={13} strokeWidth={3} aria-hidden="true" />
                            </Select.ItemIndicator>
                            <Select.ItemText>{d}</Select.ItemText>
                          </Select.Item>
                        ))}
                      </Select.List>
                    </Select.Popup>
                  </Select.Positioner>
                </Select.Portal>
              </Select.Root>
              <label className="pinned-degree-all" title="Do not limit the displayed nodes by degree">
                <Checkbox.Root
                  className="checkbox"
                  checked={degree === 'all'}
                  onCheckedChange={(checked) => changeDegree(checked ? 'all' : lastDegree)}
                >
                  <Checkbox.Indicator className="checkbox-indicator" keepMounted>
                    <Check size={12} strokeWidth={3} aria-hidden="true" />
                  </Checkbox.Indicator>
                </Checkbox.Root>
                All
              </label>
            </div>
          </div>
          <div className="pinned-filter">
            <span>Show</span>
            <ToggleGroup
              className="segmented compact"
              aria-label="Direction from the pinned items"
              value={[direction]}
              onValueChange={(values) => {
                const next = values[0] as LineageDirection | undefined;
                if (next) onDirectionChange(next);
              }}
            >
              {DIRECTION_OPTIONS.map(({ value, label, title }) => (
                <Toggle key={value} value={value} className="segment" aria-label={title} title={title}>
                  {label}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <p className="pinned-hint">Ctrl/⌘-click any node or column to pin</p>
        </>
      )}
    </div>
  );
}

function Details(props: DetailsProps) {
  const {
    selection,
    mode,
    graph,
    nodeById,
    upstreamCount,
    downstreamCount,
    isolate,
    pinnedIds,
    onTogglePin,
    onToggleIsolate,
    onSwitchMode,
    onSelect,
    onClose,
  } = props;
  const toast = Toast.useToastManager();
  const [colFilter, setColFilter] = useState('');
  const isColumn = selection.kind === 'column';
  const kind = isColumn ? 'column' : selection.node.type;
  const heading = isColumn ? selection.field.name : selection.node.title ?? selection.node.name;
  const copyTarget = isColumn ? `${selection.dataset.name}.${selection.field.name}` : selection.node.name;
  const unit = mode === 'column' ? ' columns' : '';
  const pinId = isColumn ? colKey(selection.dataset.id, selection.field.name) : selection.node.id;
  const isPinned = pinnedIds.includes(pinId);
  const pinLabel = isColumn ? 'column' : 'node';

  const copyIdentifier = async () => {
    try {
      await navigator.clipboard.writeText(copyTarget);
      toast.add({ type: 'success', title: 'Copied identifier', description: copyTarget });
    } catch {
      toast.add({ type: 'error', title: 'Copy failed', description: 'The clipboard is not available.' });
    }
  };

  const viewOfEdges = !isColumn && selection.node.type === 'dataset'
    ? graph.edges.filter((e) => e.target === selection.node.id && e.kind === 'view')
    : [];
  const viewEdges = !isColumn && selection.node.type === 'dataset'
    ? graph.edges.filter((e) => e.source === selection.node.id && e.kind === 'view')
    : [];
  const filteredFields = useMemo(() => {
    if (isColumn || selection.node.type !== 'dataset') return [];
    const term = colFilter.trim().toLowerCase();
    if (!term) return selection.node.fields;
    return selection.node.fields.filter(
      (f) =>
        f.name.toLowerCase().includes(term) ||
        (f.type ?? '').toLowerCase().includes(term) ||
        (f.description ?? '').toLowerCase().includes(term),
    );
  }, [isColumn, selection, colFilter]);

  return (
    <div className="details">
      <div className="details-head">
        <div className="details-badges">
          <span className={`kind kind-${kind}`}>{kind}</span>
          {!isColumn && selection.node.archetype && (
            <span className="archetype-badge static">{selection.node.archetype}</span>
          )}
        </div>
        <div className="details-head-actions">
          <Toggle
            className="btn small pin-toggle"
            pressed={isPinned}
            onPressedChange={() => onTogglePin(pinId)}
            aria-label={isPinned ? `Unpin ${pinLabel}` : `Pin ${pinLabel} to the viewport`}
            title={isPinned ? `Unpin this ${pinLabel} (P)` : `Pin this ${pinLabel} to the viewport (P)`}
          >
            <Pin size={14} aria-hidden="true" />
          </Toggle>
          <Button className="icon-btn" onClick={onClose} aria-label="Close details (Esc)" title="Close details (Esc)">
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="details-title-row">
        <h2 className="mono">
          {heading}
          {isColumn && selection.field.required && <RequiredMark />}
        </h2>
        <Button
          className="icon-btn details-copy-name"
          onClick={copyIdentifier}
          aria-label={`Copy ${copyTarget}`}
          title={`Copy "${copyTarget}"`}
        >
          <Copy size={13} aria-hidden="true" />
        </Button>
      </div>
      {isColumn ? (
        <p className="details-subtitle muted">
          <Button className="link inline" onClick={() => onSelect(selection.dataset.id)}>
            <span className="mono">{selection.dataset.name}</span>
          </Button>
          {selection.field.type && <span className="type-pill mono">{selection.field.type}</span>}
        </p>
      ) : (
        <>
          <p className="details-subtitle mono muted">
            {selection.node.title && selection.node.title !== selection.node.name
              ? `${selection.node.name} · `
              : ''}
            {selection.node.namespace}
          </p>
          {selection.node.description && <p className="details-desc">{selection.node.description}</p>}
        </>
      )}
      {isColumn && selection.field.description && <p className="details-desc">{selection.field.description}</p>}

      <dl className="stats">
        <div className="stat-card stat-up">
          <dt>Upstream{unit}</dt>
          <dd>{upstreamCount}</dd>
        </div>
        <div className="stat-card stat-down">
          <dt>Downstream{unit}</dt>
          <dd>{downstreamCount}</dd>
        </div>
      </dl>

      <div className="details-cta">
        <Button
          className={`btn wide${isolate ? ' on' : ''}`}
          onClick={onToggleIsolate}
          title={isolate ? 'Show the full graph (I)' : 'Show only connected nodes (I)'}
        >
          <ListFilter size={15} aria-hidden="true" />
          {isolate ? 'Show the full graph' : 'Show only this lineage'}
        </Button>
        {!isColumn && selection.node.type === 'dataset' && mode === 'table' && selection.node.fields.length > 0 && (
          <Button
            className="btn wide subtle"
            onClick={() => onSwitchMode('column')}
            title="Inspect column-level lineage (2)"
          >
            <Columns3 size={15} aria-hidden="true" />
            Explore {selection.node.fields.length} columns
          </Button>
        )}
      </div>

      {isColumn ? (
        <ColumnDetails dataset={selection.dataset} field={selection.field} graph={graph} nodeById={nodeById} onSelect={onSelect} />
      ) : selection.node.type === 'job' ? (
        <>
          <NodeList
            title="Reads"
            entries={graph.edges
              .filter((e) => e.target === selection.node.id && e.kind === 'io')
              .map((e) => ({ id: e.source, crud: null }))}
            nodeById={nodeById}
            onSelect={onSelect}
          />
          <NodeList
            title="Writes"
            entries={graph.edges
              .filter((e) => e.source === selection.node.id && e.kind === 'io')
              .map((e) => ({ id: e.target, crud: e.crud }))}
            nodeById={nodeById}
            onSelect={onSelect}
          />
        </>
      ) : (
        <>
          <NodeList
            title="Written by"
            entries={graph.edges
              .filter((e) => e.target === selection.node.id && e.kind === 'io')
              .map((e) => ({ id: e.source, crud: e.crud }))}
            nodeById={nodeById}
            onSelect={onSelect}
          />
          {viewOfEdges.length > 0 && (
            <NodeList
              title="View of"
              entries={viewOfEdges.map((e) => ({ id: e.source, crud: null }))}
              nodeById={nodeById}
              onSelect={onSelect}
            />
          )}
          <NodeList
            title="Read by"
            entries={graph.edges
              .filter((e) => e.source === selection.node.id && e.kind === 'io')
              .map((e) => ({ id: e.target, crud: null }))}
            nodeById={nodeById}
            onSelect={onSelect}
          />
          {viewEdges.length > 0 && (
            <NodeList
              title="Views"
              entries={viewEdges.map((e) => ({ id: e.target, crud: null }))}
              nodeById={nodeById}
              onSelect={onSelect}
            />
          )}
          <Section
            title="Columns"
            count={selection.node.fields.length}
            copy={{
              headers: ['Name', 'Type', 'Description'],
              rows: selection.node.fields.map((field) => [field.name, field.type ?? '', field.description ?? '']),
            }}
          >
            {selection.node.fields.length > 5 && (
              <div className="details-col-filter">
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  value={colFilter}
                  onChange={(e) => setColFilter(e.target.value)}
                  placeholder="Filter columns…"
                  aria-label="Filter columns"
                />
              </div>
            )}
            {selection.node.fields.length === 0 ? (
              <p className="muted small">No column metadata.</p>
            ) : filteredFields.length === 0 ? (
              <p className="muted small">No matching columns.</p>
            ) : (
              <ul className="items">
                {filteredFields.map((f) => (
                  <li key={f.name}>
                    {mode === 'column' ? (
                      <Button className="link" onClick={() => onSelect(colKey(selection.node.id, f.name))}>
                        <span className="item-row full">
                          <span className="field-name-wrap">
                            <span className="mono">{f.name}</span>
                            {f.required && <RequiredMark />}
                          </span>
                          {f.type && <span className="type-pill mono">{f.type}</span>}
                        </span>
                        {f.description && <span className="muted small field-desc">{f.description}</span>}
                      </Button>
                    ) : (
                      <div className="field-item-static">
                        <div className="item-row">
                          <span className="field-name-wrap">
                            <span className="mono">{f.name}</span>
                            {f.required && <RequiredMark />}
                          </span>
                          {f.type && <span className="type-pill mono">{f.type}</span>}
                        </div>
                        {f.description && <div className="muted small field-desc">{f.description}</div>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

function CopyButton({ label, table }: { label: string; table: TableData }) {
  const toast = Toast.useToastManager();
  const empty = table.rows.length === 0;

  const copy = async () => {
    try {
      await copyTableToClipboard(table);
      toast.add({
        type: 'success',
        title: `${label} copied`,
        description: `${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'} copied as a table.`,
      });
    } catch {
      toast.add({
        type: 'error',
        title: 'Copy failed',
        description: 'The clipboard is not available in this browser.',
      });
    }
  };

  return (
    <Button
      className="icon-btn section-copy"
      onClick={copy}
      disabled={empty}
      aria-label={`Copy ${label} as a table`}
      title={empty ? `Nothing to copy in ${label}` : `Copy ${label} as a table`}
    >
      <Copy size={15} aria-hidden="true" />
    </Button>
  );
}

function Section({
  title,
  count,
  copy,
  children,
}: {
  title: string;
  count?: number;
  copy?: TableData;
  children: ReactNode;
}) {
  return (
    <section className="details-section">
      <div className="section-head">
        <h3 className="section-title">
          {title}
          {count !== undefined && <span className="section-count">{count}</span>}
        </h3>
        {copy && <CopyButton label={title} table={copy} />}
      </div>
      {children}
    </section>
  );
}

function NodeList({
  title,
  entries,
  nodeById,
  onSelect,
}: {
  title: string;
  entries: { id: string; crud: Crud | null }[];
  nodeById: Map<string, LineageNode>;
  onSelect: (id: string) => void;
}) {
  const resolved = entries
    .map((entry) => ({ ...entry, node: nodeById.get(entry.id) }))
    .filter((entry): entry is { id: string; crud: Crud | null; node: LineageNode } => entry.node != null);
  const table: TableData = {
    headers: ['Type', 'Name', 'Title', 'Namespace'],
    rows: resolved.map(({ node }) => [node.type, node.name, node.title ?? '', node.namespace]),
  };
  return (
    <Section title={title} count={resolved.length} copy={table}>
      {resolved.length === 0 ? (
        <p className="muted small">None recorded.</p>
      ) : (
        <ul className="items">
          {resolved.map(({ id, crud, node }) => (
            <li key={`${id}-${crud ?? ''}`}>
              <NodeLink node={node} crud={crud} onSelect={onSelect} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function ColumnDetails({ dataset, field, graph, nodeById, onSelect }: { dataset: DatasetNode; field: DatasetField; graph: Graph; nodeById: Map<string, LineageNode>; onSelect: (id: string) => void }) {
  const inbound = graph.columnEdges.filter((e) => e.target === dataset.id && e.targetField === field.name);
  const outbound = graph.columnEdges.filter((e) => e.source === dataset.id && e.sourceField === field.name);
  const list = (title: string, edges: ColumnEdge[], side: 'source' | 'target') => {
    const table: TableData = {
      headers: ['Field', 'Dataset', 'Namespace', 'Transformation', 'Job', 'Description'],
      rows: edges.map((e) => {
        const ds = nodeById.get(e[side]);
        const f = side === 'source' ? e.sourceField : e.targetField;
        const job = e.job ? nodeById.get(e.job) : undefined;
        return [f, ds?.name ?? '', ds?.namespace ?? '', transformationLabel(e), job?.name ?? '', e.description ?? ''];
      }),
    };
    return (
      <Section title={title} count={edges.length} copy={table}>
        {edges.length === 0 ? (
          <p className="muted small">None recorded.</p>
        ) : (
          <ul className="items">
            {edges.map((e) => {
              const ds = nodeById.get(e[side]);
              const f = side === 'source' ? e.sourceField : e.targetField;
              const job = e.job ? nodeById.get(e.job) : undefined;
              return (
                <li key={e.id}>
                  <Button className="link" onClick={() => onSelect(colKey(e[side], f))}>
                    <span className="mono">{f}</span>
                    <span className="muted small mono">{ds?.name}</span>
                  </Button>
                  <div className="item-meta">
                    <span className={`badge-t${isIndirect(e) ? ' indirect' : ''}`}>{transformationLabel(e)}</span>
                    {job && (
                      <span className="muted small" title={job.description ?? undefined}>
                        via {job.name}
                      </span>
                    )}
                  </div>
                  {e.description && <div className="muted small edge-description">{e.description}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    );
  };
  return (
    <>
      {list('Derived from', inbound, 'source')}
      {list('Feeds', outbound, 'target')}
    </>
  );
}

function ToastViewport() {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Viewport className="toast-viewport">
      {toasts.map((toast) => (
        <Toast.Root key={toast.id} toast={toast} className="toast">
          <Toast.Content className="toast-content">
            <Toast.Title className="toast-title" />
            <Toast.Description className="toast-description" />
            <Toast.Close className="toast-close" aria-label="Dismiss notification">
              <X size={14} aria-hidden="true" />
            </Toast.Close>
          </Toast.Content>
        </Toast.Root>
      ))}
    </Toast.Viewport>
  );
}

export default function App() {
  return (
    <Toast.Provider>
      <Toast.Portal>
        <ToastViewport />
      </Toast.Portal>
      <ReactFlowProvider>
        <Explorer />
      </ReactFlowProvider>
    </Toast.Provider>
  );
}
