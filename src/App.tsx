import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  Panel,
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
  ChevronUp,
  Columns3,
  Copy,
  ListFilter,
  LocateFixed,
  Maximize2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Table2,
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
import { adjacency, layoutNodes, tableHeight, traverse, NODE_W, NODE_H, TABLE_W } from './layout.ts';
import { inHandle, nodeTypes, outHandle, type LineageFlowNode, type Role, type TableFlowNode } from './nodes.tsx';
import NamespacePicker from './NamespacePicker.tsx';

const EDGE_IDLE = '#9aa6a9';
const EDGE_ACTIVE = '#0d6b62';
const EDGE_VIEW = '#8b6bb8';
const EDGE_VIEW_ACTIVE = '#5b3d8f';

// Output edges carry the job_output.crud marker: create, update, or delete.
const EDGE_CRUD: Record<Crud, { idle: string; active: string }> = {
  C: { idle: '#2e7d4f', active: '#1d5c37' },
  U: { idle: '#b7791f', active: '#8a5a12' },
  D: { idle: '#b3382c', active: '#7f241b' },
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

type SearchMatch = { id: string; kind: 'job' | 'dataset' | 'column'; name: string; context: string };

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
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
    style: {
      stroke: color,
      strokeWidth: active ? 2 : 1.25,
      strokeDasharray: dashed || view ? '5 4' : undefined,
      opacity: hasSelection && !active ? 0.18 : 1,
    },
  };
}

function Explorer() {
  const { setCenter, fitView } = useReactFlow();
  const { mode, degree, direction, selected, pinned, isolate, filterSet } = useSearch({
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

  const positioned = useMemo<Node[]>(() => {
    if (mode === 'table') {
      return layoutNodes(
        tableVisible.nodes.map((n) => ({ id: n.id, type: n.type, data: { ...n } }) as LineageFlowNode),
        tableVisible.edges,
      );
    }
    return layoutNodes(
      columnVisible.datasets.map(
        (d) => ({ id: d.id, type: 'table', data: { ...d, fieldRoles: {}, fieldPinned: {} } }) as TableFlowNode,
      ),
      datasetLinks,
      (n) => ({ width: TABLE_W, height: tableHeight(n.data.fields.length) }),
    );
  }, [mode, tableVisible, columnVisible, datasetLinks]);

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
      if (hit(n.name, n.namespace, n.title ?? '', n.description ?? '', n.archetype ?? '')) out.push({ id: n.id, kind: n.type, name: n.name, context: n.namespace });
    }
    if (mode === 'column') {
      for (const d of datasets) {
        for (const f of d.fields) {
          if (hit(f.name)) out.push({ id: colKey(d.id, f.name), kind: 'column', name: f.name, context: d.name });
        }
      }
    }
    return out.slice(0, 8);
  }, [query, scoped, datasets, mode]);

  const focusNode = (id: string) => {
    setQuery('');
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
          <Toggle value="table" className="segment" aria-label="Table lineage" title="Table lineage">
            <Table2 size={15} aria-hidden="true" />
            Table
          </Toggle>
          <Toggle value="column" className="segment" aria-label="Column lineage" title="Column lineage">
            <Columns3 size={15} aria-hidden="true" />
            Column
          </Toggle>
        </ToggleGroup>
        <div className="search">
          <Search size={15} className="search-icon" aria-hidden="true" />
          <Toolbar.Input
            type="search"
            placeholder={mode === 'table' ? 'Find a job or dataset' : 'Find a dataset or column'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={mode === 'table' ? 'Find a job or dataset' : 'Find a dataset or column'}
          />
          {matches.length > 0 && (
            <ul className="results">
              {matches.map((m) => (
                <li key={m.id}>
                  <Button className="result-item" onClick={() => focusNode(m.id)}>
                    <span className={`kind kind-${m.kind}`}>{m.kind}</span>
                    <span className="r-name">{m.name}</span>
                    <span className="r-ns">{m.context}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <NamespacePicker
          namespaces={availableNamespaces}
          selected={namespaces}
          onChange={changeNamespaces}
        />
        {activeFilterCount > 0 && (
          <div className="query-chip" title={filterSummary}>
            <ListFilter size={15} aria-hidden="true" />
            <span className="query-chip-label">
              {activeFilterCount} {activeFilterCount === 1 ? 'filter' : 'filters'}
            </span>
            <Link to="/nodes" search={{ filterSet }} className="query-chip-edit">
              Edit
            </Link>
          </div>
        )}
        <div className="toolbar-actions">
          <ToolbarIconButton
            className="toolbar-action"
            label={loading ? 'Refreshing the database' : 'Refresh the database'}
            onClick={refreshDatabase}
            disabled={loading}
          >
            <RefreshCw size={17} className={loading ? 'spin' : undefined} aria-hidden="true" />
          </ToolbarIconButton>
          <ToolbarIconButton
            className="toolbar-action"
            label="Fit view"
            onClick={() => fitView({ padding: 0.2, duration: 300 })}
          >
            <Maximize2 size={17} aria-hidden="true" />
          </ToolbarIconButton>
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
            <Background gap={24} size={1} color="#d6dcdc" />
            <Controls showInteractive={false} showFitView={false} />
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
                />
              </Panel>
            )}
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) => (n.type === 'job' ? '#0d6b62' : '#b9c3c4')}
              maskColor="rgba(243,245,244,0.7)"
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
          <aside className="panel">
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
  onSelect: (id: string) => void;
  onClose: () => void;
}

function NodeLink({ node, onSelect }: { node: LineageNode | undefined; onSelect: (id: string) => void }) {
  if (!node) return null;
  return (
    <Button className="link" onClick={() => onSelect(node.id)} title={`${node.namespace}\n${node.name}`}>
      {node.title && node.title !== node.name ? (
        <>
          <span>{node.title}</span>
          <span className="mono muted small">{node.name}</span>
        </>
      ) : (
        <span className="mono">{node.name}</span>
      )}
      <span className="muted small">{node.namespace}</span>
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
}: {
  items: PinnedItem[];
  selectedId: string | null;
  degree: LineageDegree;
  onDegreeChange: (degree: LineageDegree) => void;
  direction: LineageDirection;
  onDirectionChange: (direction: LineageDirection) => void;
  onReveal: (id: string) => void;
  onUnpin: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [lastDegree, setLastDegree] = useState<LineageDegree>(degree === 'all' ? '1' : degree);
  const degreeLabelId = useId();
  const collapseLabel = collapsed ? 'Expand pinned card' : 'Collapse pinned card';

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
          <Pin size={13} aria-hidden="true" />
          Pinned{items.length > 1 ? ` (${items.length})` : ''}
        </span>
        <div className="pinned-head-actions">
          <Button
            className="icon-btn"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapseLabel}
            aria-expanded={!collapsed}
            title={collapseLabel}
          >
            {collapsed ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}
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
                  <div className="pinned-name mono" title={field.name}>
                    {field.name}
                  </div>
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
                <div className="pinned-name mono" title={node.name}>
                  {title}
                </div>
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
    onSelect,
    onClose,
  } = props;
  const isColumn = selection.kind === 'column';
  const kind = isColumn ? 'column' : selection.node.type;
  const heading = isColumn ? selection.field.name : selection.node.title ?? selection.node.name;
  const unit = mode === 'column' ? ' columns' : '';
  const pinId = isColumn ? colKey(selection.dataset.id, selection.field.name) : selection.node.id;
  const isPinned = pinnedIds.includes(pinId);
  const pinLabel = isColumn ? 'column' : 'node';

  return (
    <div className="details">
      <div className="details-head">
        <span className={`kind kind-${kind}`}>{kind}</span>
        <div className="details-head-actions">
          <Toggle
            className="btn small pin-toggle"
            pressed={isPinned}
            onPressedChange={() => onTogglePin(pinId)}
            aria-label={isPinned ? `Unpin ${pinLabel}` : `Pin ${pinLabel} to the viewport`}
            title={isPinned ? `Unpin this ${pinLabel} from the viewport` : `Pin this ${pinLabel} to the viewport`}
          >
            <Pin size={15} aria-hidden="true" />
          </Toggle>
          {!isColumn && selection.node.archetype && (
            <span className="archetype-badge static">{selection.node.archetype}</span>
          )}
          <Button className="icon-btn" onClick={onClose} aria-label="Close details" title="Close details">
            <X size={17} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <h2 className="mono">
        {heading}
        {isColumn && selection.field.required && <RequiredMark />}
      </h2>
      {isColumn ? (
        <p className="muted">
          <Button className="link inline" onClick={() => onSelect(selection.dataset.id)}>
            <span className="mono">{selection.dataset.name}</span>
          </Button>
          {selection.field.type && <span className="mono"> · {selection.field.type}</span>}
        </p>
      ) : (
        <>
          <p className="mono muted">
            {selection.node.title && selection.node.title !== selection.node.name
              ? `${selection.node.name} · `
              : ''}
            {selection.node.namespace}
          </p>
          {selection.node.description && <p>{selection.node.description}</p>}
        </>
      )}
      {isColumn && selection.field.description && <p>{selection.field.description}</p>}

      <dl className="stats">
        <div>
          <dt>Upstream{unit}</dt>
          <dd>{upstreamCount}</dd>
        </div>
        <div>
          <dt>Downstream{unit}</dt>
          <dd>{downstreamCount}</dd>
        </div>
      </dl>

      <Button className={`btn wide${isolate ? ' on' : ''}`} onClick={onToggleIsolate}>
        <ListFilter size={15} aria-hidden="true" />
        {isolate ? 'Show the full graph' : 'Show only this lineage'}
      </Button>

      {isColumn ? (
        <ColumnDetails dataset={selection.dataset} field={selection.field} graph={graph} nodeById={nodeById} onSelect={onSelect} />
      ) : selection.node.type === 'job' ? (
        <>
          <NodeList title="Reads" ids={graph.edges.filter((e) => e.target === selection.node.id && e.kind === 'io').map((e) => e.source)} nodeById={nodeById} onSelect={onSelect} />
          <NodeList title="Writes" ids={graph.edges.filter((e) => e.source === selection.node.id && e.kind === 'io').map((e) => e.target)} nodeById={nodeById} onSelect={onSelect} />
        </>
      ) : (
        <>
          <NodeList title="Written by" ids={graph.edges.filter((e) => e.target === selection.node.id && e.kind === 'io').map((e) => e.source)} nodeById={nodeById} onSelect={onSelect} />
          <NodeList title="View of" ids={graph.edges.filter((e) => e.target === selection.node.id && e.kind === 'view').map((e) => e.source)} nodeById={nodeById} onSelect={onSelect} />
          <NodeList title="Read by" ids={graph.edges.filter((e) => e.source === selection.node.id && e.kind === 'io').map((e) => e.target)} nodeById={nodeById} onSelect={onSelect} />
          <NodeList title="Views" ids={graph.edges.filter((e) => e.source === selection.node.id && e.kind === 'view').map((e) => e.target)} nodeById={nodeById} onSelect={onSelect} />
          <section>
            <div className="section-head">
              <h3>Columns</h3>
              <CopyButton
                label="Columns"
                table={{
                  headers: ['Name', 'Type', 'Description'],
                  rows: selection.node.fields.map((field) => [field.name, field.type ?? '', field.description ?? '']),
                }}
              />
            </div>
            {selection.node.fields.length === 0 ? (
              <p className="muted">No column metadata.</p>
            ) : (
              <ul className="items">
                {selection.node.fields.map((f) => (
                  <li key={f.name}>
                    {mode === 'column' ? (
                      <Button className="link" onClick={() => onSelect(colKey(selection.node.id, f.name))}>
                        <span className="field-name-wrap">
                          <span className="mono">{f.name}</span>
                          {f.required && <RequiredMark />}
                        </span>
                        {f.type && <span className="muted small mono">{f.type}</span>}
                      </Button>
                    ) : (
                      <div className="item-row">
                        <span className="field-name-wrap">
                          <span className="mono">{f.name}</span>
                          {f.required && <RequiredMark />}
                        </span>
                        {f.type && <span className="muted small mono">{f.type}</span>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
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

function Section({ title, copy, children }: { title: string; copy?: TableData; children: ReactNode }) {
  return (
    <section>
      <div className="section-head">
        <h3>{title}</h3>
        {copy && <CopyButton label={title} table={copy} />}
      </div>
      {children}
    </section>
  );
}

function NodeList({ title, ids, nodeById, onSelect }: { title: string; ids: string[]; nodeById: Map<string, LineageNode>; onSelect: (id: string) => void }) {
  const nodes = ids.map((id) => nodeById.get(id)).filter((node): node is LineageNode => node != null);
  const table: TableData = {
    headers: ['Type', 'Name', 'Title', 'Namespace'],
    rows: nodes.map((node) => [node.type, node.name, node.title ?? '', node.namespace]),
  };
  return (
    <Section title={title} copy={table}>
      {ids.length === 0 ? (
        <p className="muted">None recorded.</p>
      ) : (
        <ul className="items">
          {ids.map((id) => (
            <li key={id}>
              <NodeLink node={nodeById.get(id)} onSelect={onSelect} />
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
      <Section title={title} copy={table}>
        {edges.length === 0 ? (
          <p className="muted">None recorded.</p>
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
