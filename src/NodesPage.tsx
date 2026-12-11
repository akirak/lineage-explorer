import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Accordion } from '@base-ui-components/react/accordion';
import { Button } from '@base-ui-components/react/button';
import { Checkbox } from '@base-ui-components/react/checkbox';
import { Field } from '@base-ui-components/react/field';
import { Input } from '@base-ui-components/react/input';
import { Tabs } from '@base-ui-components/react/tabs';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  Database,
  ListFilter,
  Minus,
  Pin,
  Plus,
  Search,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import type { LineageNode, SkippedNode } from '../shared/types.ts';
import {
  FILTER_FIELD_OPTIONS,
  FILTER_OPERATOR_OPTIONS,
  countFilters,
  filterNeedsValue,
  filtersSignature,
  hasActiveFilters,
  namespaceSelectionSignature,
  nodeMatchesFilters,
  type FilterField,
  type FilterOperator,
  type NamespaceFilterGroup,
  type NodeFilter,
} from './filters.ts';
import { createFilterSet, updateFilterSet, useFilterSets } from './filterStore.ts';
import FilterSelect from './FilterSelect.tsx';
import NamespacePicker from './NamespacePicker.tsx';
import type { NodesSearch } from './search.ts';
import { useGraph } from './useGraph.ts';

interface QueryEditorProps {
  /** Every namespace in the graph, used to populate the selection menu. */
  namespaces: string[];
  /** Entry namespaces for the editor; an empty list means all namespaces. */
  selectedNamespaces: string[];
  groups: NamespaceFilterGroup[];
  onChange: (next: NamespaceFilterGroup[]) => void;
  /** Namespace to focus in the table while the accordion is open. */
  onNamespaceFocus: (namespace: string | null) => void;
}

/**
 * Per-namespace query editor. The selected namespaces are listed as vertical
 * tabs; each tab holds any number of field/operator/value rules, and all rules
 * in a tab are ANDed. Namespaces with no selected filter group are unaffected.
 */
function QueryEditor({
  namespaces,
  selectedNamespaces,
  groups,
  onChange,
  onNamespaceFocus,
}: QueryEditorProps) {
  const total = countFilters(groups);

  // An empty selection means all namespaces, matching the Graph view.
  const tabNamespaces = useMemo(() => {
    const source =
      selectedNamespaces.length > 0
        ? selectedNamespaces
        : [...namespaces, ...groups.map((group) => group.namespace)];
    return [...new Set(source)].sort((a, b) => (a ?? '').localeCompare(b ?? ''));
  }, [namespaces, selectedNamespaces, groups]);

  const [activeNamespace, setActiveNamespace] = useState(tabNamespaces[0] ?? '');
  // Collapsed by default so the table stays the focus; the trigger summarizes
  // how many filters are active.
  const [open, setOpen] = useState(false);
  const currentNamespace = tabNamespaces.includes(activeNamespace)
    ? activeNamespace
    : (tabNamespaces[0] ?? '');

  useEffect(() => {
    onNamespaceFocus(open ? currentNamespace || null : null);
  }, [open, currentNamespace, onNamespaceFocus]);

  const groupFor = (namespace: string) =>
    groups.find((group) => group.namespace === namespace);

  const setRules = (namespace: string, next: NodeFilter[]) => {
    const exists = groups.some((group) => group.namespace === namespace);
    if (!exists) {
      if (next.length > 0) onChange([...groups, { namespace, filters: next }]);
      return;
    }
    onChange(
      next.length > 0
        ? groups.map((group) =>
            group.namespace === namespace ? { ...group, filters: next } : group,
          )
        : groups.filter((group) => group.namespace !== namespace),
    );
  };

  const addRule = (namespace: string) =>
    setRules(namespace, [
      ...(groupFor(namespace)?.filters ?? []),
      { field: 'name', operator: 'contains', value: '' },
    ]);

  const updateRule = (namespace: string, ruleIndex: number, patch: Partial<NodeFilter>) =>
    setRules(
      namespace,
      (groupFor(namespace)?.filters ?? []).map((filter, i) =>
        i === ruleIndex ? { ...filter, ...patch } : filter,
      ),
    );

  const removeRule = (namespace: string, ruleIndex: number) =>
    setRules(
      namespace,
      (groupFor(namespace)?.filters ?? []).filter((_, i) => i !== ruleIndex),
    );

  const renderRules = (namespace: string) => {
    const rules = groupFor(namespace)?.filters ?? [];
    return (
      <>
        {rules.length > 0 && (
          <ul className="query-rules">
            {rules.map((filter, ruleIndex) => (
              <li className="query-rule" key={ruleIndex}>
                <FilterSelect
                  label="Field"
                  className="query-field"
                  value={filter.field}
                  onChange={(value) =>
                    updateRule(namespace, ruleIndex, { field: value as FilterField })
                  }
                  options={FILTER_FIELD_OPTIONS.map(
                    (option): [string, string] => [option.value, option.label],
                  )}
                />
                <FilterSelect
                  label="Operator"
                  className="query-operator"
                  value={filter.operator}
                  onChange={(value) =>
                    updateRule(namespace, ruleIndex, { operator: value as FilterOperator })
                  }
                  options={FILTER_OPERATOR_OPTIONS.map(
                    (option): [string, string] => [option.value, option.label],
                  )}
                />
                <Field.Root className="field grow">
                  <Field.Label>Value</Field.Label>
                  <Input
                    value={filter.value}
                    disabled={!filterNeedsValue(filter.operator)}
                    placeholder={
                      filter.operator === 'matches'
                        ? 'Regular expression, e.g. ^daily_'
                        : 'Value or pattern'
                    }
                    onChange={(event) =>
                      updateRule(namespace, ruleIndex, { value: event.target.value })
                    }
                  />
                </Field.Root>
                <Button
                  className="icon-btn"
                  type="button"
                  onClick={() => removeRule(namespace, ruleIndex)}
                  aria-label={`Remove ${filter.field} filter from ${namespace}`}
                  title="Remove filter"
                >
                  <Trash2 size={15} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button
          className="btn small query-add-rule"
          type="button"
          onClick={() => addRule(namespace)}
        >
          <Plus size={14} aria-hidden="true" />
          Add filter
        </Button>
      </>
    );
  };

  return (
    <Accordion.Root
      className="query-editor"
      value={open ? ['namespace-filters'] : []}
      onValueChange={(value) => setOpen(value.includes('namespace-filters'))}
      multiple={false}
    >
      <Accordion.Item value="namespace-filters" className="query-editor-item">
        <Accordion.Header className="query-editor-header">
          <Accordion.Trigger className="query-editor-trigger">
            <span className="query-editor-trigger-title">
              <ListFilter size={16} aria-hidden="true" />
              Namespace filters
            </span>
            <span className="query-editor-summary">
              {total > 0
                ? `${total} ${total === 1 ? 'filter' : 'filters'}`
                : 'no filters'}
            </span>
            <ChevronDown size={16} className="query-editor-caret" aria-hidden="true" />
          </Accordion.Trigger>
        </Accordion.Header>
        <Accordion.Panel className="query-editor-panel">
          <div className="query-editor-body">
            {tabNamespaces.length === 0 ? (
              <p className="muted small query-editor-empty">No namespaces available.</p>
            ) : (
              <div className="namespace-editor">
                <Tabs.Root
                  orientation="vertical"
                  className="namespace-tabs"
                  value={currentNamespace}
                  onValueChange={(value) => {
                    if (typeof value === 'string' && value) setActiveNamespace(value);
                  }}
                >
                  <Tabs.List className="namespace-tab-list" aria-label="Namespace tabs">
                    {tabNamespaces.map((namespace) => {
                      const count = groupFor(namespace)?.filters.length ?? 0;
                      return (
                        <Tabs.Tab
                          key={namespace}
                          value={namespace}
                          className="namespace-tab"
                          aria-label={
                            count > 0
                              ? `${namespace}, ${count} ${count === 1 ? 'filter' : 'filters'}`
                              : `${namespace}, no filters`
                          }
                        >
                          <span className="mono namespace-tab-name">{namespace}</span>
                          {count > 0 && (
                            <span className="namespace-tab-badge" aria-hidden="true">
                              {count}
                            </span>
                          )}
                        </Tabs.Tab>
                      );
                    })}
                  </Tabs.List>
                  {tabNamespaces.map((namespace) => {
                    const count = groupFor(namespace)?.filters.length ?? 0;
                    return (
                      <Tabs.Panel
                        key={namespace}
                        value={namespace}
                        className="namespace-panel"
                      >
                        <div className="namespace-panel-head">
                          <span className={count > 0 ? 'query-count' : 'muted small'}>
                            {count > 0
                              ? `${count} ${count === 1 ? 'filter' : 'filters'}`
                              : 'No filters set'}
                          </span>
                        </div>
                        {renderRules(namespace)}
                      </Tabs.Panel>
                    );
                  })}
                </Tabs.Root>
              </div>
            )}
          </div>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion.Root>
  );
}

type SortKey = 'type' | 'name' | 'namespace' | 'archetype';
type SortDir = 'asc' | 'desc';

const typeLabel = (n: LineageNode) => (
  <span className="type-label">
    {n.title && n.title !== n.name ? (
      <>
        <span className="type-label-title">{n.title}</span>
        <span className="mono muted type-label-name">{n.name}</span>
      </>
    ) : (
      <span className="mono">{n.name}</span>
    )}
  </span>
);
/** Why a skipped row could not become a node, used for the row's tooltip. */
const skippedReason = (n: SkippedNode) =>
  `Missing ${n.missing.map((key) => `"${key}"`).join(', ')}, so this row is not in the graph`;

export default function NodesPage() {
  const { q, type, archetype, filterSet } = useSearch({ from: '/nodes' });
  const navigate = useNavigate({ from: '/nodes' });
  const { graph, error, loading } = useGraph();
  const savedSets = useFilterSets();
  const activeSet = useMemo(
    () => savedSets.find((set) => set.id === filterSet) ?? null,
    [savedSets, filterSet],
  );

  const [filters, setFilters] = useState<NamespaceFilterGroup[]>(
    Array.isArray(activeSet?.filters) ? activeSet.filters : [],
  );
  const [namespaces, setNamespaces] = useState<string[]>(
    Array.isArray(activeSet?.namespaces) ? activeSet.namespaces : [],
  );
  const [loadedSetId, setLoadedSetId] = useState(activeSet?.id ?? '');

  const update = useCallback(
    (patch: Partial<NodesSearch>) =>
      navigate({ search: (prev) => ({ ...(prev as NodesSearch), ...patch }) }),
    [navigate],
  );

  // Load the editor state when a different saved set becomes active.
  const activeSetId = activeSet?.id ?? '';
  useEffect(() => {
    // Wait for local storage to resolve a newly selected set.
    if (filterSet && !activeSet) return;
    setFilters(Array.isArray(activeSet?.filters) ? activeSet.filters : []);
    setNamespaces(Array.isArray(activeSet?.namespaces) ? activeSet.namespaces : []);
    setLoadedSetId(activeSet?.id ?? '');
  }, [activeSetId, filterSet]);

  // Persist editor changes to the active set; URL only carries the set ID.
  useEffect(() => {
    if (!filterSet || !activeSet) return;
    // Ignore the render where a newly loaded set has not reached local state yet.
    if (loadedSetId !== activeSet.id) return;
    if (
      filtersSignature(activeSet.filters) === filtersSignature(filters) &&
      namespaceSelectionSignature(activeSet.namespaces) ===
        namespaceSelectionSignature(namespaces)
    ) {
      return;
    }
    updateFilterSet(activeSet.id, { filters, namespaces });
  }, [filterSet, activeSet, loadedSetId, filters, namespaces]);

  // The first non-empty edit gets an automatically saved Untitled set.
  useEffect(() => {
    if (filterSet) return;
    // Do not recreate a set while local state still belongs to the set that
    // just got cleared or deleted.
    if (loadedSetId !== '') return;
    if (filters.length === 0 && namespaces.length === 0) return;
    const set = createFilterSet('Untitled filter set', namespaces, filters);
    update({ filterSet: set.id });
  }, [filterSet, loadedSetId, filters, namespaces, update]);

  const availableNamespaces = useMemo(
    () =>
      graph
        ? [
            ...new Set([
              ...graph.nodes.map((n) => n.namespace),
              ...graph.skippedNodes.map((n) => n.namespace).filter((ns): ns is string => ns !== null),
            ]),
          ].sort()
        : [],
    [graph],
  );
  const namespaceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!graph) return counts;
    for (const n of graph.nodes) {
      counts.set(n.namespace, (counts.get(n.namespace) ?? 0) + 1);
    }
    for (const n of graph.skippedNodes) {
      if (n.namespace) counts.set(n.namespace, (counts.get(n.namespace) ?? 0) + 1);
    }
    return counts;
  }, [graph]);
  const namespaceOptions = useMemo(
    () => [...new Set([...availableNamespaces, ...namespaces])].sort(),
    [availableNamespaces, namespaces],
  );

  const archetypes = useMemo(
    () =>
      graph
        ? [
            ...new Set(
              [...graph.nodes, ...graph.skippedNodes]
                .map((n) => n.archetype)
                .filter((a): a is string => a != null),
            ),
          ].sort()
        : [],
    [graph],
  );

  const [focusedNamespace, setFocusedNamespace] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const toggleSort = useCallback((key: SortKey) => {
    setSortKey((prevKey) => {
      if (prevKey === key) {
        setSortDir((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'));
        return prevKey;
      }
      setSortDir('asc');
      return key;
    });
  }, []);

  const nodes = useMemo(() => {
    if (!graph) return [];
    const term = q.trim().toLowerCase();
    const dir = sortDir === 'asc' ? 1 : -1;
    return graph.nodes
      .filter((n) => namespaces.length === 0 || namespaces.includes(n.namespace))
      .filter((n) => focusedNamespace === null || n.namespace === focusedNamespace)
      .filter((n) => type === 'all' || n.type === type)
      .filter((n) => archetype === 'all' || n.archetype === archetype)
      .filter((n) => nodeMatchesFilters(n, filters))
      .filter((n) => {
        if (!term) return true;
        return [n.name, n.namespace, n.title ?? '', n.description ?? '', n.archetype ?? ''].some((v) =>
          v.toLowerCase().includes(term),
        );
      })
      .sort((a, b) => {
        const compare =
          sortKey === 'type'
            ? a.type.localeCompare(b.type)
            : sortKey === 'namespace'
              ? (a.namespace ?? '').localeCompare(b.namespace ?? '')
              : sortKey === 'archetype'
                ? (a.archetype ?? '\uffff').localeCompare(b.archetype ?? '\uffff')
                : (a.title ?? a.name ?? '').localeCompare(b.title ?? b.name ?? '');
        return (
          compare * dir ||
          (a.name ?? '').localeCompare(b.name ?? '') ||
          (a.namespace ?? '').localeCompare(b.namespace ?? '')
        );
      });
  }, [graph, q, type, archetype, namespaces, focusedNamespace, filters, sortKey, sortDir]);
  // Rows the assembler dropped for a missing identifier. They run through the
  // same filters as real nodes, but never take part in selection or pinning.
  const skippedNodes = useMemo(() => {
    if (!graph) return [];
    const term = q.trim().toLowerCase();
    return graph.skippedNodes
      .filter((n) => namespaces.length === 0 || (n.namespace !== null && namespaces.includes(n.namespace)))
      .filter((n) => focusedNamespace === null || n.namespace === focusedNamespace)
      .filter((n) => type === 'all' || n.type === type)
      .filter((n) => archetype === 'all' || n.archetype === archetype)
      .filter((n) => nodeMatchesFilters(n, filters))
      .filter((n) => {
        if (!term) return true;
        return [n.name ?? '', n.namespace ?? '', n.title ?? '', n.description ?? '', n.archetype ?? ''].some(
          (v) => v.toLowerCase().includes(term),
        );
      });
  }, [graph, q, type, archetype, namespaces, focusedNamespace, filters]);

  const hasFilters =
    q !== '' ||
    type !== 'all' ||
    archetype !== 'all' ||
    namespaces.length > 0 ||
    filterSet !== '' ||
    hasActiveFilters(filters);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  // Only count selections that match the current filters; hidden rows should not
  // end up pinned by a button the user cannot reconcile with the table.
  const selectedNodes = useMemo(() => nodes.filter((n) => selectedSet.has(n.id)), [nodes, selectedSet]);

  const selectRow = useCallback((event: MouseEvent<HTMLTableRowElement>, id: string) => {
    // Let links, buttons, and other controls inside the row handle their own clicks.
    if ((event.target as HTMLElement).closest('a, button, input, select, textarea')) return;
    const additive = event.ctrlKey || event.metaKey;
    setSelectedIds((prev) => {
      if (!additive) return prev.length === 1 && prev[0] === id ? [] : [id];
      return prev.includes(id) ? prev.filter((selectedId) => selectedId !== id) : [...prev, id];
    });
  }, []);

  const toggleRowSelection = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((selectedId) => selectedId !== id) : [...prev, id],
    );
  }, []);

  const allSelected = nodes.length > 0 && selectedNodes.length === nodes.length;
  const someSelected = selectedNodes.length > 0 && selectedNodes.length < nodes.length;

  const toggleSelectAll = useCallback(() => {
    setSelectedIds(allSelected ? [] : nodes.map((n) => n.id));
  }, [allSelected, nodes]);

  const sortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown size={12} className="sort-icon idle" aria-hidden="true" />;
    return sortDir === 'asc' ? (
      <ArrowUp size={12} className="sort-icon active" aria-hidden="true" />
    ) : (
      <ArrowDown size={12} className="sort-icon active" aria-hidden="true" />
    );
  };

  return (
    <main className="nodes-main">
      <div className="nodes-inner">
        <form className="filters" onSubmit={(e) => e.preventDefault()} role="search">
          <Field.Root className="field grow search-field">
            <Field.Label>Search</Field.Label>
            <div className="input-with-icon">
              <Search size={14} className="input-leading-icon" aria-hidden="true" />
              <Input
                type="search"
                placeholder="Filter by name, namespace, archetype, or description…"
                value={q}
                onChange={(e) => update({ q: e.target.value })}
              />
              {q && (
                <button
                  type="button"
                  className="input-clear-btn"
                  onClick={() => update({ q: '' })}
                  aria-label="Clear search"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </Field.Root>
          <Field.Root className="field namespace-field">
            <Field.Label>Namespaces</Field.Label>
            <NamespacePicker
              namespaces={namespaceOptions}
              selected={namespaces}
              onChange={setNamespaces}
              counts={namespaceCounts}
            />
          </Field.Root>
          <FilterSelect
            label="Type"
            value={type}
            onChange={(value) => update({ type: value as NodesSearch['type'] })}
            options={[
              ['all', 'All types'],
              ['job', 'Jobs'],
              ['dataset', 'Datasets'],
            ]}
          />
          <FilterSelect
            label="Archetype"
            value={archetype}
            onChange={(value) => update({ archetype: value })}
            options={[['all', 'All archetypes'], ...archetypes.map((a): [string, string] => [a, a])]}
          />
          {hasFilters && (
            <Button
              className="btn ghost"
              type="button"
              onClick={() => {
                setFilters([]);
                setNamespaces([]);
                update({ q: '', type: 'all', archetype: 'all', filterSet: '' });
              }}
            >
              <X size={14} aria-hidden="true" />
              Reset
            </Button>
          )}
        </form>
      <QueryEditor
        namespaces={availableNamespaces}
        selectedNamespaces={namespaces}
        groups={filters}
        onChange={setFilters}
        onNamespaceFocus={setFocusedNamespace}
      />

      {error && (
        <div className="banner error inline" role="alert">
          Could not load the lineage graph: {error}.
        </div>
      )}
      {!error && graph && graph.warnings.length > 0 && (
        <div className="banner warning inline" role="status">
          <div className="banner-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <strong>Some lineage rows were skipped ({graph.warnings.length})</strong>
          </div>
          <ul className="banner-list">
            {graph.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {!error && loading && <p className="muted nodes-status">Loading lineage catalog…</p>}
      {!error && !loading && graph && (
        <>
          <div className="nodes-toolbar">
            <p className="muted nodes-status">
              <strong>{nodes.length + skippedNodes.length}</strong> of{' '}
              {graph.nodes.length + graph.skippedNodes.length} nodes
              {focusedNamespace && (
                <span className="status-pill">Namespace: {focusedNamespace}</span>
              )}
              {skippedNodes.length > 0 && (
                <span className="status-pill warn">{skippedNodes.length} skipped</span>
              )}
              {selectedNodes.length > 0 && (
                <span className="status-pill accent">{selectedNodes.length} selected</span>
              )}
            </p>
            <div className="selection-actions">
              {selectedNodes.length > 0 && (
                <>
                  <Button className="btn small ghost" type="button" onClick={() => setSelectedIds([])}>
                    <X size={13} aria-hidden="true" />
                    Clear selection
                  </Button>
                  <Link
                    to="/"
                    search={{
                      pinned: selectedNodes.map((n) => n.id),
                      selected: selectedNodes.length === 1 ? selectedNodes[0].id : '',
                      filterSet,
                    }}
                    className="btn small primary"
                  >
                    <Pin size={13} aria-hidden="true" />
                    {selectedNodes.length === 1
                      ? 'Open pinned in graph'
                      : `Pin ${selectedNodes.length} nodes in graph`}
                  </Link>
                </>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table className="nodes-table">
              <thead>
                <tr>
                  <th scope="col" className="check-col">
                    <Checkbox.Root
                      className="checkbox"
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={nodes.length === 0}
                      onCheckedChange={toggleSelectAll}
                      aria-label={allSelected ? 'Deselect all visible nodes' : 'Select all visible nodes'}
                    >
                      <Checkbox.Indicator className="checkbox-indicator" keepMounted>
                        {someSelected ? (
                          <Minus size={11} strokeWidth={3} aria-hidden="true" />
                        ) : (
                          <Check size={11} strokeWidth={3} aria-hidden="true" />
                        )}
                      </Checkbox.Indicator>
                    </Checkbox.Root>
                  </th>
                  <th scope="col" aria-sort={sortKey === 'type' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="th-sort" onClick={() => toggleSort('type')}>
                      Type {sortIcon('type')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={sortKey === 'name' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="th-sort" onClick={() => toggleSort('name')}>
                      Name {sortIcon('name')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={sortKey === 'namespace' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="th-sort" onClick={() => toggleSort('namespace')}>
                      Namespace {sortIcon('namespace')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={sortKey === 'archetype' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="th-sort" onClick={() => toggleSort('archetype')}>
                      Archetype {sortIcon('archetype')}
                    </button>
                  </th>
                  <th scope="col">Description</th>
                  <th scope="col" className="actions-col">
                    <span className="sr-only">Graph</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {nodes.map((n) => {
                  const isSelected = selectedSet.has(n.id);
                  return (
                    <tr
                      key={n.id}
                      className={isSelected ? 'selectable selected' : 'selectable'}
                      aria-selected={isSelected}
                      onClick={(event) => selectRow(event, n.id)}
                    >
                      <td className="check-col">
                        <Checkbox.Root
                          className="checkbox"
                          checked={isSelected}
                          onCheckedChange={() => toggleRowSelection(n.id)}
                          aria-label={`Select ${n.title ?? n.name}`}
                        >
                          <Checkbox.Indicator className="checkbox-indicator" keepMounted>
                            <Check size={11} strokeWidth={3} aria-hidden="true" />
                          </Checkbox.Indicator>
                        </Checkbox.Root>
                      </td>
                      <td>
                        <span className={`kind kind-${n.type} with-icon`}>
                          {n.type === 'job' ? (
                            <Workflow size={11} aria-hidden="true" />
                          ) : (
                            <Database size={11} aria-hidden="true" />
                          )}
                          {n.type}
                        </span>
                      </td>
                      <td className="mono name-cell" title={n.title ?? n.name}>
                        {typeLabel(n)}
                      </td>
                      <td className="mono muted ns-cell">{n.namespace}</td>
                      <td>
                        {n.archetype ? (
                          <span className="archetype-badge static">{n.archetype}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="desc-cell" title={n.description ?? undefined}>
                        {n.description || <span className="muted">—</span>}
                      </td>
                      <td className="actions-cell">
                        <Link
                          to="/"
                          search={{
                            selected: n.id,
                            filterSet,
                          }}
                          className="btn small row-action"
                          aria-label={`Browse ${n.name} in the graph`}
                        >
                          Graph
                          <ArrowRight size={13} aria-hidden="true" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
                {skippedNodes.map((n) => (
                  <tr key={n.id} className="skipped" title={skippedReason(n)}>
                    <td className="check-col" />
                    <td>
                      <span className="kind-stack">
                        <span className={`kind kind-${n.type}`}>{n.type}</span>
                        <span className="skipped-badge">skipped</span>
                      </span>
                    </td>
                    <td className="mono name-cell" title={n.title ?? n.name ?? undefined}>
                      {n.name ? (
                        <span className="type-label">
                          {n.title && n.title !== n.name ? (
                            <>
                              <span className="type-label-title">{n.title}</span>
                              <span className="mono muted type-label-name">{n.name}</span>
                            </>
                          ) : (
                            <span className="mono">{n.name}</span>
                          )}
                        </span>
                      ) : n.title ? (
                        <span className="type-label">
                          <span className="type-label-title">{n.title}</span>
                          <span className="mono muted type-label-name">—</span>
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="mono muted ns-cell">{n.namespace ?? '—'}</td>
                    <td>
                      {n.archetype ? (
                        <span className="archetype-badge static">{n.archetype}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="desc-cell">
                      {n.description ?? <span className="muted">—</span>}
                    </td>
                    <td className="actions-cell">
                      <Button
                        className="btn small"
                        type="button"
                        disabled
                        title={skippedReason(n)}
                      >
                        Graph
                        <ArrowRight size={13} aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {nodes.length + skippedNodes.length === 0 && (
              <div className="empty">
                <p className="empty-title">No matching nodes</p>
                <p className="muted small">Try clearing search terms or adjusting namespace filters.</p>
              </div>
            )}
          </div>
        </>
      )}
      </div>
    </main>
  );
}
