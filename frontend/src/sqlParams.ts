// Query parameters: `:name` and `$1` placeholders in SQL, filled in with
// values the user gives before a run. Values are substituted as SQL literals,
// so the safety check, dry run, history and the run itself all see the SQL
// that actually runs.

export type SQLParam = {
  /** The placeholder as written: ":customer_id" or "$1". */
  label: string;
  /** Where it occurs in the SQL, in order. */
  occurrences: { start: number; end: number }[];
};

export type SQLParamValue = {
  value: string;
  /** Send NULL, whatever the value says. */
  isNull: boolean;
  /** Insert the value as SQL (now(), 1, 2, 3) instead of quoting it as a string. */
  raw: boolean;
};

export const EMPTY_PARAM_VALUE: SQLParamValue = { value: '', isNull: false, raw: false };

/**
 * Finds the placeholders in a piece of SQL, skipping string literals, quoted
 * identifiers, comments, dollar-quoted bodies (function bodies, DO blocks),
 * `::` casts and array slices such as `arr[lo:hi]`. Named parameters come
 * first in order of appearance, then positional ones by number.
 */
export function findSQLParams(sql: string): SQLParam[] {
  const named = new Map<string, SQLParam>();
  const positional = new Map<number, SQLParam>();
  const add = (map: Map<string | number, SQLParam>, key: string | number, label: string, start: number, end: number) => {
    const param = map.get(key) ?? { label, occurrences: [] };
    param.occurrences.push({ start, end });
    map.set(key, param);
  };

  let bracketDepth = 0;
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
    } else if (char === '/' && next === '*') {
      i = skipBlockComment(sql, i);
    } else if (char === "'") {
      // E'...' strings allow backslash escapes; standard ones only ''.
      const escapes = i > 0 && /[eE]/.test(sql[i - 1]) && !isIdentifierChar(sql[i - 2]);
      i = skipQuoted(sql, i, "'", escapes);
    } else if (char === '"') {
      i = skipQuoted(sql, i, '"', false);
    } else if (char === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      const number = /^\$(\d+)/.exec(sql.slice(i));
      if (tag && !isIdentifierChar(sql[i - 1])) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        i = close === -1 ? sql.length : close + tag[0].length;
      } else if (number && !isIdentifierChar(sql[i - 1])) {
        const end = i + number[0].length;
        add(positional, Number(number[1]), `$${Number(number[1])}`, i, end);
        i = end;
      } else {
        i += 1;
      }
    } else if (char === ':' && next === ':') {
      i += 2; // a cast: value::type
    } else if (char === ':' && next === '=') {
      i += 2; // PL/pgSQL assignment
    } else if (char === ':' && bracketDepth === 0) {
      const name = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(sql.slice(i));
      if (name) {
        const end = i + name[0].length;
        add(named, name[1], name[0], i, end);
        i = end;
      } else {
        i += 1;
      }
    } else {
      if (char === '[') {
        bracketDepth += 1;
      } else if (char === ']' && bracketDepth > 0) {
        bracketDepth -= 1;
      }
      i += 1;
    }
  }

  return [
    ...named.values(),
    ...[...positional.entries()].sort(([left], [right]) => left - right).map(([, param]) => param),
  ];
}

/** The SQL with every placeholder replaced by its value as a literal. */
export function substituteSQLParams(sql: string, params: SQLParam[], values: Record<string, SQLParamValue>): string {
  const replacements = params
    .flatMap((param) => param.occurrences.map((occurrence) => ({ ...occurrence, text: paramLiteral(values[param.label]) })))
    .sort((left, right) => right.start - left.start);
  let result = sql;
  for (const { start, end, text } of replacements) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  return result;
}

export function paramLiteral(value: SQLParamValue | undefined): string {
  if (!value || value.isNull) {
    return 'NULL';
  }
  if (value.raw) {
    return value.value.trim() || 'NULL';
  }
  // Quoted, Postgres reads the literal as the type the context needs, as it
  // would a bound parameter: WHERE id = '42' compares with an integer.
  return `'${value.value.replace(/'/g, "''")}'`;
}

function isIdentifierChar(char: string | undefined) {
  return char !== undefined && /[A-Za-z0-9_$]/.test(char);
}

function skipQuoted(sql: string, start: number, quote: string, backslashEscapes: boolean) {
  let i = start + 1;
  while (i < sql.length) {
    if (backslashEscapes && sql[i] === '\\') {
      i += 2;
    } else if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2; // a doubled quote is an escaped one
      } else {
        return i + 1;
      }
    } else {
      i += 1;
    }
  }
  return sql.length;
}

/** Postgres block comments nest. */
function skipBlockComment(sql: string, start: number) {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    if (sql[i] === '/' && sql[i + 1] === '*') {
      depth += 1;
      i += 2;
    } else if (sql[i] === '*' && sql[i + 1] === '/') {
      depth -= 1;
      i += 2;
      if (depth === 0) {
        return i;
      }
    } else {
      i += 1;
    }
  }
  return sql.length;
}
