import { arrayLiteral } from './copyFormats';
import { quoteIdentifier } from './format';

/**
 * Pending edits to a table's data, made in the grid and not yet applied. Rows are
 * named by their grid row ID; columns by their index in the result.
 */

/** A cell's new value: the text typed (Postgres converts it to the column's type), or NULL. */
export type EditValue = string | null;

export type TableEdits = {
  /** Changed cells of loaded rows: row ID → column index → new value. */
  updates: Record<string, Record<number, EditValue>>;
  /** New rows, in order. A column left out takes its DEFAULT. */
  inserts: { id: string; values: Record<number, EditValue> }[];
  /** Loaded rows to delete. */
  deletes: string[];
  /** Numbers new row IDs. */
  nextInsert: number;
};

export const NEW_ROW_PREFIX = 'new-';

/**
 * The data query selects each key column again as text, under this prefix, so a
 * WHERE clause can name the row exactly (a bigint loses digits as a JS number).
 */
export const KEY_TEXT_PREFIX = '__dbx_key_';

export type EditTable = {
  schema: string;
  name: string;
  /** Result columns, in order (the key text columns excluded). */
  columns: { name: string; editable: boolean }[];
  /** The row key: each column's name and the index of its text copy in a result row. */
  keys: { name: string; textIndex: number }[];
};

export type EditStatement = {
  sql: string;
  /** Rows it must affect; a different count means the row changed since it was loaded. */
  expectRows: number;
  /** For messages, e.g. "UPDATE of id = 12". */
  label: string;
};

export function emptyEdits(): TableEdits {
  return { updates: {}, inserts: [], deletes: [], nextInsert: 1 };
}

export function isNewRow(rowID: string) {
  return rowID.startsWith(NEW_ROW_PREFIX);
}

export function countEdits(edits: TableEdits) {
  const deleted = new Set(edits.deletes);
  const updated = Object.entries(edits.updates).filter(([rowID, cells]) => !deleted.has(rowID) && Object.keys(cells).length > 0).length;
  return { updated, inserted: edits.inserts.length, deleted: edits.deletes.length, total: updated + edits.inserts.length + edits.deletes.length };
}

export function hasEdits(edits: TableEdits | undefined) {
  return Boolean(edits) && countEdits(edits!).total > 0;
}

/** Sets one cell. Setting a loaded cell back to its original value drops the edit. */
export function setCell(edits: TableEdits, rowID: string, column: number, value: EditValue, original?: unknown): TableEdits {
  if (isNewRow(rowID)) {
    return {
      ...edits,
      inserts: edits.inserts.map((row) => (row.id === rowID ? { ...row, values: { ...row.values, [column]: value } } : row)),
    };
  }
  const cells = { ...(edits.updates[rowID] ?? {}) };
  if (value === editValueOf(original)) {
    delete cells[column];
  } else {
    cells[column] = value;
  }
  const updates = { ...edits.updates };
  if (Object.keys(cells).length > 0) {
    updates[rowID] = cells;
  } else {
    delete updates[rowID];
  }
  return { ...edits, updates };
}

export function addRow(edits: TableEdits): { edits: TableEdits; rowID: string } {
  const rowID = `${NEW_ROW_PREFIX}${edits.nextInsert}`;
  return {
    rowID,
    edits: { ...edits, inserts: [...edits.inserts, { id: rowID, values: {} }], nextInsert: edits.nextInsert + 1 },
  };
}

/** Marks loaded rows deleted; new rows are simply dropped. */
export function deleteRows(edits: TableEdits, rowIDs: string[]): TableEdits {
  const dropped = new Set(rowIDs.filter(isNewRow));
  const deletes = new Set(edits.deletes);
  rowIDs.filter((rowID) => !isNewRow(rowID)).forEach((rowID) => deletes.add(rowID));
  return { ...edits, inserts: edits.inserts.filter((row) => !dropped.has(row.id)), deletes: [...deletes] };
}

/** Undoes every pending change to the rows: edits, deletion, or (for a new row) the row itself. */
export function revertRows(edits: TableEdits, rowIDs: string[]): TableEdits {
  const reverted = new Set(rowIDs);
  const updates = { ...edits.updates };
  rowIDs.forEach((rowID) => delete updates[rowID]);
  return {
    ...edits,
    updates,
    deletes: edits.deletes.filter((rowID) => !reverted.has(rowID)),
    inserts: edits.inserts.filter((row) => !reverted.has(row.id)),
  };
}

/**
 * The statements that apply the edits: deletes, then updates, then inserts. Each
 * UPDATE and DELETE names one row by its key and must affect exactly one row.
 */
export function editStatements(table: EditTable, edits: TableEdits, rowsByID: Map<string, unknown[]>): EditStatement[] {
  const target = `${quoteIdentifier(table.schema || 'public')}.${quoteIdentifier(table.name)}`;
  const deleted = new Set(edits.deletes);
  const statements: EditStatement[] = [];
  const where = (row: unknown[]) => table.keys
    .map((key) => `${quoteIdentifier(key.name)} = ${quoteText(String(row[key.textIndex]))}`)
    .join(' AND ');
  const keyLabel = (row: unknown[]) => table.keys.map((key) => `${key.name} = ${row[key.textIndex]}`).join(', ');

  for (const rowID of edits.deletes) {
    const row = rowsByID.get(rowID);
    if (row) {
      statements.push({ sql: `DELETE FROM ${target} WHERE ${where(row)};`, expectRows: 1, label: `DELETE of ${keyLabel(row)}` });
    }
  }
  for (const [rowID, cells] of Object.entries(edits.updates)) {
    const row = rowsByID.get(rowID);
    const columns = Object.keys(cells).map(Number).sort((a, b) => a - b);
    if (!row || deleted.has(rowID) || columns.length === 0) {
      continue;
    }
    const assignments = columns.map((column) => `${quoteIdentifier(table.columns[column].name)} = ${literal(cells[column])}`);
    statements.push({ sql: `UPDATE ${target} SET ${assignments.join(', ')} WHERE ${where(row)};`, expectRows: 1, label: `UPDATE of ${keyLabel(row)}` });
  }
  edits.inserts.forEach((insert, index) => {
    const columns = Object.keys(insert.values).map(Number).sort((a, b) => a - b);
    const sql = columns.length === 0
      ? `INSERT INTO ${target} DEFAULT VALUES;`
      : `INSERT INTO ${target} (${columns.map((column) => quoteIdentifier(table.columns[column].name)).join(', ')}) VALUES (${columns.map((column) => literal(insert.values[column])).join(', ')});`;
    statements.push({ sql, expectRows: 1, label: `INSERT of new row ${index + 1}` });
  });
  return statements;
}

/** The text an editor starts from for a loaded value, in Postgres's input syntax. */
export function editText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (Array.isArray(value)) {
    return arrayLiteral(value);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    // Timestamps arrive as ISO 8601; show them as Postgres prints them.
    return value.replace(/^(\d{4,}-\d{2}-\d{2})T(\d{2}:\d{2})/, '$1 $2');
  }
  return String(value);
}

/** A loaded value as an EditValue, to tell whether an edit changed it. */
function editValueOf(value: unknown): EditValue | undefined {
  return value === null || value === undefined ? null : editText(value);
}

function literal(value: EditValue) {
  return value === null ? 'NULL' : quoteText(value);
}

function quoteText(text: string) {
  return `'${text.replace(/'/g, "''")}'`;
}

type EditableInfo = {
  kind: string;
  schema: string;
  name: string;
  columns?: { name: string; identity: string; generated: string }[] | null;
  editability?: { editable: boolean; keyColumns?: string[] | null } | null;
};

type ResultColumns = { columns: { name: string; type: { category: string } }[] };

/**
 * What can be edited in a table's loaded data, or null when nothing can: not a
 * table, no row key, or data loaded without the key text columns. Generated,
 * identity-always and binary columns stay read-only.
 */
export function editTableFor(info: EditableInfo | null | undefined, schema: ResultColumns | null | undefined): { table: EditTable; visibleColumns: number } | null {
  if (!info || info.kind !== 'table' || !info.editability?.editable || !schema) {
    return null;
  }
  const keys = (info.editability.keyColumns ?? []).map((name, index) => ({
    name,
    textIndex: schema.columns.findIndex((column) => column.name === `${KEY_TEXT_PREFIX}${index}`),
  }));
  if (keys.length === 0 || keys.some((key) => key.textIndex < 0)) {
    return null;
  }
  const visibleColumns = Math.min(...keys.map((key) => key.textIndex));
  const tableColumns = new Map((info.columns ?? []).map((column) => [column.name, column]));
  const columns = schema.columns.slice(0, visibleColumns).map((column) => {
    const tableColumn = tableColumns.get(column.name);
    return {
      name: column.name,
      editable: Boolean(tableColumn) && !tableColumn!.generated && tableColumn!.identity !== 'a' && column.type.category !== 'binary',
    };
  });
  return { table: { schema: info.schema, name: info.name, columns, keys }, visibleColumns };
}

/** The extra select-list entries that load the key as text, for editTableFor. */
export function keyTextSelectList(keyColumns: string[]) {
  return keyColumns.map((name, index) => `${quoteIdentifier(name)}::text AS ${quoteIdentifier(`${KEY_TEXT_PREFIX}${index}`)}`);
}
