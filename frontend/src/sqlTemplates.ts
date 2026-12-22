import { sqlName } from './format';

/** The parts of a table's info the templates need; domain.TableInfo satisfies it. */
export type TemplateTable = {
  schema: string;
  name: string;
  kind: string;
  ddl: string;
  columns: { name: string; identity: string; generated: string; default: string; primaryKey: boolean }[];
  editability: { keyColumns?: string[] | null };
};

export type SQLTemplateKind = 'select' | 'insert' | 'update' | 'delete' | 'create';

/** Every column, one per line: a starting point for picking the ones you need. */
export function selectTemplate(table: TemplateTable) {
  return [
    'SELECT',
    table.columns.map((column) => `    ${sqlName(column.name)}`).join(',\n'),
    `FROM ${qualifiedName(table)};`,
  ].join('\n');
}

/**
 * Columns that are generated, identity or fed by a sequence are left out, since the
 * database fills them. Values are `:name` parameters, so running it asks for them.
 */
export function insertTemplate(table: TemplateTable) {
  const columns = table.columns.filter(isWritable).filter((column) => !isAutoFilled(column));
  const names = paramNames(columns.map((column) => column.name));
  return [
    `INSERT INTO ${qualifiedName(table)} (`,
    columns.map((column) => `    ${sqlName(column.name)}`).join(',\n'),
    ') VALUES (',
    columns.map((column) => `    :${names.get(column.name)}`).join(',\n'),
    ');',
  ].join('\n');
}

/** Sets every writable column except the key, which identifies the row in WHERE. */
export function updateTemplate(table: TemplateTable) {
  const keys = keyColumns(table);
  const columns = table.columns.filter(isWritable).filter((column) => !keys.includes(column.name));
  const names = paramNames([...keys, ...columns.map((column) => column.name)]);
  return [
    `UPDATE ${qualifiedName(table)}`,
    'SET',
    columns.map((column) => `    ${sqlName(column.name)} = :${names.get(column.name)}`).join(',\n'),
    whereClause(keys, names),
  ].join('\n');
}

export function deleteTemplate(table: TemplateTable) {
  const keys = keyColumns(table);
  return [`DELETE FROM ${qualifiedName(table)}`, whereClause(keys, paramNames(keys))].join('\n');
}

export function sqlTemplate(kind: SQLTemplateKind, table: TemplateTable) {
  switch (kind) {
    case 'select':
      return selectTemplate(table);
    case 'insert':
      return insertTemplate(table);
    case 'update':
      return updateTemplate(table);
    case 'delete':
      return deleteTemplate(table);
    case 'create':
      return table.ddl.trim();
  }
}

/** The key columns, or none: then WHERE is `false`, so running the template unedited changes nothing. */
function whereClause(keys: string[], names: Map<string, string>) {
  if (keys.length === 0) {
    return '-- No primary key or unique NOT NULL index: replace false with a condition.\nWHERE false;';
  }
  return `WHERE ${keys.map((key) => `${sqlName(key)} = :${names.get(key)}`).join('\n  AND ')};`;
}

function keyColumns(table: TemplateTable) {
  const keys = table.editability.keyColumns ?? [];
  if (keys.length > 0) {
    return keys;
  }
  return table.columns.filter((column) => column.primaryKey).map((column) => column.name);
}

function qualifiedName(table: TemplateTable) {
  return `${sqlName(table.schema || 'public')}.${sqlName(table.name)}`;
}

/** Generated columns can't be written at all. */
function isWritable(column: TemplateTable['columns'][number]) {
  return !column.generated;
}

function isAutoFilled(column: TemplateTable['columns'][number]) {
  return Boolean(column.identity) || /^nextval\(/i.test(column.default);
}

/** A parameter name for each column: the column name, made a valid `:name` and unique. */
function paramNames(columns: string[]) {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const column of columns) {
    if (names.has(column)) {
      continue;
    }
    let base = column.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'value';
    if (/^[0-9]/.test(base)) {
      base = `_${base}`;
    }
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) {
      name = `${base}_${suffix}`;
    }
    used.add(name.toLowerCase());
    names.set(column, name);
  }
  return names;
}
