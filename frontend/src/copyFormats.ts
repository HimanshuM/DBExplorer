// Turns result rows into text for the clipboard: spreadsheet-friendly TSV,
// CSV, a Markdown table, JSON, an SQL IN list or INSERT statements.

import { sqlName } from './format';

export type CopyFormat = 'tsv' | 'csv' | 'markdown' | 'json' | 'inList' | 'insert';

export type CopyColumn = {
  name: string;
  /** The backend's type category: text, number, bool, json, datetime, binary or other. */
  category: string;
  dbTypeName: string;
};

export type CopyTable = { schema?: string; name: string };

export const COPY_FORMAT_LABELS: Record<CopyFormat, string> = {
  tsv: 'TSV (for spreadsheets)',
  csv: 'CSV',
  markdown: 'Markdown table',
  json: 'JSON',
  inList: 'IN list',
  insert: 'INSERT statements',
};

/** The table name INSERT statements use when the rows don't come from one known table. */
export const INSERT_PLACEHOLDER_TABLE = 'table_name';

export function formatRows(
  format: CopyFormat,
  columns: CopyColumn[],
  rows: unknown[][],
  table?: CopyTable,
): string {
  switch (format) {
    case 'tsv':
      return delimited(columns, rows, '\t');
    case 'csv':
      return delimited(columns, rows, ',');
    case 'markdown':
      return markdownTable(columns, rows);
    case 'json':
      return jsonRows(columns, rows);
    case 'inList':
      return inList(columns[0], rows.map((row) => row[0]));
    case 'insert':
      return insertStatements(columns, rows, table);
  }
}

/** Plain text for a cell: what TSV, CSV and Markdown show. NULL is left to the caller. */
function cellText(value: unknown, column: CopyColumn) {
  if (typeof value === 'string') {
    // Timestamps arrive as ISO 8601; copy them the way the grid (and Postgres) shows them.
    return column.category === 'datetime' ? value.replace(/^(\d{4,}-\d{2}-\d{2})T/, '$1 ') : value;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

// RFC 4180 style: a field is quoted only when it holds the delimiter, a quote
// or a line break. Spreadsheets read TSV quoted the same way. NULL is empty.
function delimited(columns: CopyColumn[], rows: unknown[][], delimiter: string) {
  const field = (text: string) =>
    text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  const lines = [columns.map((column) => field(column.name)).join(delimiter)];
  for (const row of rows) {
    lines.push(row.map((value, index) => (value == null ? '' : field(cellText(value, columns[index])))).join(delimiter));
  }
  return lines.join('\n');
}

function markdownTable(columns: CopyColumn[], rows: unknown[][]) {
  const field = (text: string) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [
    line(columns.map((column) => field(column.name))),
    line(columns.map((column) => (column.category === 'number' ? '---:' : '---'))),
    ...rows.map((row) => line(row.map((value, index) => (value == null ? 'NULL' : field(cellText(value, columns[index])))))),
  ].join('\n');
}

function jsonRows(columns: CopyColumn[], rows: unknown[][]) {
  // A query can return two columns with the same name (e.g. a join's two "id"s);
  // JSON keys must differ, so later ones get a suffix: id, id_2.
  const seen = new Map<string, number>();
  const keys = columns.map((column) => {
    const count = (seen.get(column.name) ?? 0) + 1;
    seen.set(column.name, count);
    return count === 1 ? column.name : `${column.name}_${count}`;
  });
  const objects = rows.map((row) => Object.fromEntries(row.map((value, index) => [keys[index], jsonValue(value, columns[index])])));
  return JSON.stringify(objects, null, 2);
}

function jsonValue(value: unknown, column: CopyColumn) {
  // Numerics arrive as strings so that no precision is lost; keep them as JSON
  // numbers only when that is exact.
  if (column.category === 'number' && typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number) && String(number) === value) {
      return number;
    }
  }
  return value ?? null;
}

/** `(1, 2, 3)` of one column's distinct values; NULLs are left out because `IN (NULL)` matches nothing. */
function inList(column: CopyColumn | undefined, values: unknown[]) {
  if (!column) {
    return '()';
  }
  const literals = [...new Set(values.filter((value) => value != null).map((value) => sqlLiteral(value, column)))];
  return `(${literals.join(', ')})`;
}

function insertStatements(columns: CopyColumn[], rows: unknown[][], table?: CopyTable) {
  const target = table
    ? [table.schema, table.name].filter(Boolean).map((part) => sqlName(part!)).join('.')
    : INSERT_PLACEHOLDER_TABLE;
  const columnList = columns.map((column) => sqlName(column.name)).join(', ');
  return rows
    .map((row) => `INSERT INTO ${target} (${columnList}) VALUES (${row.map((value, index) => sqlLiteral(value, columns[index])).join(', ')});`)
    .join('\n');
}

/**
 * A Postgres literal for a result value. Quoted literals carry no cast: in an
 * INSERT or an IN list Postgres converts them to the column's type.
 */
export function sqlLiteral(value: unknown, column: CopyColumn): string {
  if (value == null) {
    return 'NULL';
  }
  if (Array.isArray(value)) {
    return quoteString(arrayLiteral(value));
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    // NaN and Infinity have no bare literal; quoted, numeric and float columns accept them.
    return Number.isFinite(Number(value)) ? String(value) : quoteString(String(value));
  }
  if (column.category === 'number' && typeof value === 'string' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value)) {
    return value;
  }
  if (column.category === 'binary' && typeof value === 'string') {
    // bytea arrives base64-encoded.
    return `decode(${quoteString(value)}, 'base64')`;
  }
  if (typeof value === 'object') {
    return quoteString(JSON.stringify(value));
  }
  return quoteString(column.category === 'datetime' ? cellText(value, column) : String(value));
}

/** Postgres's array input syntax, e.g. {1,NULL,"a b"}, so the column's type parses the elements. */
export function arrayLiteral(values: unknown[]): string {
  const element = (value: unknown): string => {
    if (value == null) {
      return 'NULL';
    }
    if (Array.isArray(value)) {
      return arrayLiteral(value);
    }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return `"${text.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
  };
  return `{${values.map(element).join(',')}}`;
}

function quoteString(text: string) {
  return `'${text.replace(/'/g, "''")}'`;
}
