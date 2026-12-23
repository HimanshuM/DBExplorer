import { createContext, useEffect, useMemo, useState } from 'react';
import { domain } from '../wailsjs/go/models';
import { GetForeignKeyLinks } from '../wailsjs/go/api/ExplorerAPI';
import { quoteIdentifier } from './format';

/** Where a result's rows were read: links are looked up in that database. */
export type LinkSource = { profileID: string; database: string };

/**
 * A foreign key with every column of one of its ends in the result, by
 * result column index: the referencing columns for a link to the row it
 * points to, the referenced ones for a link to the rows that point here.
 */
export type CellLink = {
  link: domain.ForeignKeyLink;
  columnIndexes: number[];
};

export type ResultLinks = {
  /** Per result column: the foreign keys it is part of. */
  outgoing: Map<number, CellLink[]>;
  /** The foreign keys into the result's tables. */
  incoming: CellLink[];
};

/** The row a link leads to: a table and the WHERE clause that finds the row. */
export type LinkTarget = {
  profileID: string;
  database: string;
  schema: string;
  table: string;
  filter: string;
};

/** Opens the row a link leads to (provided by the app). */
export const ForeignKeyLinkContext = createContext<((target: LinkTarget) => void) | null>(null);

// Foreign keys change rarely: keep what was read for a while, per table.
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { links: domain.ForeignKeyLink[]; expires: number }>();

function cacheKey(source: LinkSource, tableOID: number) {
  return `${source.profileID}\u0000${source.database}\u0000${tableOID}`;
}

/**
 * The foreign keys that can be followed from a result, both ways. Empty until
 * they are loaded, and for results not read from tables.
 */
export function useForeignKeyLinks(source: LinkSource | undefined, schema: domain.ResultSchema): ResultLinks {
  const tableOIDs = useMemo(
    () => [...new Set(schema.columns.map((column) => column.sourceTable ?? 0).filter((oid) => oid > 0))].sort((a, b) => a - b),
    [schema.columns],
  );
  const oidsKey = tableOIDs.join(',');
  const [links, setLinks] = useState<{ key: string; links: domain.ForeignKeyLink[] }>({ key: '', links: [] });
  const requestKey = source ? `${source.profileID}\u0000${source.database}\u0000${oidsKey}` : '';

  useEffect(() => {
    if (!source || tableOIDs.length === 0) {
      return;
    }
    let cancelled = false;
    const now = Date.now();
    const known: domain.ForeignKeyLink[] = [];
    const missing: number[] = [];
    for (const oid of tableOIDs) {
      const cached = cache.get(cacheKey(source, oid));
      if (cached && cached.expires > now) {
        known.push(...cached.links);
      } else {
        missing.push(oid);
      }
    }
    if (missing.length === 0) {
      setLinks({ key: requestKey, links: known });
      return;
    }
    GetForeignKeyLinks(source.profileID, source.database, missing)
      .then((loaded) => {
        const fetched = (loaded ?? []).map((link) => domain.ForeignKeyLink.createFrom(link));
        const expires = Date.now() + CACHE_TTL_MS;
        for (const oid of missing) {
          cache.set(cacheKey(source, oid), {
            links: fetched.filter((link) => link.tableOid === oid || link.referencedTableOid === oid),
            expires,
          });
        }
        if (!cancelled) {
          setLinks({ key: requestKey, links: [...known, ...fetched] });
        }
      })
      .catch(() => {
        // Links are a convenience: without them the grid works as before.
        if (!cancelled) {
          setLinks({ key: requestKey, links: known });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  return useMemo(() => {
    const current = uniqueLinks(links.key === requestKey ? links.links : []);
    return { outgoing: cellLinksFor(schema, current), incoming: referencingLinksFor(schema, current) };
  }, [schema, links, requestKey]);
}

/** A link between two tables of the result is cached under both. */
function uniqueLinks(links: domain.ForeignKeyLink[]) {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = `${link.tableOid}\u0000${link.name}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function columnIndexesOf(schema: domain.ResultSchema, tableOID: number, numbers: number[]) {
  const indexes = numbers.map((number) => schema.columns.findIndex(
    (column) => column.sourceTable === tableOID && column.sourceColumn === number,
  ));
  return indexes.length > 0 && indexes.every((index) => index >= 0) ? indexes : null;
}

/** The foreign keys into the result's tables whose referenced columns are all in it. */
export function referencingLinksFor(schema: domain.ResultSchema, links: domain.ForeignKeyLink[]): CellLink[] {
  return links.flatMap((link) => {
    const columnIndexes = columnIndexesOf(schema, link.referencedTableOid, link.referencedNumbers ?? []);
    return columnIndexes ? [{ link, columnIndexes }] : [];
  });
}

/** Matches foreign keys to the result columns read from their columns. */
export function cellLinksFor(schema: domain.ResultSchema, links: domain.ForeignKeyLink[]): Map<number, CellLink[]> {
  const byColumn = new Map<number, CellLink[]>();
  for (const link of links) {
    const columnIndexes = columnIndexesOf(schema, link.tableOid, link.columns ?? []);
    if (!columnIndexes) {
      continue; // a column of the key isn't in the result
    }
    const cellLink = { link, columnIndexes };
    for (const index of columnIndexes) {
      byColumn.set(index, [...(byColumn.get(index) ?? []), cellLink]);
    }
  }
  return byColumn;
}

/**
 * The WHERE clause that finds the row a link points to, from the row's
 * values (by result column index), or null when a key value is NULL.
 */
export function referencedRowFilter(cellLink: CellLink, valueAt: (columnIndex: number) => unknown): string | null {
  return keyFilter(cellLink.link.referencedColumns, cellLink.columnIndexes, valueAt);
}

/** The WHERE clause that finds the rows pointing to a row, from an incoming link. */
export function referencingRowsFilter(cellLink: CellLink, valueAt: (columnIndex: number) => unknown): string | null {
  return keyFilter(cellLink.link.columnNames, cellLink.columnIndexes, valueAt);
}

function keyFilter(columns: string[], columnIndexes: number[], valueAt: (columnIndex: number) => unknown): string | null {
  const parts: string[] = [];
  for (let i = 0; i < columnIndexes.length; i += 1) {
    const value = valueAt(columnIndexes[i]);
    if (value === null || value === undefined) {
      return null;
    }
    const column = columns[i];
    // A quoted literal takes the column's type, whatever it is.
    parts.push(`${quoteIdentifier(column)} = ${sqlLiteral(value)}`);
  }
  return parts.join(' and ');
}

function sqlLiteral(value: unknown) {
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `'${text.replace(/'/g, "''")}'`;
}

export function linkTargetLabel(link: domain.ForeignKeyLink) {
  return `${link.referencedSchema}.${link.referencedTable}`;
}

export function linkSourceLabel(link: domain.ForeignKeyLink) {
  return `${link.schema}.${link.table}`;
}
