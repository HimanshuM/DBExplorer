import type { domain } from '../wailsjs/go/models';

/** A sequential scan reading at least this many rows gets a warning. */
export const BIG_SCAN_ROWS = 10_000;

export type PlanNode = {
  id: number;
  depth: number;
  nodeType: string;
  /** e.g. "Index Scan using customers_pkey on customers c". */
  title: string;
  /** Conditions, keys and other facts worth a line each, such as "Filter: (balance > 100)". */
  details: string[];
  warnings: string[];
  startupCost: number;
  totalCost: number;
  planRows: number;
  /** This node's own cost: its total minus its children's. */
  selfCost: number;
  actual?: {
    /** Milliseconds over all loops. */
    totalTime: number;
    /** Milliseconds over all loops, minus the children's. */
    selfTime: number;
    /** Rows per loop, as Postgres reports them. */
    rows: number;
    loops: number;
  };
  children: PlanNode[];
};

export type ExplainPlan = {
  root: PlanNode;
  /** Every node, depth first, as the tree lists them. */
  nodes: PlanNode[];
  analyzed: boolean;
  planningTime?: number;
  executionTime?: number;
  /** The node that costs the most on its own (time when analyzed, else estimated cost); none for a one-node plan. */
  slowestID?: number;
  /** The plan as Postgres returned it, pretty-printed. */
  json: string;
};

type RawNode = Record<string, unknown> & { Plans?: RawNode[] };

/**
 * Recognises the result of `EXPLAIN (FORMAT JSON) …`: one row, one column named
 * "QUERY PLAN", holding a JSON array whose first entry has a Plan.
 */
export function explainPlanFromResult(
  schema: domain.ResultSchema | null,
  rows: domain.GetRowsResponse | null,
): ExplainPlan | null {
  if (!schema || !rows || schema.columns.length !== 1 || schema.columns[0].name.toUpperCase() !== 'QUERY PLAN') {
    return null;
  }
  if (rows.rows.length !== 1) {
    return null;
  }
  return parseExplainJSON(rows.rows[0][0]);
}

export function parseExplainJSON(value: unknown): ExplainPlan | null {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const top = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | undefined;
  const plan = top?.Plan as RawNode | undefined;
  if (!plan || typeof plan !== 'object' || typeof plan['Node Type'] !== 'string') {
    return null;
  }

  const nodes: PlanNode[] = [];
  const root = buildNode(plan, 0, nodes);
  const analyzed = root.actual !== undefined;
  let slowestID: number | undefined;
  if (nodes.length > 1) {
    const weight = (node: PlanNode) => (analyzed ? node.actual?.selfTime ?? 0 : node.selfCost);
    slowestID = nodes.reduce((best, node) => (weight(node) > weight(best) ? node : best)).id;
  }
  return {
    root,
    nodes,
    analyzed,
    planningTime: numberOrUndefined(top?.['Planning Time']),
    executionTime: numberOrUndefined(top?.['Execution Time']),
    slowestID,
    json: JSON.stringify(parsed, null, 2),
  };
}

function buildNode(raw: RawNode, depth: number, nodes: PlanNode[]): PlanNode {
  const node: PlanNode = {
    id: nodes.length,
    depth,
    nodeType: String(raw['Node Type']),
    title: nodeTitle(raw),
    details: nodeDetails(raw),
    warnings: [],
    startupCost: num(raw['Startup Cost']),
    totalCost: num(raw['Total Cost']),
    planRows: num(raw['Plan Rows']),
    selfCost: 0,
    children: [],
  };
  if (raw['Actual Loops'] !== undefined) {
    const loops = num(raw['Actual Loops']);
    node.actual = {
      totalTime: num(raw['Actual Total Time']) * loops,
      selfTime: 0,
      rows: num(raw['Actual Rows']),
      loops,
    };
  }
  nodes.push(node);
  node.children = (raw.Plans ?? []).map((child) => buildNode(child, depth + 1, nodes));

  // Costs and times include the children's; what's left is the node's own share.
  // Subplans and parallel workers can make the difference negative, so clamp it.
  node.selfCost = Math.max(0, node.totalCost - node.children.reduce((sum, child) => sum + child.totalCost, 0));
  if (node.actual) {
    const childTime = node.children.reduce((sum, child) => sum + (child.actual?.totalTime ?? 0), 0);
    node.actual.selfTime = Math.max(0, node.actual.totalTime - childTime);
  }
  node.warnings = nodeWarnings(raw, node);
  return node;
}

function nodeTitle(raw: RawNode) {
  let title = String(raw['Node Type']);
  const strategy = str(raw.Strategy);
  if (title === 'Aggregate' && strategy && strategy !== 'Plain') {
    title = `${strategy === 'Hashed' ? 'Hash' : strategy === 'Sorted' ? 'Group' : strategy} Aggregate`;
  }
  const joinType = str(raw['Join Type']);
  if (joinType && joinType !== 'Inner') {
    title += ` (${joinType})`;
  }
  const index = str(raw['Index Name']);
  if (index) {
    title += ` using ${index}`;
  }
  const relation = str(raw['Relation Name']) || str(raw['CTE Name']) || str(raw['Function Name']);
  if (relation) {
    const alias = str(raw.Alias);
    title += ` on ${relation}${alias && alias !== relation ? ` ${alias}` : ''}`;
  }
  const relationship = str(raw['Parent Relationship']);
  if (relationship === 'InitPlan' || relationship === 'SubPlan') {
    title = `${str(raw['Subplan Name']) || relationship}: ${title}`;
  }
  return title;
}

const DETAIL_KEYS = [
  'Index Cond',
  'Recheck Cond',
  'Hash Cond',
  'Merge Cond',
  'Join Filter',
  'Filter',
  'Sort Key',
  'Group Key',
  'Presorted Key',
  'Cache Key',
] as const;

function nodeDetails(raw: RawNode) {
  const details: string[] = [];
  for (const key of DETAIL_KEYS) {
    const value = raw[key];
    if (value === undefined || value === '') {
      continue;
    }
    details.push(`${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  }
  for (const key of ['Rows Removed by Filter', 'Rows Removed by Join Filter', 'Rows Removed by Index Recheck', 'Heap Fetches']) {
    if (num(raw[key]) > 0) {
      details.push(`${key}: ${formatCount(num(raw[key]))}`);
    }
  }
  if (raw['Sort Method']) {
    details.push(`Sort Method: ${raw['Sort Method']}${raw['Sort Space Used'] !== undefined ? `, ${raw['Sort Space Used']} kB ${String(raw['Sort Space Type'] ?? '').toLowerCase()}`.trimEnd() : ''}`);
  }
  if (raw['Workers Planned'] !== undefined) {
    details.push(`Workers: ${raw['Workers Launched'] ?? '?'} launched of ${raw['Workers Planned']} planned`);
  }
  const hit = num(raw['Shared Hit Blocks']);
  const read = num(raw['Shared Read Blocks']);
  if (hit > 0 || read > 0) {
    details.push(`Buffers: shared hit ${formatCount(hit)}, read ${formatCount(read)}`);
  }
  return details;
}

function nodeWarnings(raw: RawNode, node: PlanNode) {
  const warnings: string[] = [];
  if (node.nodeType === 'Seq Scan' || node.nodeType === 'Parallel Seq Scan') {
    const filtered = raw.Filter !== undefined;
    // Rows read per loop: when analyzed, the rows kept plus the ones the filter dropped;
    // otherwise the estimate, which without a filter is the table's size.
    const scanned = node.actual
      ? node.actual.rows + num(raw['Rows Removed by Filter'])
      : node.planRows;
    if (scanned >= BIG_SCAN_ROWS) {
      const exact = node.actual !== undefined || !filtered;
      warnings.push(
        `Sequential scan reads ${exact ? '' : 'at least '}${formatCount(scanned)} rows`
        + (filtered ? '; an index on the filtered columns may help' : ''),
      );
    }
  }
  if (node.actual && node.actual.loops > 0) {
    const estimated = node.planRows;
    const actual = node.actual.rows;
    const ratio = Math.max(estimated, 1) / Math.max(actual, 1);
    if ((ratio >= 10 || ratio <= 0.1) && Math.abs(estimated - actual) >= 100) {
      warnings.push(`Row estimate is off: ${formatCount(estimated)} expected, ${formatCount(actual)} found; running ANALYZE on the table may help`);
    }
  }
  return warnings;
}

export function formatCount(value: number) {
  return Math.round(value).toLocaleString('en-US');
}

export function formatMs(value: number) {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)} s`;
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(3)} ms`;
}

function num(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function numberOrUndefined(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown) {
  return typeof value === 'string' ? value : '';
}

/**
 * The statement wrapped in EXPLAIN with JSON output. A statement that is already an
 * EXPLAIN runs as written. The newline keeps a leading `--` comment from swallowing it.
 */
export function explainSQL(statement: string, kind: 'plan' | 'analyze') {
  const body = statement.trim().replace(/;\s*$/, '');
  if (/^explain\b/i.test(body)) {
    return body;
  }
  return `EXPLAIN (${kind === 'analyze' ? 'ANALYZE, BUFFERS, FORMAT JSON' : 'FORMAT JSON'})\n${body}`;
}
