import { Copy, Rows3, TextCursorInput, X } from 'lucide-react';
import { domain } from '../wailsjs/go/models';

export type ValuePanelMode = 'value' | 'row';

/** How much of a bytea value the hex dump shows. */
const HEX_DUMP_BYTES = 4096;

/**
 * A side panel beside the results grid: the focused cell's whole value (long
 * text wrapped, JSON pretty-printed, arrays as a list), or every column of the
 * focused row.
 */
export function ValuePanel({
  width,
  columns,
  row,
  columnIndex,
  mode,
  onModeChange,
  onColumnChange,
  onCopyText,
  onClose,
}: {
  /** Width in pixels; the stylesheet still leaves the grid some room. */
  width: number;
  columns: domain.ColumnDef[];
  /** The focused row's values, in schema order; null when no cell is focused. */
  row: unknown[] | null;
  columnIndex: number | null;
  mode: ValuePanelMode;
  onModeChange: (mode: ValuePanelMode) => void;
  /** Show this column's value (from a click in the row view). */
  onColumnChange: (columnIndex: number) => void;
  onCopyText?: (text: string, summary: string) => void;
  onClose: () => void;
}) {
  const column = columnIndex !== null ? columns[columnIndex] : undefined;
  const value = row && columnIndex !== null ? row[columnIndex] : undefined;
  const view = row && column ? describeValue(value, column) : null;

  return (
    <aside className="value-panel" aria-label="Value panel" style={{ flexBasis: width }}>
      <header className="pane-header value-panel-header">
        <div className="value-panel-modes" role="tablist" aria-label="Show">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'value'}
            className={mode === 'value' ? 'active' : ''}
            onClick={() => onModeChange('value')}
          >
            <TextCursorInput size={13} strokeWidth={2} /> Value
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'row'}
            className={mode === 'row' ? 'active' : ''}
            onClick={() => onModeChange('row')}
          >
            <Rows3 size={13} strokeWidth={2} /> Row
          </button>
        </div>
        <div className="pane-header-actions">
          {mode === 'value' && view && onCopyText ? (
            <button
              type="button"
              aria-label="Copy value"
              title="Copy value"
              disabled={value == null}
              onClick={() => onCopyText(view.copyText, `the value of ${column!.name}`)}
            >
              <Copy size={14} strokeWidth={2} />
            </button>
          ) : null}
          {mode === 'row' && row && onCopyText ? (
            <button
              type="button"
              aria-label="Copy row as JSON"
              title="Copy row as JSON"
              onClick={() => onCopyText(rowJSON(columns, row), 'the row as JSON')}
            >
              <Copy size={14} strokeWidth={2} />
            </button>
          ) : null}
          <button type="button" aria-label="Close value panel" title="Close (Ctrl+I)" onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      </header>
      {!row ? (
        <div className="value-panel-empty">Select a cell to see its value.</div>
      ) : mode === 'row' ? (
        <dl className="value-panel-row">
          {columns.map((rowColumn, index) => {
            const rowView = describeValue(row[index], rowColumn);
            return (
              <div
                key={index}
                className={`value-panel-field${index === columnIndex ? ' focused' : ''}`}
                onClick={() => {
                  onColumnChange(index);
                  onModeChange('value');
                }}
                title={`Show the whole value of ${rowColumn.name}`}
              >
                <dt>
                  <span>{rowColumn.name}</span>
                  <small>{typeName(rowColumn)}</small>
                </dt>
                <dd className={row[index] == null ? 'value-null' : ''}>{rowView.summaryText}</dd>
              </div>
            );
          })}
        </dl>
      ) : view && column ? (
        <div className="value-panel-value">
          <div className="value-panel-meta">
            <strong>{column.name}</strong>
            <span>{[typeName(column), view.meta].filter(Boolean).join(' · ')}</span>
          </div>
          {view.items ? (
            <ol className="value-panel-list" start={1}>
              {view.items.map((item, index) => (
                <li key={index} className={item === null ? 'value-null' : ''}>
                  <span className="value-panel-index">{index + 1}</span>
                  <pre>{item ?? 'NULL'}</pre>
                </li>
              ))}
            </ol>
          ) : (
            <pre className={`value-panel-text${value == null ? ' value-null' : ''}${view.code ? ' code' : ''}`}>
              {view.fullText}
            </pre>
          )}
        </div>
      ) : (
        <div className="value-panel-empty">Select a cell to see its value.</div>
      )}
    </aside>
  );
}

type ValueView = {
  /** The whole value as shown in the value view. */
  fullText: string;
  /** One line for the row view. */
  summaryText: string;
  /** What the copy button copies. */
  copyText: string;
  /** Size details: characters, keys, elements or bytes. */
  meta: string;
  /** Array elements, shown as a numbered list. */
  items?: (string | null)[];
  /** Monospaced: JSON and hex dumps. */
  code?: boolean;
};

export function describeValue(value: unknown, column: domain.ColumnDef): ValueView {
  if (value == null) {
    return { fullText: 'NULL', summaryText: 'NULL', copyText: '', meta: '' };
  }
  const category = column.type.category;

  if (Array.isArray(value)) {
    const items = value.map((element) => (element == null ? null : elementText(element)));
    const json = JSON.stringify(value);
    return {
      fullText: json,
      summaryText: summary(json),
      copyText: JSON.stringify(value, null, 2),
      meta: count(value.length, 'element'),
      items,
    };
  }

  if (category === 'binary' && typeof value === 'string') {
    const bytes = base64Bytes(value);
    const dump = hexDump(bytes.subarray(0, HEX_DUMP_BYTES));
    const truncated = bytes.length > HEX_DUMP_BYTES ? `\n… ${bytes.length - HEX_DUMP_BYTES} more bytes` : '';
    return {
      fullText: dump + truncated,
      summaryText: `<${count(bytes.length, 'byte')}>`,
      copyText: `\\x${hex(bytes)}`,
      meta: count(bytes.length, 'byte'),
      code: true,
    };
  }

  const json = jsonValue(value, category);
  if (json !== undefined) {
    const pretty = JSON.stringify(json, null, 2);
    const size = Array.isArray(json)
      ? count(json.length, 'element')
      : json && typeof json === 'object'
        ? count(Object.keys(json).length, 'key')
        : '';
    return { fullText: pretty, summaryText: summary(JSON.stringify(json)), copyText: pretty, meta: size, code: true };
  }

  const text = category === 'datetime' && typeof value === 'string'
    ? value.replace(/^(\d{4,}-\d{2}-\d{2})T/, '$1 ')
    : String(value);
  const lines = text.split('\n').length;
  const meta = typeof value === 'string' && category !== 'datetime'
    ? [count(text.length, 'character'), lines > 1 ? count(lines, 'line') : ''].filter(Boolean).join(', ')
    : '';
  return { fullText: text, summaryText: summary(text), copyText: text, meta };
}

/** A JSON column's value, or an object the backend sent; undefined when the value isn't JSON. */
function jsonValue(value: unknown, category: string): unknown {
  if (typeof value === 'object') {
    return value;
  }
  if (category === 'json' && typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function elementText(element: unknown) {
  return typeof element === 'object' ? JSON.stringify(element, null, 2) : String(element);
}

/** The column's type as SQL spells it: pgx names array types with a leading underscore (_int4). */
function typeName(column: domain.ColumnDef) {
  const name = column.type.dbTypeName;
  return name.startsWith('_') ? `${name.slice(1)}[]` : name;
}

function rowJSON(columns: domain.ColumnDef[], row: unknown[]) {
  return JSON.stringify(Object.fromEntries(columns.map((column, index) => [column.name, row[index] ?? null])), null, 2);
}

function summary(text: string) {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

function count(n: number, noun: string) {
  return `${n.toLocaleString()} ${n === 1 ? noun : `${noun}s`}`;
}

function base64Bytes(base64: string) {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return new TextEncoder().encode(base64);
  }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Classic hex dump: offset, 16 bytes in hex, then the printable ASCII. */
function hexDump(bytes: Uint8Array) {
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const chunk = bytes.subarray(offset, offset + 16);
    const hexPart = Array.from(chunk, (byte) => byte.toString(16).padStart(2, '0')).join(' ').padEnd(47);
    const ascii = Array.from(chunk, (byte) => (byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.')).join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hexPart}  ${ascii}`);
  }
  return lines.join('\n');
}
