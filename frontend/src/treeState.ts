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
  return ['connection', 'database', 'schema', 'table', 'view', 'materialized_view'].includes(node.kind);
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
  return { ...node, children: await restoreChildren(children, stored, loadChildren), expanded: true, loaded: true, loading: false, error: '' };
}

/**
 * Applies the stored state to already-built children: loads those that were
 * expanded and load from the server, and descends into those that come with
 * their children (groups such as "Tables"), whose own children may need loading.
 */
async function restoreChildren(
  children: ExplorerTreeNode[],
  stored: TreeExpansionState,
  loadChildren: (node: ExplorerTreeNode) => Promise<ExplorerTreeNode[]>,
): Promise<ExplorerTreeNode[]> {
  return Promise.all(
    children.map(async (child) => {
      const expanded = stored[child.id] ?? child.expanded;
      if (loadsChildren(child)) {
        if (!expanded) {
          return { ...child, expanded: false };
        }
        try {
          return await loadExpandedSubtree(child, stored, loadChildren);
        } catch (err) {
          return { ...child, expanded: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      if (child.children.length > 0) {
        return { ...child, expanded, children: await restoreChildren(child.children, stored, loadChildren) };
      }
      return { ...child, expanded };
    }),
  );
}
