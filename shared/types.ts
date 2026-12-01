export type JobNode = {
  id: string;
  type: 'job';
  namespace: string;
  name: string;
  title: string | null;
  description: string | null;
  archetype: string | null;
};

export type DatasetField = {
  name: string;
  type: string | null;
  description: string | null;
  /** True when dataset_field.required is set; false when the column is absent or null. */
  required: boolean;
};

export type DatasetNode = {
  id: string;
  type: 'dataset';
  namespace: string;
  name: string;
  title: string | null;
  description: string | null;
  archetype: string | null;
  fields: DatasetField[];
};

export type LineageNode = JobNode | DatasetNode;

/**
 * A job or dataset row that could not become a node because an identifier was
 * missing. These are listed in the table view so the bad rows are visible, but
 * they have no place in the graph and therefore cannot be browsed or pinned.
 */
export type SkippedNode = {
  id: string;
  type: 'job' | 'dataset';
  /** Present only when the row had a usable value for that identifier. */
  namespace: string | null;
  name: string | null;
  title: string | null;
  description: string | null;
  archetype: string | null;
  /** Identifiers that were missing, using the column names from the schema. */
  missing: string[];
};

/** Create/update/delete marker for a job's output dataset (job_output.crud). */
export type Crud = 'C' | 'U' | 'D';

/** Table-level edge: dataset -> job (input) or job -> dataset (output). */
export type LineageEdge = {
  id: string;
  source: string;
  target: string;
  /** 'io' for job input/output edges, 'view' for a view over a table in the same database. */
  kind: 'io' | 'view';
  /** C, U or D from the optional job_output.crud column; null for input and view edges. */
  crud: Crud | null;
};

/** Column-level edge from an input field to an output field (OpenLineage columnLineage facet). */
export type ColumnEdge = {
  id: string;
  source: string;
  sourceField: string;
  target: string;
  targetField: string;
  /** Job that produces the output field, if known. */
  job: string | null;
  /** DIRECT or INDIRECT. */
  transformationType: string | null;
  /** IDENTITY, TRANSFORMATION, AGGREGATION, JOIN, FILTER, ... */
  transformationSubtype: string | null;
  /** Optional human-friendly note about this column-level edge. */
  description: string | null;
};

export type Graph = {
  nodes: LineageNode[];
  edges: LineageEdge[];
  columnEdges: ColumnEdge[];
  /** Job and dataset rows dropped for a missing identifier, shown in the table view only. */
  skippedNodes: SkippedNode[];
  /** Data-quality problems found while the graph was assembled, in display order. */
  warnings: string[];
};
