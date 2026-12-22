import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  ColumnType,
  Grid,
  themeDark,
  type BodyMenuContext,
  type IGridAPI,
  type ReactColDef,
  type ReactMenuItem,
} from '@agility-workbench/react-grid';
import { domain } from '../wailsjs/go/models';
import { COPY_FORMAT_LABELS, formatRows, type CopyColumn, type CopyFormat, type CopyTable } from './copyFormats';
import { formatDuration } from './format';
import { ValuePanel, type ValuePanelMode } from './valuePanel';

const ROW_ID_KEY = '__dbExplorerRowId';

const resultGridTheme = themeDark.withParams({
  accentColor: '#5e7ce2',
  backgroundColor: '#101318',
  headerBackgroundColor: '#1a2029',
  textColor: '#d7dde8',
  mutedTextColor: '#8b96a8',
  borderColor: '#272d37',
  rowHoverColor: '#1c232d',
  rowAltBackgroundColor: '#131820',
  selectedBackgroundColor: '#202b43',
  focusRingColor: '#7fa7ff',
  scrollbarThumbColor: '#3b4554',
  fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontSize: 12,
  headerFontWeight: 600,
  rowHeight: 29,
  cellHorizontalPadding: 8,
  cellVerticalPadding: 0,
});

type GridRow = Record<string, unknown>;

/** Shows or hides the value panel (Ctrl+I, or Cmd+I on macOS). */
const VALUE_PANEL_CHORD = 'mod+i';

const VALUE_PANEL_WIDTH_STORAGE_KEY = 'db-explorer:value-panel-width:v1';
const DEFAULT_VALUE_PANEL_WIDTH = 380;
const MIN_VALUE_PANEL_WIDTH = 240;
/** The grid keeps at least this much room beside the panel. */
const MIN_GRID_WIDTH = 240;
const RESIZE_KEYBOARD_STEP = 16;

function readStoredPanelWidth() {
  const stored = Number(window.localStorage.getItem(VALUE_PANEL_WIDTH_STORAGE_KEY));
  return Number.isFinite(stored) && stored >= MIN_VALUE_PANEL_WIDTH ? stored : DEFAULT_VALUE_PANEL_WIDTH;
}

export function ResultTable({
  schema,
  rows,
  sourceTable,
  onCopyText,
  onShownRowCountChange,
}: {
  schema: domain.ResultSchema;
  rows: domain.GetRowsResponse;
  /** The table the rows come from, when known: INSERT statements then name it. */
  sourceTable?: CopyTable;
  /** Puts text on the clipboard; `summary` says what was copied, e.g. "3 rows as CSV". */
  onCopyText?: (text: string, summary: string) => void;
  /** How many rows the grid's filters let through, or null when they hide none. */
  onShownRowCountChange?: (shown: number | null) => void;
}) {
  const apiRef = useRef<IGridAPI<GridRow> | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelMode, setPanelMode] = useState<ValuePanelMode>('value');
  const [panelWidth, setPanelWidth] = useState(readStoredPanelWidth);
  const tableRef = useRef<HTMLDivElement | null>(null);
  // The cell the value panel shows: the grid's focused cell, or a column picked in the row view.
  const [focus, setFocus] = useState<{ rowId: string; columnIndex: number } | null>(null);
  const columnDefs = useMemo<ReactColDef[]>(() => (
    schema.columns.map((column, columnIndex) => ({
      colId: `result-column-${columnIndex}`,
      key: columnKey(columnIndex),
      label: column.name,
      type: gridColumnType(column.type.category),
      headerTooltip: column.type.dbTypeName
        ? `${column.name} (${column.type.dbTypeName})`
        : column.name,
      valueFormatter: ({ value }) => formatCell(value, column.type.category),
    }))
  ), [schema.columns]);

  const rowData = useMemo(() => (
    rows.rows.map((row, rowIndex) => {
      const absoluteRowIndex = rows.start + rowIndex;
      const gridRow: Record<string, unknown> = {
        [ROW_ID_KEY]: rows.rowKeys?.[rowIndex] || String(absoluteRowIndex),
      };

      schema.columns.forEach((_, columnIndex) => {
        gridRow[columnKey(columnIndex)] = row[columnIndex];
      });

      return gridRow;
    })
  ), [rows.rowKeys, rows.rows, rows.start, schema.columns]);

  function maxPanelWidth() {
    const tableWidth = tableRef.current?.clientWidth ?? window.innerWidth;
    return Math.max(MIN_VALUE_PANEL_WIDTH, tableWidth - MIN_GRID_WIDTH);
  }

  function resizePanel(width: number, save: boolean) {
    const next = Math.round(Math.min(Math.max(width, MIN_VALUE_PANEL_WIDTH), maxPanelWidth()));
    setPanelWidth(next);
    if (save) {
      window.localStorage.setItem(VALUE_PANEL_WIDTH_STORAGE_KEY, String(next));
    }
  }

  function handleResizePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const handle = event.currentTarget;
    // Captured, the pointer keeps the handle's col-resize cursor wherever it goes.
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = panelWidth;
    let width = startWidth;
    const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
      // The panel is on the right: dragging left widens it.
      width = startWidth + startX - moveEvent.clientX;
      resizePanel(width, false);
    };
    const stopResize = () => {
      resizePanel(width, true);
      handle.removeEventListener('pointermove', handlePointerMove);
      handle.removeEventListener('pointerup', stopResize);
      handle.removeEventListener('pointercancel', stopResize);
    };
    handle.addEventListener('pointermove', handlePointerMove);
    handle.addEventListener('pointerup', stopResize);
    handle.addEventListener('pointercancel', stopResize);
  }

  function handleResizeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const widths: Record<string, number> = {
      ArrowLeft: panelWidth + RESIZE_KEYBOARD_STEP,
      ArrowRight: panelWidth - RESIZE_KEYBOARD_STEP,
      Home: MIN_VALUE_PANEL_WIDTH,
      End: maxPanelWidth(),
    };
    if (event.key in widths) {
      event.preventDefault();
      resizePanel(widths[event.key], true);
    }
  }

  // Report how many rows the filters leave (the quick filter or column
  // filters), so the header can say "23 of 100 rows".
  const shownRowCountRef = useRef<number | null>(null);
  const reportShownRows = (api: IGridAPI<GridRow>) => {
    let shown = 0;
    api.forEachNodeAfterFilter((node) => {
      if (node.data) {
        shown += 1;
      }
    });
    const next = shown === rowData.length ? null : shown;
    if (next !== shownRowCountRef.current) {
      shownRowCountRef.current = next;
      onShownRowCountChange?.(next);
    }
  };
  const onShownRowCountChangeRef = useRef(onShownRowCountChange);
  onShownRowCountChangeRef.current = onShownRowCountChange;
  useEffect(() => () => {
    // The table is gone: nothing of it is filtered any more.
    if (shownRowCountRef.current !== null) {
      onShownRowCountChangeRef.current?.(null);
    }
  }, []);

  const focusedRow = useMemo(() => {
    const gridRow = focus ? rowData.find((candidate) => candidate[ROW_ID_KEY] === focus.rowId) : undefined;
    return gridRow ? schema.columns.map((_, index) => gridRow[columnKey(index)]) : null;
  }, [focus, rowData, schema.columns]);

  function bodyMenuItems(ctx: BodyMenuContext, items: ReactMenuItem[]): ReactMenuItem[] {
    const api = apiRef.current;
    const columnIndex = api ? clickedColumnIndex(api, ctx) : null;
    const showValue: ReactMenuItem = {
      id: 'showValue',
      label: panelOpen ? 'Hide value panel' : 'Show value',
      shortcut: VALUE_PANEL_CHORD,
      onClick: () => {
        if (!panelOpen && columnIndex !== null) {
          setFocus({ rowId: ctx.rowId, columnIndex });
        }
        setPanelOpen(!panelOpen);
      },
    };
    return [showValue, { isSeparator: true }, ...copyMenuItems(ctx, items)];
  }

  function copyMenuItems(ctx: BodyMenuContext, items: ReactMenuItem[]): ReactMenuItem[] {
    const api = apiRef.current;
    if (!api || !onCopyText) {
      return items;
    }
    const scope = copyScope(api, ctx);
    if (scope.rows.length === 0 || scope.columnIndexes.length === 0) {
      return items;
    }
    const columns: CopyColumn[] = scope.columnIndexes.map((index) => ({
      name: schema.columns[index].name,
      category: schema.columns[index].type.category,
      dbTypeName: schema.columns[index].type.dbTypeName,
    }));
    const values = scope.rows.map((row) => scope.columnIndexes.map((index) => row[columnKey(index)]));
    const rowCount = `${scope.rows.length} ${scope.rows.length === 1 ? 'row' : 'rows'}`;
    // An IN list is of one column: the selected one, or else the one clicked.
    const inListIndex = scope.columnIndexes.length === 1 ? scope.columnIndexes[0] : clickedColumnIndex(api, ctx);
    const copy = (format: CopyFormat, text: string, what = rowCount) => onCopyText(text, `${what} as ${COPY_FORMAT_LABELS[format].replace(/ \(.*\)$/, '')}`);

    const formats: CopyFormat[] = ['tsv', 'csv', 'markdown', 'json', 'insert'];
    const subMenu: ReactMenuItem[] = formats.map((format) => ({
      id: `copyAs:${format}`,
      label: COPY_FORMAT_LABELS[format],
      onClick: () => copy(format, formatRows(format, columns, values, sourceTable)),
    }));
    if (inListIndex !== null) {
      const column = schema.columns[inListIndex];
      subMenu.splice(4, 0, {
        id: 'copyAs:inList',
        label: `IN list of ${column.name}`,
        onClick: () => copy(
          'inList',
          formatRows(
            'inList',
            [{ name: column.name, category: column.type.category, dbTypeName: column.type.dbTypeName }],
            scope.rows.map((row) => [row[columnKey(inListIndex)]]),
          ),
          `${column.name} of ${rowCount}`,
        ),
      });
    }

    const copyAs: ReactMenuItem = { id: 'copyAs', label: `Copy ${scope.label} as`, left: 'icon-copy', subMenu };
    const afterCopy = items.findIndex((item) => item.id === 'copyWithHeaders');
    const next = [...items];
    next.splice(afterCopy >= 0 ? afterCopy + 1 : next.length, 0, copyAs);
    return next;
  }

  if (schema.columns.length === 0) {
    return <div className="result-placeholder">Query completed without tabular results</div>;
  }

  return (
    <div className="result-table" ref={tableRef}>
      <Grid
        ariaLabel="Query results"
        apiRef={apiRef}
        bodyContextMenu={({ ctx, items }) => bodyMenuItems(ctx, items)}
        onGridReady={(api) => {
          try {
            api.registerShortcut({
              id: 'toggleValuePanel',
              chord: VALUE_PANEL_CHORD,
              label: 'Show or hide the value panel',
              run: () => setPanelOpen((open) => !open),
            });
          } catch (err) {
            // The grid refuses chords it uses itself; the menu item still works.
            console.warn('value panel shortcut not registered:', err);
          }
        }}
        onModelUpdated={() => {
          if (apiRef.current) {
            reportShownRows(apiRef.current);
          }
        }}
        onFocusChanged={({ next }) => {
          const columnIndex = next ? resultColumnIndex(next.colId) : null;
          if (next && columnIndex !== null) {
            setFocus({ rowId: String(next.rowId), columnIndex });
          }
        }}
        className="result-grid"
        rowData={rowData}
        columnDefs={columnDefs}
        rowIdKey={ROW_ID_KEY}
        rowNumbers
        rowSelection
        zebraRows
        autosizeColumnsOnDataChange
        showColumnButtonsOnHover
        maxColumnWidth={420}
        noRowsMessage="Query returned no rows"
        theme={resultGridTheme}
        toolbar={{ quickFilter: true, export: true }}
        // Ctrl+F (the grid's own shortcut) opens the search; the toggle switches it
        // between filtering rows and finding cells, with a match counter.
        quickFilter={{ showBehaviorToggle: true }}
        columnPanel={{ trigger: 'toolbar' }}
        defaultColDef={{
          sortable: true,
          filter: true,
          resizable: true,
          movable: true,
          groupable: false,
          aggregatable: false,
          minWidth: 100,
        }}
      />
      {panelOpen ? (
        <div
          className="resize-handle resize-handle-vertical value-panel-resize"
          role="separator"
          aria-label="Resize value panel"
          aria-orientation="vertical"
          aria-valuemin={MIN_VALUE_PANEL_WIDTH}
          aria-valuemax={maxPanelWidth()}
          aria-valuenow={panelWidth}
          title="Drag to resize; double-click to reset"
          tabIndex={0}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
          onDoubleClick={() => resizePanel(DEFAULT_VALUE_PANEL_WIDTH, true)}
        />
      ) : null}
      {panelOpen ? (
        <ValuePanel
          width={panelWidth}
          columns={schema.columns}
          row={focusedRow}
          columnIndex={focus?.columnIndex ?? null}
          mode={panelMode}
          onModeChange={setPanelMode}
          onColumnChange={(columnIndex) => setFocus((current) => (current ? { ...current, columnIndex } : current))}
          onCopyText={onCopyText}
          onClose={() => setPanelOpen(false)}
        />
      ) : null}
    </div>
  );
}

export function resultLabel(rows: domain.GetRowsResponse, job?: domain.JobSummary | null, shown?: number | null) {
  const duration = formatDuration(job?.startedAt, job?.endedAt);
  const durationSuffix = duration ? ` in ${duration}` : '';
  if (shown !== null && shown !== undefined) {
    // The grid filters the rows it holds; past the preview limit that is only the loaded ones.
    return rows.rowCountKnown
      ? `Results: ${shown.toLocaleString()} of ${rows.rowCount.toLocaleString()} rows`
      : `Results: ${shown.toLocaleString()} of ${rows.rows.length.toLocaleString()} loaded`;
  }
  if (rows.rowCountKnown) {
    return `Results: ${rows.rowCount} rows${durationSuffix}`;
  }
  return `Results: ${rows.rows.length} loaded${durationSuffix}`;
}

function formatCell(value: unknown, category?: string) {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (category === 'datetime' && typeof value === 'string') {
    // The backend sends ISO 8601 (which the grid can sort and filter); show it
    // the way Postgres prints it: a space instead of the "T".
    return value.replace(/^(\d{4,}-\d{2}-\d{2})T/, '$1 ');
  }
  if (value instanceof Uint8Array) {
    return `<${value.byteLength} bytes>`;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * What "Copy as" copies, in the order the grid shows it: the selected rows, or
 * else a selected range of cells, or else selected columns, or else every row
 * the filter lets through. Columns are the visible ones unless a range or
 * columns are selected.
 */
function copyScope(api: IGridAPI<GridRow>, ctx: BodyMenuContext) {
  const visibleColumnIDs = api.getColumns().filter((column) => !column.hidden).map((column) => column.colId);
  const shownRows: GridRow[] = [];
  const shownRowIDs: string[] = [];
  api.forEachNodeAfterFilterAndSort((node) => {
    if (node.data) {
      shownRows.push(node.data);
      shownRowIDs.push(String(node.id));
    }
  });
  const pick = (rowIDs: Set<string>) => shownRows.filter((_, index) => rowIDs.has(shownRowIDs[index]));
  const indexesOf = (colIDs: Iterable<string>) => {
    const wanted = new Set(colIDs);
    return visibleColumnIDs.filter((colID) => wanted.has(colID)).map(resultColumnIndex).filter((index): index is number => index !== null);
  };
  const allColumns = indexesOf(visibleColumnIDs);
  const selection = api.getSelection();

  if (selection.selectedRowIds.length > 0) {
    const rows = pick(new Set(selection.selectedRowIds));
    return { rows, columnIndexes: allColumns, label: rows.length === 1 ? 'selected row' : `${rows.length} selected rows` };
  }
  const cells = selection.rangeCells ?? [];
  if (selection.kind === 'range' && cells.length > 1) {
    const rows = pick(new Set(cells.map((cell) => cell.rowId)));
    return { rows, columnIndexes: indexesOf(cells.map((cell) => cell.colId)), label: 'selection' };
  }
  const selectedColIDs = selection.selectedColIds ?? [];
  if (selection.kind === 'column' && selectedColIDs.length > 0) {
    const columnIndexes = indexesOf(selectedColIDs);
    return { rows: shownRows, columnIndexes, label: columnIndexes.length === 1 ? 'column' : `${columnIndexes.length} columns` };
  }
  return { rows: shownRows, columnIndexes: allColumns, label: shownRows.length === 1 ? 'shown row' : `${shownRows.length} shown rows` };
}

function clickedColumnIndex(api: IGridAPI<GridRow>, ctx: BodyMenuContext) {
  // The menu context names the clicked column by its instance id.
  const column = api.getColumns().find((candidate) => candidate.instanceID === ctx.colId || candidate.colId === ctx.colId);
  return column ? resultColumnIndex(column.colId) : null;
}

function resultColumnIndex(colID: string): number | null {
  const match = /^result-column-(\d+)$/.exec(colID);
  return match ? Number(match[1]) : null;
}

function columnKey(columnIndex: number) {
  return `column_${columnIndex}`;
}

function gridColumnType(category: string) {
  switch (category) {
    case 'number':
      return ColumnType.NUMBER;
    case 'bool':
      return ColumnType.BOOLEAN;
    case 'datetime':
      return ColumnType.DATE;
    default:
      return ColumnType.STRING;
  }
}
