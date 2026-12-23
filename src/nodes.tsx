import { useEffect, useRef } from 'react';
import { Handle, Position, useOptionsStore, type Node, type NodeProps } from '@xyflow/react';
import { Database, Pin, Table2, Workflow } from 'lucide-react';
import type { DatasetNode as DatasetData, JobNode as JobData } from '../shared/types.ts';

export type Role = 'none' | 'selected' | 'up' | 'down';

type Highlight = {
  role?: Role;
  dim?: boolean;
  pinned?: boolean;
};

export type TableData = DatasetData &
  Highlight & {
    /** Highlight role per field name; missing means 'none'. */
    fieldRoles: Record<string, Role>;
    /** Pinned state per field name. */
    fieldPinned: Record<string, boolean>;
  };

export type DatasetFlowNode = Node<DatasetData & Highlight, 'dataset'>;
export type JobFlowNode = Node<JobData & Highlight, 'job'>;
export type TableFlowNode = Node<TableData, 'table'>;
export type LineageFlowNode = DatasetFlowNode | JobFlowNode;

const handleStyle = { opacity: 0, pointerEvents: 'none' } as const;

export const inHandle = (field: string) => `in:${field}`;
export const outHandle = (field: string) => `out:${field}`;

const nodeLabel = (title: string | null, name: string) => title ?? name;
const nodeTooltip = (
  title: string | null,
  name: string,
  namespace: string,
  description: string | null,
  archetype: string | null,
) =>
  [title && title !== name ? title : null, name, namespace, archetype, description].filter(Boolean).join('\n');
const archetypeClass = (archetype: string | null) => (archetype ? ' has-archetype' : '');

const PinBadge = () => (
  <span className="pin-badge" title="Pinned">
    <Pin size={10} aria-hidden="true" />
    <span className="sr-only">Pinned</span>
  </span>
);

export function DatasetNode({ data }: NodeProps<DatasetFlowNode>) {
  return (
    <div
      className={`node dataset role-${data.role ?? 'none'}${data.dim ? ' dim' : ''}${data.pinned ? ' pinned' : ''}${archetypeClass(data.archetype)}`}
      title={nodeTooltip(data.title, data.name, data.namespace, data.description, data.archetype)}
    >
      <Handle type="target" position={Position.Left} style={handleStyle} />
      {data.pinned && <PinBadge />}
      <div className="node-icon dataset-icon" aria-hidden="true">
        <Database size={14} />
      </div>
      <div className="node-text">
        <div className="node-name">{nodeLabel(data.title, data.name)}</div>
        <div className="node-ns">{data.namespace}</div>
      </div>
      {data.archetype && <span className="archetype-badge">{data.archetype}</span>}
      <Handle type="source" position={Position.Right} style={handleStyle} />
    </div>
  );
}

export function JobNode({ data }: NodeProps<JobFlowNode>) {
  return (
    <div
      className={`node job role-${data.role ?? 'none'}${data.dim ? ' dim' : ''}${data.pinned ? ' pinned' : ''}${archetypeClass(data.archetype)}`}
      title={nodeTooltip(data.title, data.name, data.namespace, data.description, data.archetype)}
    >
      <Handle type="target" position={Position.Left} style={handleStyle} />
      {data.pinned && <PinBadge />}
      <div className="node-icon job-icon" aria-hidden="true">
        <Workflow size={14} />
      </div>
      <div className="node-text">
        <div className="node-name">{nodeLabel(data.title, data.name)}</div>
        <div className="node-ns">{data.namespace}</div>
      </div>
      {data.archetype && <span className="archetype-badge">{data.archetype}</span>}
      <Handle type="source" position={Position.Right} style={handleStyle} />
    </div>
  );
}

/** A dataset drawn as a table with one row (and one pair of handles) per column. */
export function TableNode({ id, data }: NodeProps<TableFlowNode>) {
  const updateNodeInternals = useOptionsStore((state) => state.updateNodeInternals);
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldsKey = data.fields.map((f) => f.name).join('\u0000');
  useEffect(() => {
    // React Flow's useUpdateNodeInternals finds the wrapper with a CSS attribute
    // selector, which throws for node ids containing quotes, backslashes, or
    // control characters (lineage ids use \u0000 as their separator). Locate the
    // wrapper directly from the node element instead.
    const nodeElement = rootRef.current?.closest<HTMLDivElement>('.react-flow__node');
    if (!nodeElement) return;
    const frame = requestAnimationFrame(() =>
      updateNodeInternals(new Map([[id, { id, nodeElement, force: true }]]), { triggerFitView: false }),
    );
    return () => cancelAnimationFrame(frame);
  }, [id, fieldsKey, updateNodeInternals]);

  return (
    <div
      ref={rootRef}
      className={`table-node role-${data.role ?? 'none'}${data.dim ? ' dim' : ''}${data.pinned ? ' pinned' : ''}`}
    >
      <div
        className={`table-head${archetypeClass(data.archetype)}`}
        title={nodeTooltip(data.title, data.name, data.namespace, data.description, data.archetype)}
      >
        {data.pinned && <PinBadge />}
        <div className="table-head-main">
          <div className="node-icon table-icon" aria-hidden="true">
            <Table2 size={14} />
          </div>
          <div className="node-text">
            <div className="node-name">{nodeLabel(data.title, data.name)}</div>
            <div className="node-ns">{data.namespace}</div>
          </div>
        </div>
        {data.archetype && <span className="archetype-badge">{data.archetype}</span>}
      </div>
      <ul className="table-fields">
        {data.fields.length === 0 && <li className="table-field empty">No column metadata</li>}
        {data.fields.map((f) => {
          const role = data.fieldRoles[f.name] ?? 'none';
          const pinned = data.fieldPinned[f.name] === true;
          const title = `${f.name}${f.required ? ' (required)' : ''}`;
          return (
            <li
              key={f.name}
              className={`table-field field-${role}${pinned ? ' field-pinned' : ''}`}
              data-field={f.name}
              title={f.description ? `${title}: ${f.description}` : title}
            >
              <Handle id={inHandle(f.name)} type="target" position={Position.Left} style={handleStyle} />
              <span className="field-name-wrap">
                <span className="field-name">{f.name}</span>
                {f.required && (
                  <span className="field-required" title="Required">
                    <span aria-hidden="true">*</span>
                    <span className="sr-only">Required</span>
                  </span>
                )}
              </span>
              <span className="field-meta">
                {f.type && <span className="field-type">{f.type}</span>}
                {pinned && (
                  <span className="field-pin" title="Pinned">
                    <Pin size={10} aria-hidden="true" />
                    <span className="sr-only">Pinned</span>
                  </span>
                )}
              </span>
              <Handle id={outHandle(f.name)} type="source" position={Position.Right} style={handleStyle} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const nodeTypes = { dataset: DatasetNode, job: JobNode, table: TableNode };
