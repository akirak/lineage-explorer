import { useMemo, useState } from 'react';
import { Menu } from '@base-ui-components/react/menu';
import { Check, ChevronDown, Layers, Search, X } from 'lucide-react';

interface NamespacePickerProps {
  /** Every namespace in the graph. */
  namespaces: string[];
  /** Currently selected namespaces; an empty list means all of them. */
  selected: string[];
  onChange: (next: string[]) => void;
  /** Optional per-namespace node counts to display beside each option. */
  counts?: Map<string, number>;
}
/**
 * Multi-select namespace filter. A single button opens a checklist so several
 * namespaces can be shown at once; an empty selection means "all namespaces".
 * Built on the Base UI Menu, which handles focus, keyboard navigation, and
 * dismissal.
 */
export default function NamespacePicker({ namespaces, selected, onChange, counts }: NamespacePickerProps) {
  const [filter, setFilter] = useState('');
  const label =
    selected.length === 0
      ? 'All namespaces'
      : selected.length === 1
        ? selected[0]
        : `${selected.length} namespaces`;

  const visibleNamespaces = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return namespaces;
    return namespaces.filter((ns) => ns.toLowerCase().includes(term));
  }, [namespaces, filter]);

  const totalCount = useMemo(() => {
    if (!counts) return null;
    let sum = 0;
    for (const ns of namespaces) sum += counts.get(ns) ?? 0;
    return sum;
  }, [counts, namespaces]);

  const toggle = (namespace: string) =>
    onChange(selected.includes(namespace) ? selected.filter((n) => n !== namespace) : [...selected, namespace]);

  return (
    <div className="namespace-picker">
      <Menu.Root
        onOpenChange={(open) => {
          if (!open) setFilter('');
        }}
      >
        <Menu.Trigger
          className={`picker-toggle${selected.length > 0 ? ' active' : ''}`}
          aria-label={`Namespaces: ${label}`}
          title={selected.join(', ') || 'Filter by namespace'}
        >
          <Layers size={15} className="picker-icon" aria-hidden="true" />
          <span className="picker-label">{label}</span>
          {selected.length > 0 && <span className="picker-badge">{selected.length}</span>}
          <ChevronDown size={14} className="picker-caret" aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="popup-positioner" sideOffset={6} align="start">
            <Menu.Popup className="picker-menu popup" aria-label="Namespaces">
              {namespaces.length > 5 && (
                <div
                  className="picker-search"
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <Search size={13} className="picker-search-icon" aria-hidden="true" />
                  <input
                    type="text"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="Filter namespaces…"
                    aria-label="Filter namespaces"
                  />
                  {filter && (
                    <button
                      type="button"
                      className="picker-search-clear"
                      onClick={() => setFilter('')}
                      aria-label="Clear namespace search"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
              <Menu.CheckboxItem
                className="picker-option"
                checked={selected.length === 0}
                onCheckedChange={(checked) => {
                  if (checked) onChange([]);
                }}
                closeOnClick={false}
              >
                <Menu.CheckboxItemIndicator className="picker-check" keepMounted>
                  <Check size={13} strokeWidth={3} aria-hidden="true" />
                </Menu.CheckboxItemIndicator>
                <span className="picker-option-label">All namespaces</span>
                {totalCount !== null && <span className="picker-count">{totalCount}</span>}
              </Menu.CheckboxItem>
              <Menu.Separator className="picker-divider" />
              {visibleNamespaces.map((namespace) => {
                const count = counts?.get(namespace);
                return (
                  <Menu.CheckboxItem
                    className="picker-option"
                    key={namespace}
                    checked={selected.includes(namespace)}
                    onCheckedChange={() => toggle(namespace)}
                    closeOnClick={false}
                  >
                    <Menu.CheckboxItemIndicator className="picker-check" keepMounted>
                      <Check size={13} strokeWidth={3} aria-hidden="true" />
                    </Menu.CheckboxItemIndicator>
                    <span className="mono picker-option-label">{namespace}</span>
                    {count !== undefined && <span className="picker-count">{count}</span>}
                  </Menu.CheckboxItem>
                );
              })}
              {namespaces.length === 0 && <p className="muted small picker-empty">No namespaces yet.</p>}
              {namespaces.length > 0 && visibleNamespaces.length === 0 && (
                <p className="muted small picker-empty">No matching namespaces.</p>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
