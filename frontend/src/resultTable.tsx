import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  ColumnType,
  Grid,
  type CellRendererParams,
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
import { addRow, deleteRows, editText, isNewRow, revertRows, setCell, type EditValue, type TableEdits } from './tableEdits';
import { TextCellEditor } from './textCellEditor';
import {
  ForeignKeyLinkContext,
  linkTargetLabel,
  referencedRowFilter,
  linkSourceLabel,
  referencingRowsFilter,
  useForeignKeyLinks,
  type CellLink,
  type LinkSource,
} from './foreignKeyLinks';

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

/** Turns on editing: changes are recorded in `edits`, not written anywhere. */
export type GridEditing = {
  edits: TableEdits;
  /** Per result column: whether its cells can be edited. */
  columnEditable: boolean[];
  /** Applies a change to the pending edits; a function, so several in a row (a paste) all count. */
  onChange: (change: (edits: TableEdits) => TableEdits) => void;
};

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
  linkSource,
  editing,
  onCopyText,
  onShownRowCountChange,
}: {
  schema: domain.ResultSchema;
  rows: domain.GetRowsResponse;
  /** The table the rows come from, when known: INSERT statements then name it. */
  sourceTable?: CopyTable;
  /** Where the rows were read: foreign-key cells then link to the rows they point to. */
  linkSource?: LinkSource;
  editing?: GridEditing;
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
  // Callbacks the grid keeps (editable, cellClass, …) read the edits through
  // refs, so the column definitions stay put while edits change.
  const editsRef = useRef(editing?.edits);
  editsRef.current = editing?.edits;
  const onEditRef = useRef(editing?.onChange);
  onEditRef.current = editing?.onChange;
  const editable = Boolean(editing);
  const columnEditableKey = editing?.columnEditable.join(',') ?? '';

  // Foreign-key cells get a link to the row they point to. The renderers read
  // the links and the opener through refs, like the edits.
  const openLink = useContext(ForeignKeyLinkContext);
  const resultLinks = useForeignKeyLinks(openLink ? linkSource : undefined, schema);
  const cellLinks = resultLinks.outgoing;
  const linkedColumnsKey = [...cellLinks.keys()].sort((a, b) => a - b).join(',');
  const openCellLinkRef = useRef<(cellLink: CellLink, rowId: string) => void>(() => { });
  openCellLinkRef.current = (cellLink, rowId) => {
    const gridRow = rowData.find((candidate) => candidate[ROW_ID_KEY] === rowId);
    if (!gridRow || !openLink || !linkSource) {
      return;
    }
    const filter = referencedRowFilter(cellLink, (index) => gridRow[columnKey(index)]);
    if (filter) {
      openLink({
        ...linkSource,
        schema: cellLink.link.referencedSchema,
        table: cellLink.link.referencedTable,
        filter,
      });
    }
  };
  /** Opens the rows that point to a row, by its values as loaded (not as edited). */
  function openReferencingRows(cellLink: CellLink, rowId: string) {
    const loaded = loadedRowsRef.current.get(rowId);
    const filter = loaded ? referencingRowsFilter(cellLink, (index) => loaded[index]) : null;
    if (filter && openLink && linkSource) {
      openLink({ ...linkSource, schema: cellLink.link.schema, table: cellLink.link.table, filter });
    }
  }
  const cellLinksRef = useRef(cellLinks);
  cellLinksRef.current = cellLinks;

  // The loaded rows, as they came: an edit back to the original value is dropped.
  const loadedRows = useMemo(() => {
    const byID = new Map<string, unknown[]>();
    rows.rows.forEach((row, rowIndex) => byID.set(resultRowID(rows, rowIndex), row));
    return byID;
  }, [rows]);
  const loadedRowsRef = useRef(loadedRows);
  loadedRowsRef.current = loadedRows;

  const columnDefs = useMemo<ReactColDef[]>(() => {
    const columnEditable = columnEditableKey.split(',').map((value) => value === 'true');
    const linkedColumns = new Set(linkedColumnsKey ? linkedColumnsKey.split(',').map(Number) : []);
    return schema.columns.map((column, columnIndex) => {
      const def: ReactColDef = {
        colId: `result-column-${columnIndex}`,
        key: columnKey(columnIndex),
        label: column.name,
        type: gridColumnType(column.type.category),
        headerTooltip: column.type.dbTypeName
          ? `${column.name} (${column.type.dbTypeName})`
          : column.name,
        valueFormatter: ({ value, row }) => (
          // A new row's untouched cell takes the column's default.
          value === undefined && isNewRow(String(row?.id ?? '')) ? 'DEFAULT' : formatCell(value, column.type.category)
        ),
      };
      if (linkedColumns.has(columnIndex)) {
        def.cellRenderer = (params: CellRendererParams<GridRow>) => (
          <LinkedCell
            params={params}
            columnIndex={columnIndex}
            cellLinksRef={cellLinksRef}
            onOpen={(cellLink) => openCellLinkRef.current(cellLink, params.rowId)}
          />
        );
      }
      if (!editable || !columnEditable[columnIndex]) {
        return def;
      }
      return {
        ...def,
        editable: ({ node }) => !editsRef.current?.deletes.includes(String(node.id)),
        cellEditor: TextCellEditor,
        valueSetter: ({ node, newValue }) => {
          const rowID = String(node.id);
          const value: EditValue = newValue === null || newValue === undefined ? null : editText(newValue);
          const original = loadedRowsRef.current.get(rowID)?.[columnIndex];
          onEditRef.current?.((edits) => setCell(edits, rowID, columnIndex, value, original));
          // The edit lands through new row data, not by writing the grid's copy.
          return false;
        },
        cellClass: ({ rowId }) => {
          const edits = editsRef.current;
          if (isNewRow(rowId)) {
            return edits?.inserts.find((row) => row.id === rowId)?.values[columnIndex] !== undefined ? 'cell-edited' : null;
          }
          return edits?.updates[rowId]?.[columnIndex] !== undefined ? 'cell-edited' : null;
        },
      };
    });
  }, [schema.columns, editable, columnEditableKey, linkedColumnsKey]);

  const rowData = useMemo(() => {
    const loaded = rows.rows.map((row, rowIndex) => {
      const rowID = resultRowID(rows, rowIndex);
      const gridRow: Record<string, unknown> = { [ROW_ID_KEY]: rowID };
      const cells = editing?.edits.updates[rowID];
      schema.columns.forEach((_, columnIndex) => {
        const edited = cells?.[columnIndex];
        gridRow[columnKey(columnIndex)] = edited !== undefined ? edited : row[columnIndex];
      });
      return gridRow;
    });
    const added = (editing?.edits.inserts ?? []).map((insert) => {
      const gridRow: Record<string, unknown> = { [ROW_ID_KEY]: insert.id };
      schema.columns.forEach((_, columnIndex) => {
        gridRow[columnKey(columnIndex)] = insert.values[columnIndex];
      });
      return gridRow;
    });
    return [...loaded, ...added];
  }, [rows, schema.columns, editing?.edits.updates, editing?.edits.inserts]);

  // Row classes (deleted, new) depend on the edits, which the grid can't see: repaint.
  const deletesKey = editing?.edits.deletes.join(',') ?? '';
  useEffect(() => {
    apiRef.current?.redrawRows();
  }, [deletesKey, editing?.edits.updates, editing?.edits.inserts]);

  // A row just added (from the menu or the toolbar): bring it into view and
  // focus its first editable cell.
  const knownNewRowsRef = useRef(new Set((editing?.edits.inserts ?? []).map((row) => row.id)));
  useEffect(() => {
    const inserts = editing?.edits.inserts ?? [];
    const added = inserts.find((row) => !knownNewRowsRef.current.has(row.id));
    knownNewRowsRef.current = new Set(inserts.map((row) => row.id));
    const api = apiRef.current;
    if (!added || !api) {
      return;
    }
    const rowID = added.id;
    api.ensureRowVisible(rowID);
    const firstEditable = editing?.columnEditable.findIndex(Boolean) ?? -1;
    if (firstEditable >= 0) {
      // Focused, not opened: the first column is often an id best left to its default.
      api.setFocusedCell({ rowId: rowID, colId: `result-column-${firstEditable}` });
    }
  }, [rowData, editing?.edits.inserts, editing?.columnEditable]);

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
    return [
      showValue,
      ...linkMenuItems(ctx, columnIndex),
      ...referencingMenuItems(ctx),
      ...editMenuItems(ctx),
      { isSeparator: true },
      ...copyMenuItems(ctx, items),
    ];
  }

  /** "Open referenced row" for the clicked cell's foreign keys, or else the row's. */
  function linkMenuItems(ctx: BodyMenuContext, columnIndex: number | null): ReactMenuItem[] {
    const gridRow = rowData.find((candidate) => candidate[ROW_ID_KEY] === ctx.rowId);
    if (!gridRow || cellLinks.size === 0) {
      return [];
    }
    const clicked = columnIndex !== null ? cellLinks.get(columnIndex) ?? [] : [];
    const candidates = clicked.length > 0 ? clicked : [...new Set([...cellLinks.values()].flat())];
    const followable = candidates.filter((cellLink) => referencedRowFilter(cellLink, (index) => gridRow[columnKey(index)]) !== null);
    if (followable.length === 0) {
      return [];
    }
    return followable.map((cellLink) => ({
      id: `openLink:${cellLink.link.name}`,
      label: followable.length === 1 && clicked.length > 0
        ? `Open referenced row in ${linkTargetLabel(cellLink.link)}`
        : `Open referenced row in ${linkTargetLabel(cellLink.link)} (${cellLink.columnIndexes.map((index) => schema.columns[index].name).join(', ')})`,
      onClick: () => openCellLinkRef.current(cellLink, ctx.rowId),
    }));
  }

  /** "Show referencing rows": the rows of other tables (or this one) that point to this row. */
  function referencingMenuItems(ctx: BodyMenuContext): ReactMenuItem[] {
    const loaded = loadedRowsRef.current.get(ctx.rowId); // a new row has nothing pointing to it yet
    if (!loaded || resultLinks.incoming.length === 0) {
      return [];
    }
    const followable = resultLinks.incoming.filter((cellLink) => referencingRowsFilter(cellLink, (index) => loaded[index]) !== null);
    if (followable.length === 0) {
      return [];
    }
    const label = (cellLink: CellLink) => `${linkSourceLabel(cellLink.link)} (${cellLink.link.columnNames.join(', ')})`;
    if (followable.length === 1) {
      return [{
        id: `referencing:${followable[0].link.tableOid}:${followable[0].link.name}`,
        label: `Show referencing rows in ${label(followable[0])}`,
        onClick: () => openReferencingRows(followable[0], ctx.rowId),
      }];
    }
    return [{
      id: 'referencing',
      label: 'Show referencing rows',
      subMenu: followable.map((cellLink) => ({
        id: `referencing:${cellLink.link.tableOid}:${cellLink.link.name}`,
        label: label(cellLink),
        onClick: () => openReferencingRows(cellLink, ctx.rowId),
      })),
    }];
  }

  /** Set to NULL, Add row, Delete and Revert, for the clicked or selected rows. */
  function editMenuItems(ctx: BodyMenuContext): ReactMenuItem[] {
    const api = apiRef.current;
    const edits = editsRef.current;
    const change = onEditRef.current;
    if (!api || !edits || !change || !editing) {
      return [];
    }
    const selection = api.getSelection();
    const rowIDs = selection.selectedRowIds.length > 0 && selection.selectedRowIds.includes(ctx.rowId)
      ? selection.selectedRowIds.map(String)
      : [ctx.rowId];
    const rowsLabel = rowIDs.length === 1 ? 'row' : `${rowIDs.length} rows`;
    const deletedSet = new Set(edits.deletes);
    const changed = rowIDs.some((rowID) => deletedSet.has(rowID) || isNewRow(rowID) || edits.updates[rowID]);

    // NULL goes into the clicked cell, or every cell of a selected range.
    const rangeCells = selection.kind === 'range' && (selection.rangeCells?.length ?? 0) > 1
      ? selection.rangeCells!.map((cell) => ({ rowId: String(cell.rowId), colId: cell.colId }))
      : [];
    const clickedColumn = clickedColumnIndex(api, ctx);
    const nullCells = (rangeCells.length > 0 ? rangeCells : clickedColumn === null ? [] : [{ rowId: ctx.rowId, colId: `result-column-${clickedColumn}` }])
      .map((cell) => ({ rowId: cell.rowId, column: resultColumnIndex(cell.colId) }))
      .filter((cell): cell is { rowId: string; column: number } => (
        cell.column !== null && editing.columnEditable[cell.column] && !deletedSet.has(cell.rowId)
      ));

    return [
      { isSeparator: true },
      {
        id: 'setNull',
        label: nullCells.length > 1 ? `Set ${nullCells.length} cells to NULL` : 'Set to NULL',
        disabled: nullCells.length === 0,
        onClick: () => change((current) => nullCells.reduce(
          (next, cell) => setCell(next, cell.rowId, cell.column, null, loadedRowsRef.current.get(cell.rowId)?.[cell.column]),
          current,
        )),
      },
      {
        id: 'addRow',
        label: 'Add row',
        onClick: () => change((current) => addRow(current).edits),
      },
      {
        id: 'deleteRows',
        label: `Delete ${rowsLabel}`,
        disabled: rowIDs.every((rowID) => deletedSet.has(rowID)),
        onClick: () => change((current) => deleteRows(current, rowIDs)),
      },
      {
        id: 'revertRows',
        label: `Revert ${rowsLabel}`,
        disabled: !changed,
        onClick: () => change((current) => revertRows(current, rowIDs)),
      },
    ];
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
        getRowClass={editable ? ({ rowId }) => (
          editsRef.current?.deletes.includes(rowId) ? 'row-deleted' : isNewRow(rowId) ? 'row-inserted' : null
        ) : undefined}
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

/** The grid's ID for a loaded row: its key from the backend, else its position. */
export function resultRowID(rows: domain.GetRowsResponse, rowIndex: number) {
  return rows.rowKeys?.[rowIndex] || String(rows.start + rowIndex);
}

/** A foreign-key cell: its value, and a link to the row it points to. */
function LinkedCell({
  params,
  columnIndex,
  cellLinksRef,
  onOpen,
}: {
  params: CellRendererParams<GridRow>;
  columnIndex: number;
  cellLinksRef: { current: Map<number, CellLink[]> };
  onOpen: (cellLink: CellLink) => void;
}) {
  const text = params.valueFormatted ?? formatCell(params.value);
  const cellLink = cellLinksRef.current.get(columnIndex)?.[0];
  const row = params.node?.data as GridRow | undefined;
  const filter = cellLink && row ? referencedRowFilter(cellLink, (index) => row[columnKey(index)]) : null;
  if (!cellLink || !filter) {
    // NULL, or a new row's DEFAULT: nothing to follow, aligned like the rest.
    return <span className="linked-cell"><span className="linked-cell-value">{text}</span></span>;
  }
  // Keep the grid from also selecting or editing the cell.
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  return (
    <span className="linked-cell">
      <span className="linked-cell-value">{text}</span>
      <button
        type="button"
        className="cell-link-button"
        tabIndex={-1}
        aria-label={`Open the referenced row in ${linkTargetLabel(cellLink.link)}`}
        title={`Open the referenced row in ${linkTargetLabel(cellLink.link)}`}
        onPointerDown={stop}
        onMouseDown={stop}
        onDoubleClick={stop}
        onClick={(event) => {
          event.stopPropagation();
          event.preventDefault();
          onOpen(cellLink);
        }}
      >
        <ArrowUpRight size={12} strokeWidth={2.25} />
      </button>
    </span>
  );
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
