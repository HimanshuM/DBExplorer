import { ChevronDown, ChevronRight, CircleAlert, LoaderCircle, MoreHorizontal } from 'lucide-react';
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react';
import { domain } from '../wailsjs/go/models';
import { iconForColumnMarker, iconForExplorerKind } from './objectIcons';
import { EnvironmentBadge } from './environment';
import { describeConnectionError } from './connectionErrors';
import { type ExplorerTreeNode, type ExplorerTreeNodeKind } from './types';

const CONNECTION_DRAG_MIME = 'application/x-dbx-connection-profile';
const INDENT = 12;

/** A visible row: the node, its depth and its parent, in display order. */
type TreeRow = { node: ExplorerTreeNode; depth: number; parentID: string };

export function ExplorerTree({
  nodes,
  filter = '',
  selectedProfileID,
  selectedNodeID,
  onNodeClick,
  onNodeActivate,
  onNodeToggle,
  onNodeRetry,
  onNodeContextMenu,
  onMoveConnectionToFolder,
  onMoveConnectionToRoot,
  describeNode,
}: {
  nodes: ExplorerTreeNode[];
  filter?: string;
  selectedProfileID: string;
  selectedNodeID: string;
  onNodeClick: (node: ExplorerTreeNode) => void;
  /** Double-click, or Enter on a node whose click only selects (columns). */
  onNodeActivate?: (node: ExplorerTreeNode) => void;
  onNodeToggle: (node: ExplorerTreeNode) => void;
  onNodeRetry: (node: ExplorerTreeNode) => void;
  onNodeContextMenu: (node: ExplorerTreeNode, x: number, y: number, returnFocus: HTMLElement | null) => void;
  onMoveConnectionToFolder?: (profileID: string, folder: string) => void;
  onMoveConnectionToRoot?: (profileID: string) => void;
  /** Tooltip for a row, e.g. a connection's user@host:port/database. */
  describeNode?: (node: ExplorerTreeNode) => string | undefined;
}) {
  const [draggedProfileID, setDraggedProfileID] = useState('');
  const [dropTargetNodeID, setDropTargetNodeID] = useState('');
  const [focusedID, setFocusedID] = useState('');
  const treeRef = useRef<HTMLDivElement>(null);
  const rootDropActive = Boolean(draggedProfileID && dropTargetNodeID === 'root');
  const query = filter.trim().toLowerCase();

  const visibleNodes = useMemo(() => (query ? filterExplorerNodes(nodes, query) : nodes), [nodes, query]);
  const rows = useMemo(() => flattenVisible(visibleNodes), [visibleNodes]);
  const tabStopID = rows.some((row) => row.node.id === focusedID)
    ? focusedID
    : rows.find((row) => row.node.id === selectedNodeID)?.node.id ?? rows[0]?.node.id ?? '';

  function focusRow(nodeID: string) {
    setFocusedID(nodeID);
    treeRef.current
      ?.querySelector<HTMLElement>(`[role=treeitem][data-node-id="${CSS.escape(nodeID)}"]`)
      ?.focus();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const index = rows.findIndex((row) => row.node.id === tabStopID);
    if (index === -1) {
      return;
    }
    const { node, parentID } = rows[index];
    const expandable = canExpandExplorerNode(node);
    let handled = true;

    switch (event.key) {
      case 'ArrowDown':
        if (index < rows.length - 1) focusRow(rows[index + 1].node.id);
        break;
      case 'ArrowUp':
        if (index > 0) focusRow(rows[index - 1].node.id);
        break;
      case 'Home':
        focusRow(rows[0].node.id);
        break;
      case 'End':
        focusRow(rows[rows.length - 1].node.id);
        break;
      case 'ArrowRight':
        if (expandable && !node.expanded) {
          onNodeToggle(node);
        } else if (expandable && node.children.length > 0 && index < rows.length - 1) {
          focusRow(rows[index + 1].node.id);
        }
        break;
      case 'ArrowLeft':
        if (expandable && node.expanded && !query) {
          onNodeToggle(node);
        } else if (parentID) {
          focusRow(parentID);
        }
        break;
      case 'Enter':
        if (onNodeActivate && isLeafPart(node)) {
          onNodeActivate(node);
        } else {
          onNodeClick(node);
        }
        break;
      case ' ':
        onNodeClick(node);
        break;
      case 'ContextMenu':
      case 'F10':
        if (event.key === 'F10' && !event.shiftKey) {
          handled = false;
          break;
        }
        {
          const element = event.target as HTMLElement;
          const box = element.getBoundingClientRect();
          onNodeContextMenu(node, box.left + 24, box.bottom, element);
        }
        break;
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  if (query && rows.length === 0) {
    return <div className="empty-tree">No loaded object matches "{filter.trim()}"</div>;
  }

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label="Connections"
      className={rootDropActive ? 'explorer-tree root-drop-active' : 'explorer-tree'}
      onKeyDown={handleKeyDown}
      onDragOver={(event) => {
        if (!draggedProfileID) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dropTargetNodeID !== 'root') {
          setDropTargetNodeID('root');
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDropTargetNodeID('');
        }
      }}
      onDrop={(event) => {
        if (!draggedProfileID) {
          return;
        }
        event.preventDefault();
        const profileID = event.dataTransfer.getData(CONNECTION_DRAG_MIME) || draggedProfileID;
        setDropTargetNodeID('');
        if (profileID) {
          onMoveConnectionToRoot?.(profileID);
        }
      }}
    >
      {rows.map(({ node, depth }) => {
        const active = node.id === selectedNodeID || (node.kind === 'connection' && node.profileID === selectedProfileID);
        const failed = Boolean(node.error);
        const connected = node.kind === 'connection' && node.loaded && !failed;
        const Icon = failed && node.kind === 'connection'
          ? CircleAlert
          : node.kind === 'column'
            ? iconForColumnMarker(node.marker)
            : iconForExplorerKind(node.kind);
        const draggable = node.kind === 'connection' && !query;
        const dropTarget = Boolean(draggedProfileID && node.kind === 'folder');
        const dropActive = dropTarget && dropTargetNodeID === node.id;
        const expandable = canExpandExplorerNode(node);
        const rowClassName = [
          'explorer-node-row',
          `kind-${node.kind}`,
          active ? 'active' : '',
          dropTarget ? 'drop-target' : '',
          dropActive ? 'drop-active' : '',
        ].filter(Boolean).join(' ');

        return (
          <Fragment key={node.id}>
            <div
              role="treeitem"
              data-node-id={node.id}
              tabIndex={node.id === tabStopID ? 0 : -1}
              aria-level={depth + 1}
              aria-expanded={expandable ? node.expanded : undefined}
              aria-selected={active}
              aria-busy={node.loading || undefined}
              className={rowClassName}
              title={describeNode?.(node) ?? (isLeafPart(node) ? [`${node.label}  ${node.detail ?? ''}`, node.definition].filter(Boolean).join('\n') : undefined)}
              draggable={draggable}
              onFocus={() => setFocusedID(node.id)}
              onClick={() => {
                setFocusedID(node.id);
                onNodeClick(node);
              }}
              onDoubleClick={() => onNodeActivate?.(node)}
              onContextMenu={(event) => {
                event.preventDefault();
                setFocusedID(node.id);
                onNodeContextMenu(node, event.clientX, event.clientY, event.currentTarget);
              }}
              onDragStart={(event) => {
                if (!draggable) {
                  return;
                }
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData(CONNECTION_DRAG_MIME, node.profileID);
                event.dataTransfer.setData('text/plain', node.label);
                setDraggedProfileID(node.profileID);
              }}
              onDragEnd={() => {
                setDraggedProfileID('');
                setDropTargetNodeID('');
              }}
              onDragOver={(event) => {
                if (!dropTarget) {
                  return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDropTargetNodeID(node.id);
              }}
              onDragLeave={() => {
                if (dropTargetNodeID === node.id) {
                  setDropTargetNodeID('');
                }
              }}
              onDrop={(event) => {
                if (!dropTarget) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                const profileID = event.dataTransfer.getData(CONNECTION_DRAG_MIME) || draggedProfileID;
                setDropTargetNodeID('');
                if (profileID) {
                  onMoveConnectionToFolder?.(profileID, node.label);
                }
              }}
            >
              <span className="explorer-indent" style={{ width: depth * INDENT }} aria-hidden="true" />
              <span
                className="explorer-toggle"
                aria-hidden="true"
                onClick={(event) => {
                  // The chevron only expands or collapses; the row click also selects.
                  if (expandable && !node.loading) {
                    event.stopPropagation();
                    setFocusedID(node.id);
                    onNodeToggle(node);
                  }
                }}
              >
                {node.loading ? (
                  <LoaderCircle size={13} strokeWidth={2} className="spin" />
                ) : expandable ? (
                  node.expanded ? <ChevronDown size={13} strokeWidth={2} /> : <ChevronRight size={13} strokeWidth={2} />
                ) : null}
              </span>
              <span className={`explorer-icon ${node.kind}${node.marker ? ` ${node.marker}` : ''}${failed ? ' failing' : ''}${connected ? ' connected' : ''}`}>
                <Icon size={14} strokeWidth={1.8} />
              </span>
              <span className="explorer-label">
                {highlight(node.label, query)}
                {isLeafPart(node) && node.detail ? <span className="explorer-detail">{node.detail}</span> : null}
              </span>
              <span className="explorer-meta">
                {node.kind === 'group' && <span className="explorer-count">{node.children.length}</span>}
                {node.kind === 'connection' && node.environment && <EnvironmentBadge environment={node.environment} compact />}
              </span>
              <button
                type="button"
                className="explorer-more"
                tabIndex={-1}
                aria-label={`Actions for ${node.label}`}
                title="Actions"
                onClick={(event) => {
                  event.stopPropagation();
                  const box = event.currentTarget.getBoundingClientRect();
                  onNodeContextMenu(node, box.left, box.bottom + 2, event.currentTarget.closest('[role=treeitem]'));
                }}
              >
                <MoreHorizontal size={14} strokeWidth={2} />
              </button>
            </div>
            {failed && (
              <div className="explorer-error" style={{ paddingLeft: 8 + depth * INDENT + 34 }} title={node.error}>
                <span>{describeConnectionError(node.error ?? '') ?? firstLine(node.error ?? '')}</span>
                <button type="button" className="link-button" onClick={() => onNodeRetry(node)}>
                  Retry
                </button>
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

function flattenVisible(nodes: ExplorerTreeNode[]): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (list: ExplorerTreeNode[], depth: number, parentID: string) => {
    for (const node of list) {
      rows.push({ node, depth, parentID });
      if (node.expanded && node.children.length > 0) {
        walk(node.children, depth + 1, node.id);
      }
    }
  };
  walk(nodes, 0, '');
  return rows;
}

/**
 * Keeps nodes whose label contains query, plus their ancestors (shown
 * expanded). Only what is already loaded can match.
 */
export function filterExplorerNodes(nodes: ExplorerTreeNode[], query: string): ExplorerTreeNode[] {
  const result: ExplorerTreeNode[] = [];
  for (const node of nodes) {
    const children = filterExplorerNodes(node.children, query);
    const matches = node.label.toLowerCase().includes(query);
    if (children.length > 0) {
      result.push({ ...node, expanded: true, children });
    } else if (matches) {
      result.push({ ...node, expanded: false });
    }
  }
  return result;
}

function highlight(label: string, query: string): ReactNode {
  if (!query) {
    return label;
  }
  const start = label.toLowerCase().indexOf(query);
  if (start === -1) {
    return label;
  }
  return (
    <>
      {label.slice(0, start)}
      <mark>{label.slice(start, start + query.length)}</mark>
      {label.slice(start + query.length)}
    </>
  );
}

function firstLine(text: string) {
  return text.split('\n')[0];
}

export function updateExplorerNodeList(
  nodes: ExplorerTreeNode[],
  nodeID: string,
  updater: (node: ExplorerTreeNode) => ExplorerTreeNode,
): ExplorerTreeNode[] {
  return nodes.map((node) => {
    if (node.id === nodeID) {
      return updater(node);
    }
    if (node.children.length === 0) {
      return node;
    }
    return { ...node, children: updateExplorerNodeList(node.children, nodeID, updater) };
  });
}

export function findExplorerNode(nodes: ExplorerTreeNode[], nodeID: string): ExplorerTreeNode | null {
  for (const node of nodes) {
    if (node.id === nodeID) {
      return node;
    }
    const child = findExplorerNode(node.children, nodeID);
    if (child) {
      return child;
    }
  }
  return null;
}

export function collapseExplorerNodes(nodes: ExplorerTreeNode[]): ExplorerTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    expanded: false,
    children: node.children.length > 0 ? collapseExplorerNodes(node.children) : node.children,
  }));
}

export function groupExplorerObjects(
  parent: ExplorerTreeNode,
  objects: domain.ExplorerObject[],
): ExplorerTreeNode[] {
  const groupLabels: Record<string, string> = {
    table: 'Tables',
    view: 'Views',
    materialized_view: 'Materialized Views',
    sequence: 'Sequences',
    function: 'Functions',
    type: 'Types',
  };
  const order = ['table', 'view', 'materialized_view', 'sequence', 'function', 'type'];

  return order.flatMap((kind) => {
    const groupedObjects = objects.filter((object) => object.kind === kind);
    if (groupedObjects.length === 0) {
      return [];
    }

    const children = groupedObjects.map((object) => ({
      id: explorerNodeID(
        'object',
        parent.profileID,
        parent.database ?? '',
        object.schema,
        object.kind,
        object.name,
      ),
      label: object.name,
      kind: object.kind as ExplorerTreeNodeKind,
      profileID: parent.profileID,
      database: parent.database,
      schema: object.schema,
      objectName: object.name,
      expanded: false,
      // Tables and views list their columns and keys when expanded.
      loaded: !['table', 'view', 'materialized_view'].includes(object.kind),
      loading: false,
      children: [],
    }));

    return [
      {
        id: explorerNodeID('group', parent.profileID, parent.database ?? '', parent.schema ?? '', kind),
        label: groupLabels[kind],
        kind: 'group' as const,
        profileID: parent.profileID,
        database: parent.database,
        schema: parent.schema,
        expanded: kind === 'table',
        loaded: true,
        loading: false,
        children,
      },
    ];
  });
}

/**
 * The groups listed under a table or view: Columns (open), then Indexes,
 * Foreign keys and References when there are any.
 */
export function tablePartNodes(table: ExplorerTreeNode, info: domain.TableInfo): ExplorerTreeNode[] {
  const base = {
    profileID: table.profileID,
    database: table.database,
    schema: table.schema,
    loaded: true,
    loading: false,
  };
  const tableName = table.objectName ?? table.label;
  const id = (...parts: string[]) =>
    explorerNodeID('table-part', table.profileID, table.database ?? '', table.schema ?? '', table.kind, tableName, ...parts);
  const foreignKeyColumns = new Set((info.foreignKeys ?? []).flatMap((key) => key.columns ?? []));
  const list = (items: string[] | undefined) => (items ?? []).join(', ');
  const target = (schema: string, name: string, columns: string[] | undefined) =>
    `${schema && schema !== table.schema ? `${schema}.` : ''}${name}(${list(columns)})`;

  const group = (kind: string, label: string, expanded: boolean, children: ExplorerTreeNode[]): ExplorerTreeNode => ({
    ...base,
    id: id('group', kind),
    label,
    kind: 'group',
    objectName: tableName,
    parentID: table.id,
    expanded,
    children,
  });

  const columns = (info.columns ?? []).map((column): ExplorerTreeNode => ({
    ...base,
    id: id('column', column.name),
    label: column.name,
    kind: 'column',
    objectName: column.name,
    detail: `${column.dataType}${column.nullable ? '' : ' not null'}`,
    marker: column.primaryKey ? 'primary' : foreignKeyColumns.has(column.name) ? 'foreign' : undefined,
    expanded: false,
    children: [],
  }));
  const indexes = (info.indexes ?? []).map((index): ExplorerTreeNode => ({
    ...base,
    id: id('index', index.name),
    label: index.name,
    kind: 'index',
    objectName: index.name,
    detail: `${index.primary ? 'primary ' : index.unique ? 'unique ' : ''}(${index.hasExpression ? 'expression' : list(index.columns)})`,
    definition: index.definition,
    expanded: false,
    children: [],
  }));
  const foreignKeys = (info.foreignKeys ?? []).map((key): ExplorerTreeNode => ({
    ...base,
    id: id('foreign-key', key.name),
    label: key.name,
    kind: 'foreign_key',
    objectName: key.name,
    detail: `(${list(key.columns)}) → ${target(key.referencedSchema, key.referencedTable, key.referencedColumns)}`,
    target: { schema: key.referencedSchema || (table.schema ?? ''), name: key.referencedTable },
    definition: key.definition,
    expanded: false,
    children: [],
  }));
  const references = (info.referencedBy ?? []).map((reference): ExplorerTreeNode => ({
    ...base,
    id: id('reference', reference.schema, reference.table, reference.name),
    label: `${reference.schema && reference.schema !== table.schema ? `${reference.schema}.` : ''}${reference.table}`,
    kind: 'reference',
    objectName: reference.name,
    detail: `(${list(reference.columns)}) → (${list(reference.referencedColumns)})`,
    target: { schema: reference.schema || (table.schema ?? ''), name: reference.table },
    definition: reference.definition,
    expanded: false,
    children: [],
  }));

  return [
    group('columns', 'Columns', true, columns),
    ...(indexes.length > 0 ? [group('indexes', 'Indexes', false, indexes)] : []),
    ...(foreignKeys.length > 0 ? [group('foreign-keys', 'Foreign keys', false, foreignKeys)] : []),
    ...(references.length > 0 ? [group('references', 'References', false, references)] : []),
  ];
}

export function isDataExplorerObject(node: ExplorerTreeNode) {
  return ['table', 'view', 'materialized_view', 'sequence'].includes(node.kind);
}

export function isInspectableExplorerObject(node: ExplorerTreeNode) {
  return ['table', 'view', 'materialized_view', 'sequence', 'function', 'type'].includes(node.kind);
}

export function explorerNodeID(...parts: string[]) {
  return parts.map((part) => encodeURIComponent(part)).join(':');
}

export function objectInfoTabID(node: ExplorerTreeNode) {
  return explorerNodeID(
    'object-tab',
    node.profileID,
    node.database ?? '',
    node.schema ?? '',
    node.kind,
    node.objectName ?? node.label,
  );
}

function canExpandExplorerNode(node: ExplorerTreeNode) {
  return ['folder', 'connection', 'database', 'schema', 'group', 'table', 'view', 'materialized_view'].includes(node.kind);
}

/** The parts listed inside a table: columns, indexes and keys. */
export function isLeafPart(node: ExplorerTreeNode) {
  return node.kind === 'column' || node.kind === 'index' || node.kind === 'foreign_key' || node.kind === 'reference';
}
