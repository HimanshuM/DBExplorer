import { type EditorTab } from './types';

export const initialSQL = `SELECT *
FROM pg_catalog.pg_tables
WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
ORDER BY schemaname, tablename
LIMIT 100;`;

export const terminalStatuses = new Set(['succeeded', 'failed', 'canceled']);

export function createEditorTab(index: number, profileID = '', database = ''): EditorTab {
  const sql = initialSQL;
  return {
    id: `query_${index}`,
    title: `Query ${index}`,
    path: '',
    profileID,
    database,
    sql,
    savedSQL: sql,
    job: null,
    activeJobID: '',
    result: { schema: null, rows: null },
    resultTabs: [],
    activeResultTabID: '',
    running: false,
    error: '',
  };
}

/** A query tab's name as shown: the script's file name without ".sql". */
export function tabDisplayTitle(tab: Pick<EditorTab, 'title'>) {
  return tab.title.replace(/\.sql$/i, '');
}

/** Tooltip for a query tab: where its script lives (scripts save automatically). */
export function tabTooltip(tab: Pick<EditorTab, 'title' | 'path'>) {
  return tab.path ? tab.path : `${tabDisplayTitle(tab)} (saved automatically once edited)`;
}
