import { type ExplorerTreeNode } from './types';

/**
 * Which tree nodes are expanded, kept across restarts. Keys are node IDs; a
 * value is that node's expanded state. Nodes not listed use their defaults.
 */
export type TreeExpansionState = Record<string, boolean>;

const STORAGE_KEY = 'db-explorer:tree-expansion:v1';

export function readTreeExpansion(): TreeExpansionState {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, value]) => typeof value === 'boolean'),
    ) as TreeExpansionState;
  } catch {
    return {};
  }
}

export function writeTreeExpansion(state: TreeExpansionState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or unavailable: the tree just won't be restored.
  }
}

/**
 * The state to store for the current tree. A node records its state once it
 * has loaded in this session (folders and groups always have). Anything else,
 * e.g. a connection that was offline at startup, keeps what was stored, so an
 * unreachable server is retried next time instead of being forgotten. Entries
 * for deleted connections are dropped.
 */
export function nextTreeExpansion(
  nodes: ExplorerTreeNode[],
  stored: TreeExpansionState,
  profileIDs: Set<string>,
): TreeExpansionState {
  const next: TreeExpansionState = {};
  for (const [id, expanded] of Object.entries(stored)) {
    const profileID = profileIDOfNodeID(id);
    if (profileID === null || profileIDs.has(profileID)) {
      next[id] = expanded;
    }
  }

  const visit = (list: ExplorerTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder' || node.kind === 'group' || node.loaded) {
        next[node.id] = node.expanded;
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return next;
}

/**
 * The profile a node ID belongs to, or null for nodes outside any connection
 * (folders). IDs are URI-encoded parts joined by ":", kind first, profile second.
 */
function profileIDOfNodeID(id: string): string | null {
  const [kind, profile] = id.split(':');
  if (kind === 'connection-folder' || profile === undefined) {
    return null;
  }
  try {
    return decodeURIComponent(profile);
  } catch {
    return null;
  }
}

/** Whether a node's children come from the server (and so must be loaded). */
export function loadsChildren(node: ExplorerTreeNode) {
  return node.kind === 'connection' || node.kind === 'database' || node.kind === 'schema';
}

/**
 * Loads node's children and, below them, everything the stored state says was
 * expanded, returning the whole subtree. A child that fails to load is kept
 * collapsed with its error.
 */
export async function loadExpandedSubtree(
  node: ExplorerTreeNode,
  stored: TreeExpansionState,
  loadChildren: (node: ExplorerTreeNode) => Promise<ExplorerTreeNode[]>,
): Promise<ExplorerTreeNode> {
  const children = await loadChildren(node);
  const restored = await Promise.all(
    children.map(async (child) => {
      const expanded = stored[child.id];
      if (expanded === undefined) {
        return child;
      }
      if (!expanded || !loadsChildren(child)) {
        return { ...child, expanded };
      }
      try {
        return await loadExpandedSubtree(child, stored, loadChildren);
      } catch (err) {
        return { ...child, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  return { ...node, children: restored, expanded: true, loaded: true, loading: false, error: '' };
}
