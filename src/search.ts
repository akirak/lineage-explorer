import type { SearchSchemaInput } from '@tanstack/react-router';

export type Mode = 'table' | 'column';

/** Graph layout: the default dagre flow or one vertical column per namespace. */
export type GraphLayout = 'auto' | 'namespace';

/** Maximum lineage depth shown around the pinned nodes; 'all' disables the limit. */
export type LineageDegree = 'all' | '1' | '2' | '3' | '4';

/** Which side of the pinned nodes the degree filter covers. */
export type LineageDirection = 'all' | 'upstream' | 'downstream';

/** UI state kept in the URL query string so a view can be shared or reloaded. */
export type ExplorerSearch = {
  mode: Mode;
  /** Maximum number of upstream/downstream hops to show around each pinned node. */
  degree: LineageDegree;
  /** Restrict each pinned node's visible lineage to upstream or downstream nodes. */
  direction: LineageDirection;
  /** Selected node id, or a column key (`<datasetId>\u0001<field>`); empty when nothing is selected. */
  selected: string;
  /** Node ids or column keys pinned to the graph viewport; empty when nothing is pinned. */
  pinned: string[];
  isolate: boolean;
  /** ID of the locally saved filter set that supplies the namespaces and filters. */
  filterSet: string;
  /** Graph layout mode; namespace layout stacks each namespace's nodes vertically. */
  layout: GraphLayout;
  /** Namespace column order for the namespace layout; empty means alphabetical. */
  columns: string[];
};

/** Navigation may omit any field; defaults fill the gaps. */
export type ExplorerSearchInput = Partial<ExplorerSearch> & SearchSchemaInput;

export const defaultSearch: ExplorerSearch = {
  mode: 'table',
  degree: 'all',
  direction: 'all',
  selected: '',
  pinned: [],
  isolate: false,
  filterSet: '',
  layout: 'auto',
  columns: [],
};

function parseStringList(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : raw != null ? [raw] : [];
  // Older links stored a single value as a plain string, so accept both forms.
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && value !== ''))];
}

export function parseSearch(search: ExplorerSearchInput): ExplorerSearch {
  const degree = search.degree;
  const direction = search.direction;
  return {
    mode: search.mode === 'column' ? 'column' : 'table',
    degree: degree === '1' || degree === '2' || degree === '3' || degree === '4' ? degree : 'all',
    direction: direction === 'upstream' || direction === 'downstream' ? direction : 'all',
    selected: typeof search.selected === 'string' ? search.selected : '',
    pinned: parseStringList(search.pinned),
    isolate: search.isolate === true || String(search.isolate) === 'true',
    filterSet: typeof search.filterSet === 'string' ? search.filterSet : '',
    layout: search.layout === 'namespace' ? 'namespace' : 'auto',
    columns: parseStringList(search.columns),
  };
}

export type NodeTypeFilter = 'all' | 'job' | 'dataset';

/** Filters for the node table, also kept in the URL so a filtered list can be shared. */
export type NodesSearch = {
  q: string;
  type: NodeTypeFilter;
  archetype: string;
  /** ID of the locally saved filter set that supplies the namespaces and filters. */
  filterSet: string;
};

export type NodesSearchInput = Partial<NodesSearch> & SearchSchemaInput;

export const defaultNodesSearch: NodesSearch = {
  q: '',
  type: 'all',
  archetype: 'all',
  filterSet: '',
};

export function parseNodesSearch(search: NodesSearchInput): NodesSearch {
  const type = search.type;
  return {
    q: typeof search.q === 'string' ? search.q : '',
    type: type === 'job' || type === 'dataset' ? type : 'all',
    archetype: typeof search.archetype === 'string' && search.archetype ? search.archetype : 'all',
    filterSet: typeof search.filterSet === 'string' ? search.filterSet : '',
  };
}
