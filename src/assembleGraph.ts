// ---------------------------------------------------------------------------
// Assemble the query results into the graph the views render.
//
// The SQL columns are nullable until the database schema says otherwise, and
// DuckDB does not enforce NOT NULL, so every identifier is validated here. A
// namespace or name of NULL cannot identify a node or edge. Skip the row and
// report it, rather than building a node whose name later breaks sorting and
// rendering.
// ---------------------------------------------------------------------------
import { schema as s } from '../shared/schema.ts';
import type { ColumnEdge, Crud, DatasetField, DatasetNode, Graph, LineageEdge, LineageNode, SkippedNode } from '../shared/types.ts';

export interface NameRow {
  namespace: string | null;
  name: string | null;
  title: string | null;
  description: string | null;
  archetype: string | null;
}

export interface IoRow {
  dataset_namespace: string | null;
  dataset_name: string | null;
  job_namespace: string | null;
  job_name: string | null;
}

export interface WriteRow extends IoRow {
  crud: string | null;
}

export interface FieldRow {
  dataset_namespace: string | null;
  dataset_name: string | null;
  name: string | null;
  type: string | null;
  description: string | null;
  required: string | null;
}

export interface ColumnLineageRow {
  job_namespace: string | null;
  job_name: string | null;
  input_namespace: string | null;
  input_dataset: string | null;
  input_field: string | null;
  output_namespace: string | null;
  output_dataset: string | null;
  output_field: string | null;
  transformation_type: string | null;
  transformation_subtype: string | null;
  description: string | null;
}

export interface ViewRow {
  view_namespace: string | null;
  view_name: string | null;
  base_namespace: string | null;
  base_name: string | null;
}

/** Rows returned by the graph queries, keyed by the query that produced them. */
export type GraphRows = {
  jobs: NameRow[];
  datasets: NameRow[];
  reads: IoRow[];
  writes: WriteRow[];
  fields: FieldRow[];
  columnLineage: ColumnLineageRow[];
  views: ViewRow[];
};

/** Most destructive first, so conflicting job_output rows keep the strongest marker. */
const CRUD_ORDER: Crud[] = ['D', 'U', 'C'];

/** Normalize job_output.crud to C, U or D; anything else is ignored. */
function normalizeCrud(value: string | null): Crud | null {
  const crud = value?.trim().toUpperCase();
  return crud === 'C' || crud === 'U' || crud === 'D' ? crud : null;
}

/** Interpret the optional dataset_field.required column as a boolean. */
function normalizeRequired(value: string | null): boolean {
  const required = value?.trim().toLowerCase();
  return required === 'true' || required === 't' || required === '1' || required === 'yes' || required === 'y';
}

const jobId = (ns: string, name: string) => `job:${ns}\u0000${name}`;
const datasetId = (ns: string, name: string) => `dataset:${ns}\u0000${name}`;

const isIdentifier = (value: string | null): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** Row values are echoed in warnings, so make whitespace and empty strings visible. */
const formatValue = (value: unknown): string =>
  typeof value === 'string' ? JSON.stringify(value) : String(value);

/** The row and column names that identify which identifiers a skip check validated. */
interface SkipOrigin {
  row: object;
  namespaceKey: string;
  nameKey: string;
}

interface SkippedRow {
  table: string;
  row: object;
  missing: string[];
  count: number;
}

/** Build the full lineage graph from the query results. */
export function assembleGraph(rows: GraphRows): Graph {
  const skipped = new Map<string, SkippedRow>();
  const skip = (table: string, row: object, missing: string[]) => {
    // Identical rows are common in joins, so group them instead of repeating the
    // same long warning once per row. The key includes the missing columns so a
    // row validated for different node types keeps both explanations.
    const key = JSON.stringify([table, missing, row]);
    const existing = skipped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      skipped.set(key, { table, row, missing, count: 1 });
    }
  };
  const missingIdentifiers = (
    namespace: string | null,
    name: string | null,
    origin: SkipOrigin | undefined,
  ): string[] => {
    const missing: string[] = [];
    if (!isIdentifier(namespace)) missing.push(origin?.namespaceKey ?? 'namespace');
    if (!isIdentifier(name)) missing.push(origin?.nameKey ?? 'name');
    return missing;
  };

  const nodes = new Map<string, LineageNode>();
  // Placeholders for job/dataset rows that were dropped. They are not part of
  // the graph, but the table view lists them so the bad rows are not invisible.
  const skippedNodes = new Map<string, SkippedNode>();
  const addSkippedNode = (
    type: SkippedNode['type'],
    namespace: string | null,
    name: string | null,
    title: string | null,
    description: string | null,
    archetype: string | null,
    missing: string[],
  ) => {
    // Normalize unusable identifiers so blank and whitespace-only values render
    // the same way and identical placeholders collapse into one row.
    const record = {
      type,
      namespace: isIdentifier(namespace) ? namespace : null,
      name: isIdentifier(name) ? name : null,
      title,
      description,
      archetype,
      missing,
    };
    const key = JSON.stringify(record);
    if (!skippedNodes.has(key)) skippedNodes.set(key, { id: `skipped:${key}`, ...record });
  };
  const addJob = (
    source: string,
    namespace: string | null,
    name: string | null,
    title: string | null = null,
    description: string | null = null,
    archetype: string | null = null,
    origin?: SkipOrigin,
  ): string | null => {
    if (!isIdentifier(namespace) || !isIdentifier(name)) {
      const missing = missingIdentifiers(namespace, name, origin);
      skip(source, origin?.row ?? {}, missing);
      addSkippedNode('job', namespace, name, title, description, archetype, missing);
      return null;
    }
    const id = jobId(namespace, name);
    if (!nodes.has(id)) nodes.set(id, { id, type: 'job', namespace, name, title, description, archetype });
    return id;
  };
  const addDataset = (
    source: string,
    namespace: string | null,
    name: string | null,
    title: string | null = null,
    description: string | null = null,
    archetype: string | null = null,
    origin?: SkipOrigin,
  ): DatasetNode | null => {
    if (!isIdentifier(namespace) || !isIdentifier(name)) {
      const missing = missingIdentifiers(namespace, name, origin);
      skip(source, origin?.row ?? {}, missing);
      addSkippedNode('dataset', namespace, name, title, description, archetype, missing);
      return null;
    }
    const id = datasetId(namespace, name);
    if (!nodes.has(id)) {
      nodes.set(id, { id, type: 'dataset', namespace, name, title, description, archetype, fields: [] });
    }
    const dataset = nodes.get(id);
    return dataset?.type === 'dataset' ? dataset : null;
  };
  const addField = (dataset: DatasetNode, field: DatasetField) => {
    if (!dataset.fields.some((f) => f.name === field.name)) dataset.fields.push(field);
  };

  for (const job of rows.jobs) {
    addJob(s.job.table, job.namespace, job.name, job.title, job.description, job.archetype, {
      row: job,
      namespaceKey: s.job.namespace,
      nameKey: s.job.name,
    });
  }
  for (const dataset of rows.datasets) {
    addDataset(s.dataset.table, dataset.namespace, dataset.name, dataset.title, dataset.description, dataset.archetype, {
      row: dataset,
      namespaceKey: s.dataset.namespace,
      nameKey: s.dataset.name,
    });
  }
  for (const field of rows.fields) {
    if (!isIdentifier(field.name)) {
      skip(s.field.table, field, [s.field.name]);
      continue;
    }
    const dataset = addDataset(s.field.table, field.dataset_namespace, field.dataset_name, null, null, null, {
      row: field,
      namespaceKey: s.field.namespace,
      nameKey: s.field.dataset,
    });
    if (!dataset) continue;
    addField(dataset, {
      name: field.name,
      type: field.type ?? null,
      description: field.description ?? null,
      required: normalizeRequired(field.required),
    });
  }

  const edges = new Map<string, LineageEdge>();
  const addEdge = (source: string, target: string, kind: 'io' | 'view' = 'io', crud: Crud | null = null) => {
    const id = `${source}->${target}`;
    const existing = edges.get(id);
    if (!existing) {
      edges.set(id, { id, source, target, kind, crud });
      return;
    }
    // Several job_output rows can describe the same pair; keep the strongest
    // CRUD marker rather than letting the query order decide.
    if (crud !== null && (existing.crud === null || CRUD_ORDER.indexOf(crud) < CRUD_ORDER.indexOf(existing.crud))) {
      existing.crud = crud;
    }
  };

  for (const read of rows.reads) {
    const dataset = addDataset(s.input.table, read.dataset_namespace, read.dataset_name, null, null, null, {
      row: read,
      namespaceKey: s.input.namespace,
      nameKey: s.input.name,
    });
    const job = addJob(s.input.table, read.job_namespace, read.job_name, null, null, null, {
      row: read,
      namespaceKey: s.input.jobNamespace,
      nameKey: s.input.jobName,
    });
    if (dataset && job) addEdge(dataset.id, job);
  }
  for (const write of rows.writes) {
    const job = addJob(s.output.table, write.job_namespace, write.job_name, null, null, null, {
      row: write,
      namespaceKey: s.output.jobNamespace,
      nameKey: s.output.jobName,
    });
    const dataset = addDataset(s.output.table, write.dataset_namespace, write.dataset_name, null, null, null, {
      row: write,
      namespaceKey: s.output.namespace,
      nameKey: s.output.name,
    });
    if (job && dataset) addEdge(job, dataset.id, 'io', normalizeCrud(write.crud));
  }
  for (const view of rows.views) {
    const base = addDataset(s.view.table, view.base_namespace, view.base_name, null, null, null, {
      row: view,
      namespaceKey: s.view.baseNamespace,
      nameKey: s.view.baseName,
    });
    const derived = addDataset(s.view.table, view.view_namespace, view.view_name, null, null, null, {
      row: view,
      namespaceKey: s.view.viewNamespace,
      nameKey: s.view.viewName,
    });
    if (base && derived) addEdge(base.id, derived.id, 'view');
  }

  const columnEdges = new Map<string, ColumnEdge>();
  for (const row of rows.columnLineage) {
    const inputField = isIdentifier(row.input_field) ? row.input_field : null;
    const outputField = isIdentifier(row.output_field) ? row.output_field : null;
    if (inputField === null || outputField === null) {
      const missing: string[] = [];
      if (inputField === null) missing.push(s.columnLineage.inputField);
      if (outputField === null) missing.push(s.columnLineage.outputField);
      skip(s.columnLineage.table, row, missing);
      continue;
    }
    const input = addDataset(s.columnLineage.table, row.input_namespace, row.input_dataset, null, null, null, {
      row,
      namespaceKey: s.columnLineage.inputNamespace,
      nameKey: s.columnLineage.inputDataset,
    });
    const output = addDataset(s.columnLineage.table, row.output_namespace, row.output_dataset, null, null, null, {
      row,
      namespaceKey: s.columnLineage.outputNamespace,
      nameKey: s.columnLineage.outputDataset,
    });
    if (!input || !output) continue;
    // Columns referenced by lineage but missing from dataset_field still get a row.
    addField(input, { name: inputField, type: null, description: null, required: false });
    addField(output, { name: outputField, type: null, description: null, required: false });
    // The producing job is optional in column lineage; a half-null pair is not a job.
    const job =
      row.job_namespace != null && row.job_name != null
        ? addJob(s.columnLineage.table, row.job_namespace, row.job_name, null, null, null, {
            row,
            namespaceKey: s.columnLineage.jobNamespace,
            nameKey: s.columnLineage.jobName,
          })
        : null;
    if (job) {
      addEdge(input.id, job);
      addEdge(job, output.id);
    }
    const id = JSON.stringify([
      input.id,
      inputField,
      output.id,
      outputField,
      job,
      row.transformation_type,
      row.transformation_subtype,
      row.description,
    ]);
    if (!columnEdges.has(id)) {
      columnEdges.set(id, {
        id,
        source: input.id,
        sourceField: inputField,
        target: output.id,
        targetField: outputField,
        job,
        transformationType: row.transformation_type ?? null,
        transformationSubtype: row.transformation_subtype ?? null,
        description: row.description ?? null,
      });
    }
  }

  const warnings = [
    ...new Set(
      [...skipped.values()].map(({ table, row, missing, count }) => {
        const otherValues = Object.entries(row)
          .filter(([key, value]) => !missing.includes(key) && value !== null && value !== undefined)
          .map(([key, value]) => `${key}=${formatValue(value)}`)
          .join(', ');
        const fieldList = missing.map((key) => `"${key}"`).join(', ');
        const rowNoun = count === 1 ? 'row' : 'rows';
        const rowVerb = count === 1 ? 'was' : 'were';
        const fieldNoun = missing.length === 1 ? 'required field' : 'required fields';
        const fieldVerb = missing.length === 1 ? 'is' : 'are';
        return `${count} ${rowNoun} in ${table} ${rowVerb} skipped because ${fieldNoun} ${fieldList} ${fieldVerb} missing${otherValues ? `; other non-null values: ${otherValues}` : ''}.`;
      }),
    ),
  ];

  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    columnEdges: [...columnEdges.values()],
    skippedNodes: [...skippedNodes.values()],
    warnings,
  };
}
