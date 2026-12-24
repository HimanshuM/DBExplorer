import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Editor, { type BeforeMount, type OnMount } from '@monaco-editor/react';
import {
  Activity,
  ChevronsDownUp,
  ChevronsLeft,
  ChevronsRight,
  Database,
  History as HistoryIcon,
  BookMarked,
  BookmarkPlus,
  LoaderCircle,
  PanelBottom,
  PanelLeft,
  Copy,
  Check,
  FileCode2,
  FileUp,
  GitCommitHorizontal,
  FlaskConical,
  GitCompareArrows,
  ListTree,
  Undo2,
  Lock,
  LockOpen,
  PanelTop,
  Plug,
  Pencil,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Square,
  SquarePen,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { editor, IRange, languages } from 'monaco-editor';
import { KeyCode, KeyMod } from 'monaco-editor';
import { sqlTemplate, type SQLTemplateKind } from './sqlTemplates';
import { countEdits, editStatements, editTableFor, emptyEdits, hasEdits, keyTextSelectList, type TableEdits } from './tableEdits';
import { resultRowID } from './resultTable';
import { explainPlanFromResult, explainSQL } from './explainPlan';
import { PlanView } from './planView';
import { ForeignKeyLinkContext, type LinkTarget } from './foreignKeyLinks';
import {
  CancelJob,
  CheckRun,
  CommitTransaction,
  DryRunQuery,
  DisposeJob,
  GetJob,
  GetResultSchema,
  GetRows,
  RollbackAllTransactions,
  RollbackTransaction,
  RunQuery,
} from '../wailsjs/go/api/QueryAPI';
import { CloseTransactionDialog, TransactionControls } from './transactionControls';
import { ActivityView } from './activityView';
import { SchemaDiffView } from './schemaDiffView';
import { ImportDialog, type ImportTarget } from './importDialog';
import {
  DeleteProfile,
  ListProfiles,
  SaveProfile,
  TestConnectionProfile,
} from '../wailsjs/go/api/ConnectionAPI';
import {
  GetObjectInfo,
  GetTableInfo,
  ListDatabases as ListExplorerDatabases,
  ListSchemaObjects as ListExplorerSchemaObjects,
  ListSchemas as ListExplorerSchemas,
  ServerInfo as GetServerInfo,
} from '../wailsjs/go/api/ExplorerAPI';
import {
  LoadWorkspace,
  SaveScript,
  SaveWorkspace,
} from '../wailsjs/go/api/ScriptAPI';
import { AddHistory, ClearHistory, DeleteHistory, ListHistory } from '../wailsjs/go/api/HistoryAPI';
import { DeleteSnippet, ListSnippets, SaveSnippet } from '../wailsjs/go/api/SnippetAPI';
import { SnippetsPanel, allTags } from './snippetsPanel';
import { SnippetDialog, snippetDraft, type SnippetDraft } from './snippetDialog';
import { type SidePaneView } from './sidePaneTabs';
import { StatementResults, defaultStatementIndex, isMultiStatementJob } from './statementResults';
import { HistoryPanel, type HistoryScope } from './historyPanel';
import { CommandPalette, type Command } from './commandPalette';
import { domain } from '../wailsjs/go/models';
import {
  EventsOn,
  Quit,
  WindowIsMaximised,
  WindowMinimise,
  WindowToggleMaximise,
} from '../wailsjs/runtime/runtime';
import { ConnectionDialog, buildProfile, defaultProfileForm, type ConnectionTestState } from './connectionForm';
import { ConfirmDialog, type ConfirmRequest } from './components/Dialog';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './components/ContextMenu';
import { ErrorMessage, describeConnectionError } from './connectionErrors';
import {
  loadExpandedSubtree,
  nextTreeExpansion,
  readTreeExpansion,
  writeTreeExpansion,
  type TreeExpansionState,
} from './treeState';
import {
  collapseExplorerNodes,
  ExplorerTree,
  explorerNodeID,
  findExplorerNode,
  groupExplorerObjects,
  isDataExplorerObject,
  isInspectableExplorerObject,
  isLeafPart,
  objectInfoTabID,
  tablePartNodes,
  updateExplorerNodeList,
} from './explorerTree';
import { formatError, jobStatusError, quoteIdentifier, sqlName } from './format';
import { ObjectInfoWorkspace, objectKindLabel, type ObjectLinkTarget } from './objectInfo';
import { createEditorTab, tabDisplayTitle, tabTooltip, terminalStatuses } from './queryTabs';
import { ResultTable, resultLabel } from './resultTable';
import { getSQLExecutionTarget, getSQLStatementAtCursor, splitSQLStatements, statementInsertPoint } from './sqlSelection';
import { StatusBar, collectJobStatusItems, type StatusBarConnection } from './statusBar';
import { ConnectionDropdown, DatabaseDropdown } from './connectionDropdown';
import { EnvironmentBadge, environmentLabel, isReadOnlyRun, profileEnvironment } from './environment';
import { RunConfirmationDialog, type RunConfirmationRequest } from './runConfirmation';
import { ParamsDialog, type ParamsRequest } from './paramsDialog';
import { findSQLParams, substituteSQLParams, type SQLParamValue } from './sqlParams';
import { LayoutPaneIcon, iconForObjectTabKind } from './objectIcons';
import {
  type EditorTab,
  type ExplorerTreeNode,
  type ExplorerTreeNodeKind,
  type JobResultSetEvent,
  type ActivityTab,
  type ObjectInfoTab,
  type SchemaDiffSide,
  type SchemaDiffTab,
  type ProfileFormState,
  type QueryResultTab,
  type ResultState,
  type SQLExecutionTarget,
  type StatementResult,
} from './types';
import { appIconURL } from './app/appAssets';
import { type DatabaseOptionsState, type ToastState, uniqueStrings } from './app/appState';
import {
  collectExplorerDatabaseSources,
  filterObjectQuickOpenItems,
  quickOpenObjectID,
  type ObjectQuickOpenItem,
  type ObjectQuickOpenSource,
} from './app/objectQuickOpen';
import { preferredDatabase, profileToForm } from './app/profileHelpers';
import {
  editorTabFromScript,
  queryTabIndex,
  SCRIPT_AUTOSAVE_DELAY_MS,
  scriptDefaultFilename,
  scriptStateFromTab,
} from './app/scriptWorkspace';
import {
  buildSQLFoldingRanges,
  buildSQLIdentifierDecorations,
  getSQLCompletionContext,
  getSQLReferencedRelations,
  isSQLKeywordDelimiter,
  SQL_FUNCTIONS,
  SQL_KEYWORDS,
  type SQLCompletionColumn,
  type SQLCompletionData,
  type SQLCompletionObject,
  type SQLReferencedRelation,
  uppercaseSQLKeywordBeforePosition,
} from './app/sqlLanguage';
import { formatSQL } from './app/sqlFormatter';

const RESULT_PREVIEW_ROW_LIMIT = 100;
const SCRIPT_SAVE_ERROR_PREFIX = 'Could not save the script: ';
const DEFAULT_EXPLORER_PANE_WIDTH = 280;
const MIN_EXPLORER_PANE_WIDTH = 180;
const MIN_WORKSPACE_WIDTH = 420;
const DEFAULT_RESULTS_PANE_HEIGHT = 280;
const MIN_RESULTS_PANE_HEIGHT = 140;
const MIN_EDITOR_HEIGHT = 180;
const RESIZE_KEYBOARD_STEP = 16;
const PANE_SIZE_STORAGE_KEY = 'db-explorer:pane-sizes:v1';
const HISTORY_OPEN_STORAGE_KEY = 'db-explorer:history-open:v1';
const QUERY_PARAMS_STORAGE_KEY = 'db-explorer:query-params:v1';
const SIDE_PANE_VIEW_STORAGE_KEY = 'db-explorer:side-pane-view:v1';
const CONTINUE_ON_ERROR_STORAGE_KEY = 'db-explorer:continue-on-error:v1';

/**
 * Whether a finished job has results to load: a successful one, or a run of
 * several statements, whose statements before a failure or cancel still have results.
 */
/**
 * Whether an event's summary is older than the one held: events can arrive out
 * of order, and a running job's last result-set event can land after its
 * completion. A finished job never goes back to running.
 */
/** A saved object tab, back as a tab whose info loads once it is shown. */
function objectTabFromWorkspace(saved: domain.WorkspaceObjectTab): ObjectInfoTab {
  const node: ExplorerTreeNode = {
    id: explorerNodeID('object', saved.profileId, saved.database, saved.schema, saved.kind, saved.name),
    label: saved.name,
    kind: saved.kind as ExplorerTreeNode['kind'],
    profileID: saved.profileId,
    database: saved.database,
    schema: saved.schema,
    objectName: saved.name,
    expanded: false,
    loaded: true,
    loading: false,
    children: [],
  };
  return {
    id: objectInfoTabID(node),
    title: saved.name,
    node,
    section: (saved.section || 'overview') as ObjectInfoTab['section'],
    state: { loading: false, error: '', info: null },
    data: { schema: null, rows: null },
    dataFilter: saved.dataFilter ?? '',
    dataJob: null,
    dataActiveJobID: '',
    dataRunning: false,
    dataError: '',
  };
}

/** One line on how a run ended: its error, its command tag, or its row count. */
/**
 * Loads the saved workspace, trying again a few times: at start-up the
 * backend may not answer yet (e.g. while it restarts).
 */
async function loadWorkspaceWithRetries(canceled: () => boolean) {
  const delays = [300, 1000, 2500];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await LoadWorkspace();
    } catch (err) {
      if (attempt >= delays.length || canceled()) {
        throw err;
      }
      await new Promise((resolve) => window.setTimeout(resolve, delays[attempt]));
    }
  }
}

function newSchemaDiffTab(number: number, source: SchemaDiffSide, target: SchemaDiffSide): SchemaDiffTab {
  return {
    id: `schema-diff:${number}`,
    title: number === 1 ? 'Schema diff' : `Schema diff ${number}`,
    source,
    target,
    running: false,
    error: '',
    result: null,
    comparedAt: 0,
    resultFor: '',
  };
}

function lastRunSummary(summary: domain.JobSummary) {
  if (summary.status !== 'succeeded') {
    return summary.error?.message || summary.status;
  }
  const last = summary.resultSets[summary.resultSets.length - 1];
  if (!last) {
    return '';
  }
  const statements = summary.resultSets.length > 1 ? `${summary.resultSets.length} statements, last: ` : '';
  if (last.commandTag && !/^SELECT\b/i.test(last.commandTag)) {
    return `${statements}${last.commandTag}`;
  }
  const rows = last.rowCountKnown ? last.rowCount : last.rowsAffected;
  return `${statements}${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'}`;
}

function isStaleJobSummary(current: domain.JobSummary | null | undefined, next: domain.JobSummary) {
  return Boolean(
    current
      && current.jobId === next.jobId
      && terminalStatuses.has(current.status)
      && !terminalStatuses.has(next.status),
  );
}

function shouldLoadResults(job: domain.JobSummary) {
  return job.status === 'succeeded' || isMultiStatementJob(job);
}
const HISTORY_PAGE_SIZE = 300;

/** The message of a failed script save shown on a query tab, or ''. */
function tabSaveError(tab: EditorTab) {
  return tab.error.startsWith(SCRIPT_SAVE_ERROR_PREFIX) ? tab.error : '';
}

type StoredQueryParams = Record<string, Record<string, SQLParamValue>>;

/** The parameter values last used in each script, keyed by script path (or tab id before a save). */
function readStoredQueryParams(): StoredQueryParams {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(QUERY_PARAMS_STORAGE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveQueryParams(scriptKey: string, values: Record<string, SQLParamValue>) {
  const stored = readStoredQueryParams();
  stored[scriptKey] = { ...stored[scriptKey], ...values };
  window.localStorage.setItem(QUERY_PARAMS_STORAGE_KEY, JSON.stringify(stored));
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum);
}

function buildConnectionExplorerNodes(
  profiles: domain.ConnProfile[],
  currentNodes: ExplorerTreeNode[],
  storedExpansion: TreeExpansionState = {},
): ExplorerTreeNode[] {
  const sortedProfiles = [...profiles].sort((left, right) => {
    const leftFolder = (left.folder ?? '').trim();
    const rightFolder = (right.folder ?? '').trim();
    const folderCompare = leftFolder.localeCompare(rightFolder, undefined, { sensitivity: 'base' });
    if (folderCompare !== 0) {
      return folderCompare;
    }
    return (left.name || left.id).localeCompare(right.name || right.id, undefined, { sensitivity: 'base' });
  });

  const rootNodes: ExplorerTreeNode[] = [];
  const folders = new Map<string, ExplorerTreeNode>();

  for (const profile of sortedProfiles) {
    const connectionID = explorerNodeID('profile', profile.id);
    const existing = findExplorerNode(currentNodes, connectionID);
    const connectionNode: ExplorerTreeNode = {
      id: connectionID,
      label: profile.name || profile.id,
      detail: profile.database || profile.host,
      kind: 'connection',
      profileID: profile.id,
      environment: profileEnvironment(profile),
      expanded: existing?.expanded ?? false,
      loaded: existing?.loaded ?? false,
      loading: existing?.loading ?? false,
      error: existing?.error,
      children: existing?.children ?? [],
    };
    const folderName = (profile.folder ?? '').trim();

    if (!folderName) {
      rootNodes.push(connectionNode);
      continue;
    }

    let folder = folders.get(folderName);
    if (!folder) {
      const folderID = explorerNodeID('connection-folder', folderName);
      const existingFolder = findExplorerNode(currentNodes, folderID);
      folder = {
        id: folderID,
        label: folderName,
        kind: 'folder',
        profileID: '',
        expanded: existingFolder?.expanded ?? storedExpansion[folderID] ?? true,
        loaded: true,
        loading: false,
        children: [],
      };
      folders.set(folderName, folder);
      rootNodes.push(folder);
    }

    folder.children.push(connectionNode);
  }

  return rootNodes;
}

function readStoredPaneSizes() {
  try {
    const stored = window.localStorage.getItem(PANE_SIZE_STORAGE_KEY);
    if (!stored) {
      return null;
    }

    const parsed = JSON.parse(stored) as Partial<{
      explorerPaneWidth: unknown;
      resultsPaneHeight: unknown;
    }>;
    const maxExplorerPaneWidth = Math.max(MIN_EXPLORER_PANE_WIDTH, window.innerWidth - MIN_WORKSPACE_WIDTH);
    const maxResultsPaneHeight = Math.max(MIN_RESULTS_PANE_HEIGHT, window.innerHeight - MIN_EDITOR_HEIGHT - 66);
    return {
      explorerPaneWidth: typeof parsed.explorerPaneWidth === 'number'
        ? clamp(parsed.explorerPaneWidth, MIN_EXPLORER_PANE_WIDTH, maxExplorerPaneWidth)
        : DEFAULT_EXPLORER_PANE_WIDTH,
      resultsPaneHeight: typeof parsed.resultsPaneHeight === 'number'
        ? clamp(parsed.resultsPaneHeight, MIN_RESULTS_PANE_HEIGHT, maxResultsPaneHeight)
        : DEFAULT_RESULTS_PANE_HEIGHT,
    };
  } catch {
    return null;
  }
}

export default function App() {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const sqlCompletionProviderRef = useRef<{ dispose: () => void } | null>(null);
  const sqlFoldingProviderRef = useRef<{ dispose: () => void } | null>(null);
  const sqlColumnCompletionCacheRef = useRef<Map<string, SQLCompletionColumn[]>>(new Map());
  const sqlCompletionDataRef = useRef<SQLCompletionData>({
    profileID: '',
    database: '',
    objects: [],
    schemas: [],
  });
  const tabsRef = useRef<EditorTab[]>([]);
  const objectTabsRef = useRef<ObjectInfoTab[]>([]);
  const activeTabIDRef = useRef('query_1');
  const activeWorkspaceTabIDRef = useRef('query_1');
  const tabCounterRef = useRef(1);
  const resultTabCounterRef = useRef(0);
  const resultTabNumberByEditorRef = useRef<Map<string, number>>(new Map());
  const toastCounterRef = useRef(0);
  const workspaceLoadedRef = useRef(false);
  const workspaceSaveTimeoutRef = useRef<number | null>(null);
  const scriptAutosaveTimeoutRef = useRef<number | null>(null);
  const selectedProfileIDRef = useRef('');
  const pendingRunTabIDRef = useRef('');
  const treeExpansionRef = useRef<TreeExpansionState>(readTreeExpansion());
  const treeRestoreStartedRef = useRef(false);
  /**
   * Which query tab (and result tab) each job belongs to, set the moment
   * RunQuery returns. The tab's own activeJobID only reaches tabsRef after the
   * next render, and a fast job's events can arrive before that.
   */
  const jobOwnersRef = useRef<Map<string, { tabID: string; resultTabID: string }>>(new Map());
  /** Completion events that arrived before RunQuery returned the job's ID to its tab. */
  const earlyCompletedJobsRef = useRef<Map<string, domain.JobSummary>>(new Map());
  // Jobs run in manual-commit mode, by editor tab: their summaries say whether a transaction is open.
  const transactionJobsRef = useRef<Map<string, string>>(new Map());
  const [endingTransactionTabID, setEndingTransactionTabID] = useState('');
  const [closeTransactionTabID, setCloseTransactionTabID] = useState('');
  const [importTarget, setImportTarget] = useState<ImportTarget | null>(null);
  /** Query runs waiting to be recorded in the history, by job ID: what was run, and how it ended. */
  const pendingHistoryRef = useRef<Map<string, { run?: Omit<domain.HistoryEntry, 'id' | 'status' | 'durationMs' | 'rowCount' | 'error' | 'startedAt'>; summary?: domain.JobSummary }>>(new Map());
  const quickOpenInputRef = useRef<HTMLInputElement | null>(null);
  const quickOpenListRef = useRef<HTMLDivElement | null>(null);
  const [tabs, setTabs] = useState<EditorTab[]>(() => [createEditorTab(1)]);
  const [activeTabID, setActiveTabID] = useState('query_1');
  const [objectTabs, setObjectTabs] = useState<ObjectInfoTab[]>([]);
  // Activity tabs: one per connection, showing its server's sessions and locks.
  const [activityTabs, setActivityTabs] = useState<ActivityTab[]>([]);
  const activityTabsRef = useRef<ActivityTab[]>([]);
  activityTabsRef.current = activityTabs;
  const [schemaDiffTabs, setSchemaDiffTabs] = useState<SchemaDiffTab[]>([]);
  const schemaDiffTabsRef = useRef<SchemaDiffTab[]>([]);
  schemaDiffTabsRef.current = schemaDiffTabs;
  const schemaDiffCounterRef = useRef(0);
  const confirmResolveRef = useRef<((confirmed: boolean) => void) | null>(null);
  // Each script tab's editor cursor, selection and scroll (Monaco view state, as JSON).
  // Kept out of React state: it changes on every keystroke and only matters on remount.
  const viewStatesRef = useRef<Map<string, string>>(new Map());
  // Bumped to save the workspace when only something outside React state changed.
  const [workspaceSaveRequest, setWorkspaceSaveRequest] = useState(0);
  // Runs of script tabs, by job: what ran, to remember as the tab's last run.
  const lastRunJobsRef = useRef<Map<string, { tabID: string; sql: string; database: string }>>(new Map());
  const [activeWorkspaceTabID, setActiveWorkspaceTabID] = useState('query_1');
  const [profiles, setProfiles] = useState<domain.ConnProfile[]>([]);
  const [selectedProfileID, setSelectedProfileID] = useState('');
  const [loadingProfiles, setLoadingProfiles] = useState(true);
  const [globalError, setGlobalError] = useState('');
  const [showProfileForm, setShowProfileForm] = useState(false);
  const [profileForm, setProfileForm] = useState<ProfileFormState>(defaultProfileForm);
  const [savingProfile, setSavingProfile] = useState(false);
  const [testingProfile, setTestingProfile] = useState(false);
  const [deletingProfileID, setDeletingProfileID] = useState('');
  const [connectionTest, setConnectionTest] = useState<ConnectionTestState>(null);
  const [profileFormError, setProfileFormError] = useState('');
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [editorMountCount, setEditorMountCount] = useState(0);
  const [explorerFilter, setExplorerFilter] = useState('');
  /** Bumped to make the toolbar reconnect the active connection. */
  const [connectionRetryCount, setConnectionRetryCount] = useState(0);
  const [serverInfoByProfileID, setServerInfoByProfileID] = useState<Record<string, domain.ServerInfo>>({});
  const [historyOpen, setHistoryOpen] = useState(() => window.localStorage.getItem(HISTORY_OPEN_STORAGE_KEY) === '1');
  const [historyEntries, setHistoryEntries] = useState<domain.HistoryEntry[]>([]);
  // The right-hand pane (opened with historyOpen) shows the history or the snippets.
  const [sidePaneView, setSidePaneView] = useState<SidePaneView>(() =>
    window.localStorage.getItem(SIDE_PANE_VIEW_STORAGE_KEY) === 'snippets' ? 'snippets' : 'history',
  );
  const [snippets, setSnippets] = useState<domain.Snippet[]>([]);
  const [snippetsLoading, setSnippetsLoading] = useState(true);
  const [snippetsError, setSnippetsError] = useState('');
  const [snippetSearch, setSnippetSearch] = useState('');
  const [snippetTag, setSnippetTag] = useState('');
  const [snippetDialog, setSnippetDialog] = useState<SnippetDraft | null>(null);
  // How many rows the visible results grid's filters let through; null when unfiltered.
  const [visibleShownRows, setVisibleShownRows] = useState<number | null>(null);
  const [continueOnError, setContinueOnError] = useState(() => window.localStorage.getItem(CONTINUE_ON_ERROR_STORAGE_KEY) === '1');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [historyScope, setHistoryScope] = useState<HistoryScope>('all');
  const [historyVersion, setHistoryVersion] = useState(0);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  const [runConfirmation, setRunConfirmation] = useState<RunConfirmationRequest | null>(null);
  const runConfirmationResolveRef = useRef<((confirmed: boolean) => void) | null>(null);
  const [paramsRequest, setParamsRequest] = useState<ParamsRequest | null>(null);
  const paramsResolveRef = useRef<((values: Record<string, SQLParamValue> | null) => void) | null>(null);
  const [checkingRunTabID, setCheckingRunTabID] = useState('');
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [explorerPaneOpen, setExplorerPaneOpen] = useState(true);
  const [resultsPaneOpen, setResultsPaneOpen] = useState(true);
  const [explorerPaneWidth, setExplorerPaneWidth] = useState(
    () => readStoredPaneSizes()?.explorerPaneWidth ?? DEFAULT_EXPLORER_PANE_WIDTH,
  );
  const [resultsPaneHeight, setResultsPaneHeight] = useState(
    () => readStoredPaneSizes()?.resultsPaneHeight ?? DEFAULT_RESULTS_PANE_HEIGHT,
  );
  const [activeResizeHandle, setActiveResizeHandle] = useState<'explorer' | 'results' | null>(null);
  const [explorerNodes, setExplorerNodes] = useState<ExplorerTreeNode[]>([]);
  const [selectedExplorerNodeID, setSelectedExplorerNodeID] = useState('');
  const [statusPanelOpen, setStatusPanelOpen] = useState(false);
  const [databaseOptionsByProfileID, setDatabaseOptionsByProfileID] = useState<Record<string, DatabaseOptionsState>>({});
  const [objectQuickOpenOpen, setObjectQuickOpenOpen] = useState(false);
  const [objectQuickOpenQuery, setObjectQuickOpenQuery] = useState('');
  const [objectQuickOpenItems, setObjectQuickOpenItems] = useState<ObjectQuickOpenItem[]>([]);
  const [objectQuickOpenLoading, setObjectQuickOpenLoading] = useState(false);
  const [objectQuickOpenError, setObjectQuickOpenError] = useState('');
  const [sqlCompletionData, setSQLCompletionData] = useState<SQLCompletionData>({
    profileID: '',
    database: '',
    objects: [],
    schemas: [],
  });
  const [objectQuickOpenActiveIndex, setObjectQuickOpenActiveIndex] = useState(0);
  const [objectQuickOpenInteractionMode, setObjectQuickOpenInteractionMode] = useState<'keyboard' | 'mouse'>('keyboard');
  const [savingScriptID, setSavingScriptID] = useState('');
  const handleRunRef = useRef<() => void>(() => { });
  const handleRunInNewResultTabRef = useRef<() => void>(() => { });
  const handleRunScriptRef = useRef<() => void>(() => { });
  const handleExplainRef = useRef<(kind: 'plan' | 'analyze') => void>(() => { });
  const handleDryRunRef = useRef<() => void>(() => { });
  // Stable for the grid's context; it calls the latest openForeignKeyTarget.
  const openForeignKeyTargetLatestRef = useRef<(target: LinkTarget) => void>(() => { });
  const openForeignKeyTargetRef = useRef((target: LinkTarget) => openForeignKeyTargetLatestRef.current(target));

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabID) ?? tabs[0],
    [activeTabID, tabs],
  );

  const activeObjectTab = useMemo(
    () => objectTabs.find((tab) => tab.id === activeWorkspaceTabID) ?? null,
    [activeWorkspaceTabID, objectTabs],
  );

  const activeActivityTab = activityTabs.find((tab) => tab.id === activeWorkspaceTabID) ?? null;
  const activeSchemaDiffTab = schemaDiffTabs.find((tab) => tab.id === activeWorkspaceTabID) ?? null;
  // What of the Schema diff tabs is saved (not their results).
  const schemaDiffPickersKey = schemaDiffTabs
    .map((tab) => [tab.id, tab.source.profileID, tab.source.database, tab.target.profileID, tab.target.database].join('/'))
    .join('|');
  const activeWorkspaceIsQuery = !activeObjectTab && !activeActivityTab && !activeSchemaDiffTab;
  const activeProfileID = activeObjectTab?.node.profileID || activeActivityTab?.profileID || activeSchemaDiffTab?.target.profileID
    || activeTab?.profileID || selectedProfileID;

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === activeProfileID) ?? null,
    [activeProfileID, profiles],
  );
  const activeEnvironment = profileEnvironment(selectedProfile);
  // A tab's open transaction lives on one connection and database: switching would strand it.
  const connectionPickerDisabled = !activeWorkspaceIsQuery || activeTab?.running || profiles.length === 0 || Boolean(activeTab?.transaction);
  const databaseOptionsState = activeProfileID ? databaseOptionsByProfileID[activeProfileID] : undefined;
  const selectedDatabase = activeObjectTab?.node.database || activeActivityTab?.database || activeSchemaDiffTab?.target.database
    || activeTab?.database || selectedProfile?.database || '';
  const databaseOptions = useMemo(() => {
    const databaseNames = databaseOptionsState?.databases ?? [];
    return uniqueStrings([selectedDatabase, selectedProfile?.database ?? '', ...databaseNames]);
  }, [databaseOptionsState?.databases, selectedDatabase, selectedProfile?.database]);
  const databasePickerDisabled =
    connectionPickerDisabled ||
    !activeProfileID ||
    (databaseOptionsState?.loading && databaseOptions.length === 0) ||
    databaseOptions.length === 0;
  const connectionStatus = useMemo(() => {
    if (loadingProfiles) {
      return {
        label: 'Loading',
        detail: 'Loading saved connections',
        kind: 'pending',
      };
    }

    if (!selectedProfile) {
      return {
        label: 'No connection',
        detail: 'Select a connection profile',
        kind: 'idle',
      };
    }

    if (databaseOptionsState?.loading || (!databaseOptionsState && activeWorkspaceIsQuery)) {
      return {
        label: 'Connecting',
        detail: `Setting up ${selectedProfile.name || selectedProfile.id}`,
        kind: 'pending',
      };
    }

    if (databaseOptionsState?.error) {
      return {
        label: 'Connection error',
        detail: databaseOptionsState.error,
        kind: 'error',
      };
    }

    return {
      label: 'Connected',
      detail: `${selectedProfile.name || selectedProfile.id}${selectedDatabase ? ` / ${selectedDatabase}` : ''}`,
      kind: 'connected',
    };
  }, [activeWorkspaceIsQuery, databaseOptionsState, loadingProfiles, selectedDatabase, selectedProfile]);
  const statusBarConnection = useMemo<StatusBarConnection | null>(() => {
    if (!selectedProfile || connectionStatus.kind !== 'connected') {
      return null;
    }
    const info = serverInfoByProfileID[selectedProfile.id];
    return {
      name: selectedProfile.name || selectedProfile.id,
      environment: profileEnvironment(selectedProfile),
      database: selectedDatabase,
      address: `${info?.user || selectedProfile.user}@${selectedProfile.host}:${selectedProfile.port}`,
      version: info?.version ?? '',
    };
  }, [connectionStatus.kind, selectedDatabase, selectedProfile, serverInfoByProfileID]);
  const runDisabledReason = useMemo(() => {
    if (!activeWorkspaceIsQuery) {
      return 'Open a query tab to run SQL.';
    }
    if (!activeTab) {
      return 'Open a query tab to run SQL.';
    }
    if (activeTab.running) {
      return 'A query is already running in this tab.';
    }
    if (checkingRunTabID === activeTab.id) {
      return 'Checking the query before running it.';
    }
    if (connectionStatus.kind === 'error') {
      return `Can't connect: ${describeConnectionError(connectionStatus.detail) ?? connectionStatus.detail}`;
    }
    if (connectionStatus.kind !== 'connected') {
      return connectionStatus.detail || 'Connection is not active.';
    }
    if (!selectedDatabase) {
      return 'Select a database before running a query.';
    }
    return '';
  }, [activeTab, activeWorkspaceIsQuery, checkingRunTabID, connectionStatus, selectedDatabase]);
  const runButtonDisabled = Boolean(runDisabledReason);
  const appBodyStyle = explorerPaneOpen
    ? ({
      '--explorer-pane-width': `${explorerPaneWidth}px`,
    } as CSSProperties)
    : undefined;
  const appBodyClassName = [
    'app-body',
    explorerPaneOpen ? '' : 'explorer-collapsed',
    historyOpen ? 'history-open' : '',
    activeResizeHandle ? `resizing-${activeResizeHandle}` : '',
  ].filter(Boolean).join(' ');
  // Object tabs show their data themselves; the query results pane belongs to query tabs.
  const showResultsPane = resultsPaneOpen && activeWorkspaceIsQuery;
  const workspaceStyle = showResultsPane
    ? ({
      '--results-pane-height': `${resultsPaneHeight}px`,
    } as CSSProperties)
    : undefined;

  const activeResultTab = useMemo(
    () => activeTab?.resultTabs.find((resultTab) => resultTab.id === activeTab.activeResultTabID) ?? null,
    [activeTab],
  );
  const visibleResult: ResultState = activeResultTab?.result ?? activeTab?.result ?? { schema: null, rows: null };
  const visibleJob = activeResultTab?.job ?? activeTab?.job ?? null;
  // A multi-statement run shows each statement's error in its own tab.
  const visibleStatements = visibleResult.statements?.length ? visibleResult.statements : null;
  const visibleError = activeResultTab
    ? activeResultTab.error || (visibleStatements ? '' : activeResultTab.job?.error?.message) || globalError
    : activeTab?.error || (visibleStatements ? '' : activeTab?.job?.error?.message) || globalError;
  const visibleRows = visibleStatements
    ? visibleStatements[Math.min(visibleResult.activeStatement ?? 0, visibleStatements.length - 1)].rows
    : visibleResult.rows;
  // An EXPLAIN (FORMAT JSON) result, from Ctrl+E or typed by hand, shows as a plan.
  const visiblePlan = useMemo(
    () => (visibleStatements ? null : explainPlanFromResult(visibleResult.schema, visibleResult.rows)),
    [visibleStatements, visibleResult.schema, visibleResult.rows],
  );
  const visibleRunning = activeResultTab?.running ?? activeTab?.running ?? false;
  const visibleActiveJobID = activeResultTab?.activeJobID ?? activeTab?.activeJobID ?? '';
  const status = visibleJob?.status ?? 'idle';
  const jobStatusItems = useMemo(
    () => collectJobStatusItems(tabs, objectTabs, profiles, activeWorkspaceTabID),
    [tabs, objectTabs, profiles, activeWorkspaceTabID],
  );
  const filteredObjectQuickOpenItems = useMemo(
    () => filterObjectQuickOpenItems(objectQuickOpenItems, objectQuickOpenQuery),
    [objectQuickOpenItems, objectQuickOpenQuery],
  );
  const visibleObjectQuickOpenItems = useMemo(
    () => filteredObjectQuickOpenItems.slice(0, 80),
    [filteredObjectQuickOpenItems],
  );

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    objectTabsRef.current = objectTabs;
  }, [objectTabs]);

  // Set while rendering, not in an effect: the editor's mount callback (a child
  // effect, which runs first) reads which tab it belongs to.
  activeTabIDRef.current = activeTabID;
  activeWorkspaceTabIDRef.current = activeWorkspaceTabID;

  useEffect(() => {
    try {
      window.localStorage.setItem(
        PANE_SIZE_STORAGE_KEY,
        JSON.stringify({ explorerPaneWidth, resultsPaneHeight }),
      );
    } catch {
      // Pane size persistence is cosmetic; ignore unavailable storage.
    }
  }, [explorerPaneWidth, resultsPaneHeight]);

  useEffect(() => {
    selectedProfileIDRef.current = activeProfileID;
  }, [activeProfileID]);

  useEffect(() => () => {
    sqlCompletionProviderRef.current?.dispose();
    sqlCompletionProviderRef.current = null;
    sqlFoldingProviderRef.current?.dispose();
    sqlFoldingProviderRef.current = null;
  }, []);

  useEffect(() => {
    sqlCompletionDataRef.current = sqlCompletionData;
    sqlColumnCompletionCacheRef.current.clear();
  }, [sqlCompletionData]);

  useEffect(() => {
    if (!activeWorkspaceIsQuery || !activeProfileID || !selectedDatabase) {
      setSQLCompletionData({ profileID: activeProfileID, database: selectedDatabase, objects: [], schemas: [] });
      return;
    }

    let canceled = false;

    async function loadSQLCompletionData() {
      try {
        const schemas = await ListExplorerSchemas(activeProfileID, selectedDatabase);
        const objectGroups = await Promise.all(
          schemas.map(async (schema) => {
            const objects = await ListExplorerSchemaObjects(activeProfileID, selectedDatabase, schema.name);
            return objects
              .filter((object): object is domain.ExplorerObject & { kind: SQLCompletionObject['kind'] } =>
                ['table', 'view', 'materialized_view', 'sequence', 'function', 'type'].includes(object.kind),
              )
              .map((object) => ({
                schema: object.schema,
                name: object.name,
                kind: object.kind,
              }));
          }),
        );

        if (!canceled) {
          setSQLCompletionData({
            profileID: activeProfileID,
            database: selectedDatabase,
            objects: objectGroups.flat().sort((left, right) =>
              left.schema.localeCompare(right.schema) ||
              left.name.localeCompare(right.name) ||
              objectKindLabel(left.kind).localeCompare(objectKindLabel(right.kind)),
            ),
            schemas: schemas.map((schema) => schema.name).sort((left, right) => left.localeCompare(right)),
          });
        }
      } catch {
        if (!canceled) {
          setSQLCompletionData({ profileID: activeProfileID, database: selectedDatabase, objects: [], schemas: [] });
        }
      }
    }

    void loadSQLCompletionData();

    return () => {
      canceled = true;
    };
  }, [activeWorkspaceIsQuery, activeProfileID, selectedDatabase]);

  useEffect(() => {
    if (!toast) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, 5000);

    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    let canceled = false;

    async function loadWorkspace() {
      try {
        // Profiles too, to drop tabs of deleted connections; fetched together so
        // the whole workspace is restored in one go (a click can't be undone by a late part).
        const [workspace, savedProfiles] = await Promise.all([
          loadWorkspaceWithRetries(() => canceled),
          ListProfiles().catch(() => [] as domain.ConnProfile[]),
        ]);
        if (canceled) {
          return;
        }

        // A workspace never saved (a first start) has no tabs: null, not [].
        const savedTabs = workspace.tabs ?? [];
        const restoredTabs = savedTabs
          .map((script, index) => editorTabFromScript(domain.ScriptTabState.createFrom(script), index + 1))
          .filter((tab) => tab.id);
        savedTabs.forEach((script) => {
          if (script.id && script.viewState) {
            viewStatesRef.current.set(script.id, script.viewState);
          }
        });

        // Object and Activity tabs come back as they were, but load nothing until shown.
        const knownProfiles = new Map(savedProfiles.map((profile) => [profile.id, profile.name || profile.id]));
        const restoredObjectTabs = (workspace.objectTabs ?? [])
          .filter((saved) => knownProfiles.has(saved.profileId))
          .map(objectTabFromWorkspace);
        const restoredActivityTabs = (workspace.activityTabs ?? [])
          .filter((saved) => knownProfiles.has(saved.profileId))
          .map((saved) => ({
            id: `activity:${saved.profileId}`,
            profileID: saved.profileId,
            database: saved.database,
            title: `Activity: ${knownProfiles.get(saved.profileId)}`,
          }));
        // A side whose connection is gone comes back empty.
        const keepSide = (profileID: string, database: string): SchemaDiffSide => (
          knownProfiles.has(profileID) ? { profileID, database } : { profileID: '', database: '' }
        );
        const restoredSchemaDiffTabs = (workspace.schemaDiffTabs ?? []).map((saved, index) => newSchemaDiffTab(
          index + 1,
          keepSide(saved.sourceProfileId, saved.sourceDatabase),
          keepSide(saved.targetProfileId, saved.targetDatabase),
        ));
        schemaDiffCounterRef.current = restoredSchemaDiffTabs.length;

        if (restoredTabs.length > 0) {
          const activeID = restoredTabs.some((tab) => tab.id === workspace.activeTabId)
            ? workspace.activeTabId
            : restoredTabs[0].id;
          const front = workspace.activeWorkspaceTabId;
          const frontIsOther = Boolean(front) && [...restoredObjectTabs, ...restoredActivityTabs, ...restoredSchemaDiffTabs].some((tab) => tab.id === front);
          setTabs(restoredTabs);
          setActiveTabID(activeID);
          setActiveWorkspaceTabID(frontIsOther ? front! : activeID);
          tabCounterRef.current = Math.max(1, ...restoredTabs.map((tab) => queryTabIndex(tab.id)));
        }
        setObjectTabs(restoredObjectTabs);
        setActivityTabs(restoredActivityTabs);
        setSchemaDiffTabs(restoredSchemaDiffTabs);
        // Saving starts only once the saved workspace is in: saving before
        // would write the empty start-up state over it.
        if (!canceled) {
          workspaceLoadedRef.current = true;
        }
      } catch (err) {
        if (!canceled) {
          showErrorToast(`Could not restore your open tabs: ${formatError(err)}. They are kept as saved: tab changes in this window won't be saved until it restarts.`);
        }
      }
    }

    void loadWorkspace();
    // Transactions held by the backend belonged to an earlier page (a reload): nothing
    // here can commit them, so release their locks now.
    void RollbackAllTransactions().catch(() => undefined);

    return () => {
      canceled = true;
    };
  }, []);

  useEffect(() => {
    if (!workspaceLoadedRef.current) {
      return;
    }

    if (workspaceSaveTimeoutRef.current !== null) {
      window.clearTimeout(workspaceSaveTimeoutRef.current);
    }

    workspaceSaveTimeoutRef.current = window.setTimeout(() => {
      const workspace = domain.ScriptWorkspace.createFrom({
        tabs: tabsRef.current.map((tab) => scriptStateFromTab(tab, viewStatesRef.current.get(tab.id))),
        activeTabId: activeTabIDRef.current,
        objectTabs: objectTabsRef.current.map((tab) => ({
          profileId: tab.node.profileID,
          database: tab.node.database ?? '',
          schema: tab.node.schema ?? '',
          name: tab.node.objectName ?? tab.node.label,
          kind: tab.node.kind,
          section: tab.section,
          dataFilter: tab.dataFilter,
        })),
        activityTabs: activityTabsRef.current.map((tab) => ({ profileId: tab.profileID, database: tab.database })),
        schemaDiffTabs: schemaDiffTabsRef.current.map((tab) => ({
          sourceProfileId: tab.source.profileID,
          sourceDatabase: tab.source.database,
          targetProfileId: tab.target.profileID,
          targetDatabase: tab.target.database,
        })),
        activeWorkspaceTabId: activeWorkspaceTabIDRef.current,
      });
      void SaveWorkspace(workspace).catch((err) => {
        showErrorToast(`Could not remember open scripts: ${formatError(err)}`);
      });
      workspaceSaveTimeoutRef.current = null;
    }, 400);

    return () => {
      if (workspaceSaveTimeoutRef.current !== null) {
        window.clearTimeout(workspaceSaveTimeoutRef.current);
        workspaceSaveTimeoutRef.current = null;
      }
    };
  }, [tabs, activeTabID, objectTabs, activityTabs, schemaDiffPickersKey, activeWorkspaceTabID, workspaceSaveRequest]);

  useEffect(() => {
    if (!workspaceLoadedRef.current) {
      return;
    }

    const dirtyTabs = tabs.filter((tab) => tab.sql !== tab.savedSQL);
    if (dirtyTabs.length === 0) {
      if (scriptAutosaveTimeoutRef.current !== null) {
        window.clearTimeout(scriptAutosaveTimeoutRef.current);
        scriptAutosaveTimeoutRef.current = null;
      }
      return;
    }

    if (scriptAutosaveTimeoutRef.current !== null) {
      window.clearTimeout(scriptAutosaveTimeoutRef.current);
    }

    scriptAutosaveTimeoutRef.current = window.setTimeout(() => {
      const currentDirtyTabs = tabsRef.current.filter((tab) => tab.sql !== tab.savedSQL);
      void Promise.all(currentDirtyTabs.map((tab) => saveEditorTab(tab, false)));
      scriptAutosaveTimeoutRef.current = null;
    }, SCRIPT_AUTOSAVE_DELAY_MS);

    return () => {
      if (scriptAutosaveTimeoutRef.current !== null) {
        window.clearTimeout(scriptAutosaveTimeoutRef.current);
        scriptAutosaveTimeoutRef.current = null;
      }
    };
  }, [tabs]);

  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent) {
      // Before Monaco, which has its own palette on F1.
      if (event.key === 'F1' || ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p')) {
        event.preventDefault();
        event.stopPropagation();
        setObjectQuickOpenOpen(false);
        setCommandPaletteOpen(true);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        event.stopPropagation();
        setObjectQuickOpenOpen(true);
        setObjectQuickOpenQuery('');
        setObjectQuickOpenActiveIndex(0);
        setObjectQuickOpenInteractionMode('keyboard');
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        cycleWorkspaceTab(event.shiftKey ? -1 : 1);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 't') {
        event.preventDefault();
        event.stopPropagation();
        addEditorTab();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'w') {
        event.preventDefault();
        event.stopPropagation();
        const activeWorkspaceTabID = activeWorkspaceTabIDRef.current;
        if (tabsRef.current.some((tab) => tab.id === activeWorkspaceTabID)) {
          closeEditorTab(activeWorkspaceTabID);
        } else if (objectTabsRef.current.some((tab) => tab.id === activeWorkspaceTabID)) {
          closeObjectTab(activeWorkspaceTabID);
        }
        return;
      }

      if (event.key === 'Escape') {
        setObjectQuickOpenOpen(false);
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, true);
  }, []);

  useEffect(() => {
    if (!objectQuickOpenOpen) {
      return;
    }

    window.setTimeout(() => {
      quickOpenInputRef.current?.focus();
      quickOpenInputRef.current?.select();
    }, 0);
  }, [objectQuickOpenOpen]);

  useEffect(() => {
    setObjectQuickOpenActiveIndex(0);
    setObjectQuickOpenInteractionMode('keyboard');
  }, [objectQuickOpenQuery, objectQuickOpenItems]);

  useEffect(() => {
    if (objectQuickOpenActiveIndex >= visibleObjectQuickOpenItems.length) {
      setObjectQuickOpenActiveIndex(Math.max(0, visibleObjectQuickOpenItems.length - 1));
    }
  }, [visibleObjectQuickOpenItems.length, objectQuickOpenActiveIndex]);

  useEffect(() => {
    if (!objectQuickOpenOpen || objectQuickOpenInteractionMode !== 'keyboard') {
      return;
    }

    const activeOption = quickOpenListRef.current?.querySelector<HTMLElement>(
      `[data-quick-open-index="${objectQuickOpenActiveIndex}"]`,
    );
    activeOption?.scrollIntoView({ block: 'nearest' });
  }, [objectQuickOpenOpen, objectQuickOpenActiveIndex, objectQuickOpenInteractionMode]);

  useEffect(() => {
    if (!objectQuickOpenOpen) {
      return;
    }

    const sourcesByKey = new Map<string, ObjectQuickOpenSource>();
    const addSource = (profileID: string, database: string) => {
      if (!profileID || !database) {
        return;
      }
      const profile = profiles.find((candidate) => candidate.id === profileID);
      if (!profile) {
        return;
      }
      sourcesByKey.set(`${profileID}:${database}`, {
        profileID,
        profileName: profile.name || profile.id,
        database,
      });
    };

    addSource(activeProfileID, selectedDatabase);
    tabs.forEach((tab) => addSource(tab.profileID, tab.database));
    objectTabs.forEach((tab) => addSource(tab.node.profileID, tab.node.database ?? ''));
    collectExplorerDatabaseSources(explorerNodes).forEach((source) => {
      addSource(source.profileID, source.database);
    });

    const sources = Array.from(sourcesByKey.values());

    if (sources.length === 0) {
      setObjectQuickOpenItems([]);
      setObjectQuickOpenLoading(false);
      setObjectQuickOpenError('Open or select a connection and database to open objects.');
      return;
    }

    let canceled = false;
    setObjectQuickOpenLoading(true);
    setObjectQuickOpenError('');

    async function loadQuickOpenObjects() {
      try {
        const sourceResults = await Promise.allSettled(
          sources.map(async (source) => {
            const schemas = await ListExplorerSchemas(source.profileID, source.database);
            const objectGroups = await Promise.all(
              schemas.map(async (schema) => {
                const objects = await ListExplorerSchemaObjects(source.profileID, source.database, schema.name);
                return objects
                  .filter((object): object is domain.ExplorerObject & { kind: ObjectQuickOpenItem['kind'] } =>
                    isInspectableExplorerObject({
                      id: '',
                      label: object.name,
                      kind: object.kind as ExplorerTreeNodeKind,
                      profileID: source.profileID,
                      database: source.database,
                      schema: object.schema,
                      objectName: object.name,
                      expanded: false,
                      loaded: true,
                      loading: false,
                      children: [],
                    }),
                  )
                  .map((object) => ({
                    id: quickOpenObjectID(source.profileID, source.database, object.schema, object.kind, object.name),
                    profileID: source.profileID,
                    profileName: source.profileName,
                    database: source.database,
                    schema: object.schema,
                    name: object.name,
                    kind: object.kind,
                  }));
              }),
            );
            return objectGroups.flat();
          }),
        );

        if (canceled) {
          return;
        }

        const items = sourceResults.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
        const failedCount = sourceResults.filter((result) => result.status === 'rejected').length;
        setObjectQuickOpenItems(
          items
            .sort((left, right) =>
              left.profileName.localeCompare(right.profileName) ||
              left.database.localeCompare(right.database) ||
              left.schema.localeCompare(right.schema) ||
              left.name.localeCompare(right.name) ||
              objectKindLabel(left.kind).localeCompare(objectKindLabel(right.kind)),
            ),
        );
        setObjectQuickOpenError(
          items.length === 0 && failedCount > 0
            ? 'Objects could not be loaded from the open connections.'
            : '',
        );
      } catch (err) {
        if (!canceled) {
          setObjectQuickOpenItems([]);
          setObjectQuickOpenError(formatError(err));
        }
      } finally {
        if (!canceled) {
          setObjectQuickOpenLoading(false);
        }
      }
    }

    void loadQuickOpenObjects();

    return () => {
      canceled = true;
    };
  }, [objectQuickOpenOpen, activeProfileID, selectedDatabase, tabs, objectTabs, explorerNodes, profiles]);

  useEffect(() => {
    if (!activeWorkspaceIsQuery || !activeProfileID || databaseOptionsByProfileID[activeProfileID]?.loading) {
      return;
    }

    let canceled = false;
    let finished = false;
    setDatabaseOptionsByProfileID((current) => ({
      ...current,
      [activeProfileID]: {
        databases: current[activeProfileID]?.databases ?? [],
        loading: true,
        error: '',
      },
    }));
    updateExplorerNode(explorerNodeID('profile', activeProfileID), (current) => ({
      ...current,
      loading: true,
      error: '',
    }));

    async function loadDatabases() {
      try {
        const databases = await ListExplorerDatabases(activeProfileID);
        if (canceled) {
          return;
        }

        const databaseNames = databases.map((database) => database.name);
        const profileDatabase = profiles.find((profile) => profile.id === activeProfileID)?.database ?? '';
        const fallbackDatabase = preferredDatabase(activeTab?.database ?? '', profileDatabase, databaseNames);
        setDatabaseOptionsByProfileID((current) => ({
          ...current,
          [activeProfileID]: { databases: databaseNames, loading: false, error: '' },
        }));
        updateExplorerNode(explorerNodeID('profile', activeProfileID), (current) => ({
          ...current,
          loading: false,
          error: '',
        }));
        if (activeTab && fallbackDatabase !== activeTab.database) {
          updateTab(activeTab.id, { database: fallbackDatabase });
        }
      } catch (err) {
        if (!canceled) {
          const message = formatError(err);
          setDatabaseOptionsByProfileID((current) => ({
            ...current,
            [activeProfileID]: {
              databases: current[activeProfileID]?.databases ?? [],
              loading: false,
              error: message,
            },
          }));
          updateExplorerNode(explorerNodeID('profile', activeProfileID), (current) => ({
            ...current,
            expanded: false,
            loaded: false,
            loading: false,
            error: message,
            children: [],
          }));
          // The connection stays selected: the toolbar shows the error (with
          // Retry) and the tree shows it under the connection.
        }
      }
    }

    void loadDatabases().finally(() => {
      finished = true;
    });

    return () => {
      canceled = true;
      if (!finished) {
        // Abandoned (another tab came to the front): clear the flag, or the
        // profile stays "Connecting" and this never loads again.
        const profileID = activeProfileID;
        setDatabaseOptionsByProfileID((current) => (current[profileID]?.loading
          ? { ...current, [profileID]: { ...current[profileID], loading: false } }
          : current));
        updateExplorerNode(explorerNodeID('profile', profileID), (current) => ({ ...current, loading: false }));
      }
    };
  }, [activeWorkspaceIsQuery, activeProfileID, connectionRetryCount]);

  useEffect(() => {
    setExplorerNodes((current) =>
      buildConnectionExplorerNodes(profiles, current, treeExpansionRef.current),
    );
  }, [profiles]);

  // Reopen what was expanded in the tree last time, once the profiles are known.
  useEffect(() => {
    // Wait for the tree nodes built from the loaded profiles (a render later).
    if (loadingProfiles || treeRestoreStartedRef.current || (profiles.length > 0 && explorerNodes.length === 0)) {
      return;
    }
    treeRestoreStartedRef.current = true;
    const stored = treeExpansionRef.current;
    const connections: ExplorerTreeNode[] = [];
    const collect = (list: ExplorerTreeNode[]) => list.forEach((node) => {
      if (node.kind === 'connection' && stored[node.id] === true) {
        connections.push(node);
      }
      collect(node.children);
    });
    collect(explorerNodes);

    for (const connection of connections) {
      updateExplorerNode(connection.id, (current) => ({ ...current, expanded: true, loading: true, error: '' }));
      loadExpandedSubtree(connection, stored, loadExplorerChildren)
        .then((subtree) => updateExplorerNode(connection.id, (current) => ({
          ...current,
          children: subtree.children,
          expanded: true,
          loaded: true,
          loading: false,
          error: '',
        })))
        .catch((err) => updateExplorerNode(connection.id, (current) => ({
          ...current,
          children: [],
          expanded: false,
          loaded: false,
          loading: false,
          error: formatError(err),
        })));
    }
  }, [loadingProfiles, explorerNodes, profiles.length]);

  // Remember what is expanded (debounced; not while profiles are loading, when
  // every saved entry would look like it belonged to a deleted connection).
  useEffect(() => {
    if (loadingProfiles) {
      return;
    }
    const timeout = window.setTimeout(() => {
      const next = nextTreeExpansion(explorerNodes, treeExpansionRef.current, new Set(profiles.map((profile) => profile.id)));
      treeExpansionRef.current = next;
      writeTreeExpansion(next);
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [explorerNodes, loadingProfiles, profiles]);

  useEffect(() => {
    window.localStorage.setItem(HISTORY_OPEN_STORAGE_KEY, historyOpen ? '1' : '0');
  }, [historyOpen]);

  useEffect(() => {
    window.localStorage.setItem(SIDE_PANE_VIEW_STORAGE_KEY, sidePaneView);
  }, [sidePaneView]);

  useEffect(() => {
    window.localStorage.setItem(CONTINUE_ON_ERROR_STORAGE_KEY, continueOnError ? '1' : '0');
  }, [continueOnError]);

  // Snippets are few: load them once (the command palette lists them too) and
  // keep the list in step with each save or delete.
  useEffect(() => {
    ListSnippets()
      .then((loaded) => {
        setSnippets(loaded ?? []);
        setSnippetsError('');
      })
      .catch((err) => setSnippetsError(`Could not load snippets: ${formatError(err)}`))
      .finally(() => setSnippetsLoading(false));
  }, []);

  // The history list: reloaded when shown, searched, rescoped, or after a run.
  const historyProfileID = historyScope === 'connection' ? activeProfileID : '';
  useEffect(() => {
    if (!historyOpen) {
      return;
    }
    let canceled = false;
    setHistoryLoading(true);
    const timeout = window.setTimeout(() => {
      ListHistory(domain.HistoryQuery.createFrom({ search: historySearch, profileId: historyProfileID, limit: HISTORY_PAGE_SIZE }))
        .then((entries) => {
          if (!canceled) {
            setHistoryEntries(entries ?? []);
            setHistoryError('');
          }
        })
        .catch((err) => !canceled && setHistoryError(formatError(err)))
        .finally(() => !canceled && setHistoryLoading(false));
    }, historySearch ? 150 : 0);
    return () => {
      canceled = true;
      window.clearTimeout(timeout);
    };
  }, [historyOpen, historySearch, historyProfileID, historyVersion]);

  // Server version for the status bar, read once per connection.
  useEffect(() => {
    const profileID = selectedProfile?.id;
    if (!profileID || connectionStatus.kind !== 'connected' || serverInfoByProfileID[profileID]) {
      return;
    }
    let canceled = false;
    GetServerInfo(profileID)
      .then((info) => {
        if (!canceled) {
          setServerInfoByProfileID((current) => ({ ...current, [profileID]: info }));
        }
      })
      .catch(() => {
        // Only decoration: the status bar falls back to the profile's details.
      });
    return () => {
      canceled = true;
    };
  }, [connectionStatus.kind, selectedProfile?.id, serverInfoByProfileID]);

  useEffect(() => {
    let canceled = false;

    async function refreshWindowState() {
      try {
        const maximized = await WindowIsMaximised();
        if (!canceled) {
          setWindowMaximized(maximized);
        }
      } catch {
        // Window state is cosmetic; ignore runtime lookup failures.
      }
    }

    void refreshWindowState();
    window.addEventListener('resize', refreshWindowState);

    return () => {
      canceled = true;
      window.removeEventListener('resize', refreshWindowState);
    };
  }, []);

  useEffect(() => {
    function findTabByJobID(jobID: string) {
      const owner = jobOwnersRef.current.get(jobID);
      if (owner && !owner.resultTabID) {
        const tab = tabsRef.current.find((candidate) => candidate.id === owner.tabID);
        // A tab already running a different job ignores a stale event for this one.
        return tab && (!tab.activeJobID || tab.activeJobID === jobID) ? tab : undefined;
      }
      return tabsRef.current.find((tab) => tab.activeJobID === jobID || tab.job?.jobId === jobID);
    }

    function findResultTabByJobID(jobID: string) {
      const owner = jobOwnersRef.current.get(jobID);
      for (const tab of tabsRef.current) {
        const resultTab = tab.resultTabs.find(
          (candidate) => (owner?.resultTabID ? candidate.id === owner.resultTabID : false)
            || candidate.activeJobID === jobID || candidate.job?.jobId === jobID,
        );
        if (resultTab) {
          return { tab, resultTab };
        }
      }
      return null;
    }

    function findObjectTabByJobID(jobID: string) {
      return objectTabsRef.current.find(
        (tab) => tab.dataActiveJobID === jobID || tab.dataJob?.jobId === jobID,
      );
    }

    function applyJobSummary(rawSummary: unknown) {
      const summary = domain.JobSummary.createFrom(rawSummary);
      const tab = findTabByJobID(summary.jobId);
      if (tab) {
        if (isStaleJobSummary(tab.job, summary)) {
          return;
        }
        updateTab(tab.id, {
          job: summary,
          running: !terminalStatuses.has(summary.status),
          activeJobID: terminalStatuses.has(summary.status) ? '' : tab.activeJobID,
        });
        return;
      }

      const resultMatch = findResultTabByJobID(summary.jobId);
      if (resultMatch) {
        if (isStaleJobSummary(resultMatch.resultTab.job, summary)) {
          return;
        }
        updateQueryResultTab(resultMatch.tab.id, resultMatch.resultTab.id, {
          job: summary,
          running: !terminalStatuses.has(summary.status),
          activeJobID: terminalStatuses.has(summary.status) ? '' : resultMatch.resultTab.activeJobID,
        });
        return;
      }

      const objectTab = findObjectTabByJobID(summary.jobId);
      if (objectTab) {
        if (isStaleJobSummary(objectTab.dataJob, summary)) {
          return;
        }
        updateObjectTab(objectTab.id, {
          dataJob: summary,
          dataRunning: !terminalStatuses.has(summary.status),
          dataActiveJobID: terminalStatuses.has(summary.status) ? '' : objectTab.dataActiveJobID,
        });
      }
    }

    function applyCompletedJob(rawSummary: unknown) {
      const summary = domain.JobSummary.createFrom(rawSummary);
      noteHistoryJobEnded(summary);
      recordLastRun(summary);
      const transactionTabID = transactionJobsRef.current.get(summary.jobId);
      if (transactionTabID) {
        transactionJobsRef.current.delete(summary.jobId);
        applyTransactionState(transactionTabID, summary);
      }
      const tab = findTabByJobID(summary.jobId);
      if (tab) {
        updateTab(tab.id, {
          job: summary,
          running: false,
          activeJobID: '',
        });

        if (shouldLoadResults(summary)) {
          void loadFirstResultPage(summary.profileId || tab.profileID || selectedProfileIDRef.current, summary, tab.id);
        }
        return;
      }

      const resultMatch = findResultTabByJobID(summary.jobId);
      if (resultMatch) {
        updateQueryResultTab(resultMatch.tab.id, resultMatch.resultTab.id, {
          job: summary,
          running: false,
          activeJobID: '',
        });

        if (shouldLoadResults(summary)) {
          void loadFirstResultTabPage(
            summary.profileId || resultMatch.resultTab.profileID || selectedProfileIDRef.current,
            summary,
            resultMatch.tab.id,
            resultMatch.resultTab.id,
          );
        }
        return;
      }

      const objectTab = findObjectTabByJobID(summary.jobId);
      if (objectTab) {
        updateObjectTab(objectTab.id, {
          dataJob: summary,
          dataRunning: false,
          dataActiveJobID: '',
          dataError: summary.status === 'succeeded' ? '' : jobStatusError(summary),
        });

        if (summary.status === 'succeeded') {
          void loadFirstObjectDataPage(summary.profileId || objectTab.node.profileID, summary, objectTab.id);
        }
      }
      if (!objectTab) {
        // A fast job can finish before its tab knows the job ID: keep the
        // summary for executeQuery to pick up.
        earlyCompletedJobsRef.current.set(summary.jobId, summary);
        window.setTimeout(() => earlyCompletedJobsRef.current.delete(summary.jobId), 30000);
      }
    }

    function applyResultSet(rawEvent: unknown) {
      const event = rawEvent as JobResultSetEvent;
      const summary = domain.JobSummary.createFrom(event.summary);
      const tab = findTabByJobID(summary.jobId);
      if (tab) {
        updateTab(tab.id, (current) => ({
          ...current,
          job: isStaleJobSummary(current.job, summary) ? current.job : summary,
          result: {
            ...current.result,
            schema: domain.ResultSchema.createFrom(event.schema),
          },
        }));
        return;
      }

      const resultMatch = findResultTabByJobID(summary.jobId);
      if (resultMatch) {
        updateQueryResultTab(resultMatch.tab.id, resultMatch.resultTab.id, (current) => ({
          ...current,
          job: isStaleJobSummary(current.job, summary) ? current.job : summary,
          result: {
            ...current.result,
            schema: domain.ResultSchema.createFrom(event.schema),
          },
        }));
        return;
      }

      const objectTab = findObjectTabByJobID(summary.jobId);
      if (objectTab) {
        updateObjectTab(objectTab.id, (current) => ({
          ...current,
          dataJob: isStaleJobSummary(current.dataJob, summary) ? current.dataJob : summary,
          data: {
            ...current.data,
            schema: domain.ResultSchema.createFrom(event.schema),
          },
        }));
      }
    }

    const unsubscribe = [
      EventsOn('job:queued', applyJobSummary),
      EventsOn('job:started', applyJobSummary),
      EventsOn('job:resultset', applyResultSet),
      EventsOn('job:completed', applyCompletedJob),
      EventsOn('job:failed', applyCompletedJob),
      EventsOn('job:canceled', applyCompletedJob),
    ];

    return () => {
      unsubscribe.forEach((off) => off());
    };
  }, []);

  async function refreshProfiles(selectID?: string) {
    const nextProfiles = await ListProfiles();
    const nextSelectedID = selectID && nextProfiles.some((profile) => profile.id === selectID) ? selectID : '';
    const nextSelectedProfile = nextProfiles.find((profile) => profile.id === nextSelectedID);
    setProfiles(nextProfiles);
    setSelectedProfileID((current) =>
      nextSelectedID || (nextProfiles.some((profile) => profile.id === current) ? current : ''),
    );
    setTabs((current) =>
      current.map((tab) => {
        const profile = nextProfiles.find((candidate) => candidate.id === tab.profileID);
        if (profile) {
          return { ...tab, database: tab.database || profile.database };
        }
        return {
          ...tab,
          profileID: nextSelectedID,
          database: nextSelectedProfile?.database ?? '',
        };
      }),
    );
    return nextProfiles;
  }

  useEffect(() => {
    let canceled = false;

    async function loadProfiles() {
      setLoadingProfiles(true);
      setGlobalError('');

      try {
        const nextProfiles = await refreshProfiles();
        if (canceled) {
          return;
        }

        void nextProfiles;
      } catch (err) {
        if (!canceled) {
          setGlobalError(formatError(err));
        }
      } finally {
        if (!canceled) {
          setLoadingProfiles(false);
        }
      }
    }

    void loadProfiles();

    return () => {
      canceled = true;
    };
  }, []);

  async function loadSQLColumnCompletions(
    completionData: SQLCompletionData,
    relations: SQLReferencedRelation[],
  ) {
    const uniqueRelations = Array.from(
      new Map(relations.map((relation) => [`${relation.schema}.${relation.name}`, relation])).values(),
    );
    const columnGroups = await Promise.all(
      uniqueRelations.map(async (relation) => {
        const cacheKey = [
          completionData.profileID,
          completionData.database,
          relation.schema,
          relation.name,
        ].join(':');
        const cachedColumns = sqlColumnCompletionCacheRef.current.get(cacheKey);
        if (cachedColumns) {
          return cachedColumns;
        }

        const tableInfo = await GetTableInfo(
          completionData.profileID,
          completionData.database,
          relation.schema,
          relation.name,
        );
        const columns = tableInfo.columns.map((column) => ({
          table: relation.alias || relation.name,
          schema: relation.schema,
          name: column.name,
          dataType: column.dataType,
        }));
        sqlColumnCompletionCacheRef.current.set(cacheKey, columns);
        return columns;
      }),
    );

    const dedupedColumns = new Map<string, SQLCompletionColumn>();
    columnGroups.flat().forEach((column) => {
      const key = `${column.table}.${column.name}.${column.dataType}`;
      if (!dedupedColumns.has(key)) {
        dedupedColumns.set(key, column);
      }
    });
    return Array.from(dedupedColumns.values()).sort((left, right) =>
      left.name.localeCompare(right.name) ||
      left.table.localeCompare(right.table),
    );
  }

  const handleEditorBeforeMount: BeforeMount = (monaco) => {
    sqlCompletionProviderRef.current?.dispose();
    sqlFoldingProviderRef.current?.dispose();
    sqlCompletionProviderRef.current = monaco.languages.registerCompletionItemProvider('sql', {
      triggerCharacters: ['.', ' '],
      provideCompletionItems: async (model, position) => {
        const context = getSQLCompletionContext(model, position);
        if (!context) {
          return { suggestions: [] };
        }

        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        const completionData = sqlCompletionDataRef.current;
        const keywordSuggestions = Array.from(SQL_KEYWORDS)
          .sort((left, right) => left.localeCompare(right))
          .map<languages.CompletionItem>((keyword) => ({
            label: keyword.toUpperCase(),
            kind: monaco.languages.CompletionItemKind.Keyword,
            insertText: keyword.toUpperCase(),
            range,
          }));
        const functionSuggestions = SQL_FUNCTIONS.map<languages.CompletionItem>((functionName) => ({
          label: functionName,
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: `${functionName}($0)`,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        }));
        const schemaSuggestions = completionData.schemas.map<languages.CompletionItem>((schema) => ({
          label: schema,
          kind: monaco.languages.CompletionItemKind.Module,
          detail: 'schema',
          insertText: quoteIdentifier(schema),
          range,
        }));
        const buildObjectSuggestions = (objects: SQLCompletionObject[]) => objects.map<languages.CompletionItem>((object) => ({
          label: object.name,
          kind:
            object.kind === 'function'
              ? monaco.languages.CompletionItemKind.Function
              : object.kind === 'type'
                ? monaco.languages.CompletionItemKind.Class
                : monaco.languages.CompletionItemKind.Struct,
          detail: `${object.schema} - ${objectKindLabel(object.kind).toLowerCase()}`,
          insertText: quoteIdentifier(object.name),
          range,
        }));
        const objectSuggestions = buildObjectSuggestions(completionData.objects);
        const relations = getSQLReferencedRelations(model, position, completionData);
        const qualifier = context.qualifier.toLowerCase();
        const qualifiedRelations = qualifier
          ? relations.filter((relation) =>
            relation.alias.toLowerCase() === qualifier ||
            relation.name.toLowerCase() === qualifier,
          )
          : relations;
        const columnSuggestions = context.kind === 'column'
          ? (await loadSQLColumnCompletions(completionData, qualifiedRelations)).map<languages.CompletionItem>((column) => ({
            label: column.name,
            kind: monaco.languages.CompletionItemKind.Field,
            detail: `${column.table} - ${column.dataType}`,
            insertText: quoteIdentifier(column.name),
            range,
          }))
          : [];

        if (context.kind === 'object') {
          if (qualifier) {
            const childObjects = completionData.objects.filter((object) => object.schema.toLowerCase() === qualifier);
            return { suggestions: buildObjectSuggestions(childObjects) };
          }
          return { suggestions: [...schemaSuggestions, ...objectSuggestions] };
        }

        if (context.kind === 'column') {
          if (qualifier) {
            if (qualifiedRelations.length > 0) {
              return { suggestions: columnSuggestions };
            }
            const childObjects = completionData.objects.filter((object) => object.schema.toLowerCase() === qualifier);
            return { suggestions: buildObjectSuggestions(childObjects) };
          }
          return { suggestions: [...columnSuggestions, ...functionSuggestions, ...keywordSuggestions] };
        }

        if (context.kind === 'function') {
          return { suggestions: [...functionSuggestions, ...keywordSuggestions] };
        }

        return { suggestions: keywordSuggestions };
      },
    });
    sqlFoldingProviderRef.current = monaco.languages.registerFoldingRangeProvider('sql', {
      provideFoldingRanges: (model) => buildSQLFoldingRanges(model),
    });

    monaco.editor.defineTheme('db-explorer-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: '', foreground: 'abb2bf', background: '101318' },
        { token: 'keyword', foreground: 'c678dd' },
        { token: 'keyword.control', foreground: 'c678dd' },
        { token: 'keyword.operator', foreground: 'abb2bf' },
        { token: 'operator', foreground: '56b6c2' },
        { token: 'operator.sql', foreground: '56b6c2' },
        { token: 'string', foreground: '98c379' },
        { token: 'string.sql', foreground: '98c379' },
        { token: 'number', foreground: 'd19a66' },
        { token: 'comment', foreground: '7f848e' },
        { token: 'predefined', foreground: '61afef' },
        { token: 'predefined.sql', foreground: '61afef' },
        { token: 'type', foreground: '56b6c2' },
        { token: 'variable', foreground: 'e06c75' },
        { token: 'identifier', foreground: 'abb2bf' },
        { token: 'delimiter', foreground: 'abb2bf' },
      ],
      colors: {
        'editor.background': '#101318',
        'editor.foreground': '#abb2bf',
        'editorGutter.background': '#101318',
        'editorLineNumber.foreground': '#667187',
        'editorLineNumber.activeForeground': '#abb2bf',
        'editorCursor.foreground': '#528bff',
        'editor.selectionBackground': '#67769660',
        'editor.inactiveSelectionBackground': '#2c313c',
        'editor.lineHighlightBackground': '#2c313c',
        'editorIndentGuide.background1': '#3a4250',
        'editorIndentGuide.activeBackground1': '#667187',
        'menu.background': '#171d26',
        'menu.foreground': '#cbd3df',
        'menu.selectionBackground': '#222a35',
        'menu.selectionForeground': '#eef3fb',
        'menu.separatorBackground': '#323946',
        'menu.border': '#323946',
        'editorWidget.background': '#171d26',
        'editorWidget.foreground': '#cbd3df',
        'editorWidget.border': '#323946',
      },
    });
  };

  const handleEditorMount: OnMount = (mountedEditor) => {
    editorRef.current = mountedEditor;
    setEditorMountCount((count) => count + 1);

    // The editor is remounted per tab: put its cursor and scroll back, and keep them up to date.
    const viewTabID = activeTabIDRef.current;
    const savedView = viewStatesRef.current.get(viewTabID);
    if (savedView) {
      // On the next frame: restoring inside the mount callback cancels work Monaco
      // still has pending for the new model, which surfaces as a "Canceled" error.
      window.requestAnimationFrame(() => {
        if (!mountedEditor.getModel()) {
          return;
        }
        try {
          mountedEditor.restoreViewState(JSON.parse(savedView));
        } catch {
          viewStatesRef.current.delete(viewTabID);
        }
      });
    }
    let viewTimer = 0;
    const rememberView = () => {
      window.clearTimeout(viewTimer);
      viewTimer = window.setTimeout(() => {
        const view = mountedEditor.saveViewState();
        if (view && mountedEditor.getModel()) {
          viewStatesRef.current.set(viewTabID, JSON.stringify(view));
          setWorkspaceSaveRequest((count) => count + 1);
        }
      }, 300);
    };
    mountedEditor.onDidChangeCursorSelection(rememberView);
    mountedEditor.onDidScrollChange(rememberView);
    const identifierDecorations = mountedEditor.createDecorationsCollection();
    const refreshIdentifierDecorations = () => {
      const model = mountedEditor.getModel();
      identifierDecorations.set(model ? buildSQLIdentifierDecorations(model.getValue()) : []);
    };

    refreshIdentifierDecorations();
    mountedEditor.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => {
      handleRunRef.current();
    });
    mountedEditor.addCommand(KeyMod.CtrlCmd | KeyCode.Backslash, () => {
      handleRunInNewResultTabRef.current();
    });
    mountedEditor.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter, () => {
      handleRunScriptRef.current();
    });
    mountedEditor.addAction({
      id: 'db-explorer.explain',
      label: 'Explain',
      keybindings: [KeyMod.CtrlCmd | KeyCode.KeyE],
      contextMenuGroupId: '0_run',
      contextMenuOrder: 1,
      run: () => handleExplainRef.current('plan'),
    });
    mountedEditor.addAction({
      id: 'db-explorer.explain-analyze',
      label: 'Explain Analyze (runs the statement)',
      keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyE],
      contextMenuGroupId: '0_run',
      contextMenuOrder: 2,
      run: () => handleExplainRef.current('analyze'),
    });
    mountedEditor.addAction({
      id: 'db-explorer.dry-run',
      label: 'Dry run (rolled back)',
      keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyD],
      contextMenuGroupId: '0_run',
      contextMenuOrder: 3,
      run: () => handleDryRunRef.current(),
    });
    const formatEditorRange = (
      codeEditor: editor.ICodeEditor,
      range: IRange,
      source: string,
      editSource: string,
    ) => {
      const formatted = formatSQL(source);
      codeEditor.pushUndoStop();
      codeEditor.executeEdits(editSource, [{ range, text: formatted }]);
      codeEditor.pushUndoStop();
    };

    mountedEditor.addAction({
      id: 'db-explorer.format-selection-sql',
      label: 'Format SQL',
      precondition: 'editorHasSelection',
      keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyI],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1,
      run: (codeEditor) => {
        const model = codeEditor.getModel();
        const selection = codeEditor.getSelection();
        if (!model || !selection || selection.isEmpty()) {
          return;
        }

        formatEditorRange(codeEditor, selection, model.getValueInRange(selection), 'format-sql-selection');
      },
    });
    mountedEditor.addAction({
      id: 'db-explorer.save-as-snippet',
      label: 'Save as Snippet…',
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 3,
      run: (codeEditor) => {
        // The selection, or else the statement at the cursor, like a run.
        const target = getSQLExecutionTarget(codeEditor, codeEditor.getValue());
        openSnippetDialog(snippetDraft({ sql: target.sql }));
      },
    });
    mountedEditor.addAction({
      id: 'db-explorer.format-script',
      label: 'Format Script',
      precondition: '!editorHasSelection',
      keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyI],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1,
      run: (codeEditor) => {
        const model = codeEditor.getModel();
        if (!model) {
          return;
        }

        formatEditorRange(codeEditor, model.getFullModelRange(), model.getValue(), 'format-sql-script');
      },
    });
    mountedEditor.addAction({
      id: 'db-explorer.format-current-sql',
      label: 'Format this SQL',
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 2,
      run: (codeEditor) => {
        const model = codeEditor.getModel();
        if (!model) {
          return;
        }

        const target = getSQLStatementAtCursor(codeEditor);
        if (!target.sql.trim()) {
          return;
        }

        formatEditorRange(
          codeEditor,
          {
            startLineNumber: model.getPositionAt(target.startOffset).lineNumber,
            startColumn: model.getPositionAt(target.startOffset).column,
            endLineNumber: model.getPositionAt(target.endOffset).lineNumber,
            endColumn: model.getPositionAt(target.endOffset).column,
          },
          target.sql,
          'format-current-sql',
        );
      },
    });
    mountedEditor.onDidChangeModelContent((event) => {
      const model = mountedEditor.getModel();
      if (!model || event.isFlush) {
        return;
      }

      event.changes.forEach((change) => {
        if (!change.text || !isSQLKeywordDelimiter(change.text[change.text.length - 1] ?? '')) {
          return;
        }

        uppercaseSQLKeywordBeforePosition(
          mountedEditor,
          model.getPositionAt(change.rangeOffset + change.text.length),
        );
      });
      refreshIdentifierDecorations();
    });
  };

  /** A script tab's run finished: remember it as the tab's last run. */
  function recordLastRun(summary: domain.JobSummary) {
    const run = lastRunJobsRef.current.get(summary.jobId);
    if (!run) {
      return;
    }
    lastRunJobsRef.current.delete(summary.jobId);
    updateTab(run.tabID, {
      lastRun: {
        sql: run.sql,
        database: run.database,
        at: summary.endedAt || Date.now(),
        status: summary.status,
        summary: lastRunSummary(summary),
      },
    });
  }

  /** A manual-commit job finished: note whether it left the tab's transaction open. */
  function applyTransactionState(tabID: string, summary: domain.JobSummary) {
    updateTab(tabID, (current) => {
      const state = summary.transactionState;
      if ((state !== 'open' && state !== 'failed') || !summary.transactionSessionId) {
        return { ...current, transaction: undefined };
      }
      const same = current.transaction?.sessionID === summary.transactionSessionId;
      return {
        ...current,
        transaction: {
          profileID: summary.profileId || current.profileID,
          sessionID: summary.transactionSessionId,
          state,
          startedAt: same ? current.transaction!.startedAt : summary.startedAt || Date.now(),
          runs: (same ? current.transaction!.runs : 0) + 1,
        },
      };
    });
  }

  /** Commits or rolls back a tab's open transaction. Resolves true once it is over. */
  async function endTransaction(tabID: string, commit: boolean) {
    const tab = tabsRef.current.find((candidate) => candidate.id === tabID);
    const transaction = tab?.transaction;
    if (!tab || !transaction || endingTransactionTabID) {
      return false;
    }
    setEndingTransactionTabID(tabID);
    try {
      await (commit ? CommitTransaction : RollbackTransaction)(transaction.profileID, transaction.sessionID);
      showToast(commit ? 'Transaction committed.' : 'Transaction rolled back.', 'info');
    } catch (err) {
      const message = formatError(err);
      if (/still running/.test(message)) {
        showErrorToast(message);
        return false;
      }
      // Any other failure ends the transaction too: the backend has closed its session.
      showErrorToast(`${commit ? 'Commit' : 'Rollback'} failed: ${message}`);
    } finally {
      setEndingTransactionTabID('');
    }
    updateTab(tabID, { transaction: undefined });
    return true;
  }

  function updateTab(tabID: string, patch: Partial<EditorTab> | ((tab: EditorTab) => EditorTab)) {
    setTabs((current) =>
      current.map((tab) => {
        if (tab.id !== tabID) {
          return tab;
        }
        return typeof patch === 'function' ? patch(tab) : { ...tab, ...patch };
      }),
    );
  }

  function updateQueryResultTab(
    tabID: string,
    resultTabID: string,
    patch: Partial<QueryResultTab> | ((resultTab: QueryResultTab) => QueryResultTab),
  ) {
    updateTab(tabID, (tab) => ({
      ...tab,
      resultTabs: tab.resultTabs.map((resultTab) => {
        if (resultTab.id !== resultTabID) {
          return resultTab;
        }
        return typeof patch === 'function' ? patch(resultTab) : { ...resultTab, ...patch };
      }),
    }));
  }

  function showToast(message: string, kind: 'error' | 'info') {
    toastCounterRef.current += 1;
    setToast({ id: toastCounterRef.current, message, kind });
  }

  function showErrorToast(message: string) {
    showToast(message, 'error');
  }

  function updateObjectTab(
    tabID: string,
    patch: Partial<ObjectInfoTab> | ((tab: ObjectInfoTab) => ObjectInfoTab),
  ) {
    setObjectTabs((current) =>
      current.map((tab) => {
        if (tab.id !== tabID) {
          return tab;
        }
        return typeof patch === 'function' ? patch(tab) : { ...tab, ...patch };
      }),
    );
  }

  function updateActiveTabSQL(value: string) {
    if (activeTab) {
      updateTab(activeTab.id, { sql: value });
    }
  }

  function updateActiveConnection(profileID: string) {
    const profile = profiles.find((candidate) => candidate.id === profileID);
    const databaseNames = databaseOptionsByProfileID[profileID]?.databases ?? [];
    const database = preferredDatabase('', profile?.database ?? '', databaseNames);
    setGlobalError('');
    setToast(null);
    setSelectedProfileID(profileID);
    if (activeWorkspaceIsQuery && activeTab) {
      updateTab(activeTab.id, { profileID, database });
    }
  }

  function updateActiveDatabase(database: string) {
    if (activeWorkspaceIsQuery && activeTab) {
      updateTab(activeTab.id, { database });
    }
  }

  function handleExplorerResizePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    const startX = event.clientX;
    const startWidth = explorerPaneWidth;
    setActiveResizeHandle('explorer');

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const maxWidth = Math.max(MIN_EXPLORER_PANE_WIDTH, window.innerWidth - MIN_WORKSPACE_WIDTH);
      setExplorerPaneWidth(clamp(startWidth + moveEvent.clientX - startX, MIN_EXPLORER_PANE_WIDTH, maxWidth));
    };

    const stopResize = () => {
      setActiveResizeHandle(null);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
  }

  function handleResultsResizePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    const startY = event.clientY;
    const startHeight = resultsPaneHeight;
    setActiveResizeHandle('results');

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const maxHeight = Math.max(MIN_RESULTS_PANE_HEIGHT, window.innerHeight - MIN_EDITOR_HEIGHT - 66);
      setResultsPaneHeight(clamp(startHeight + startY - moveEvent.clientY, MIN_RESULTS_PANE_HEIGHT, maxHeight));
    };

    const stopResize = () => {
      setActiveResizeHandle(null);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
  }

  function handleExplorerResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }

    event.preventDefault();
    const maxWidth = Math.max(MIN_EXPLORER_PANE_WIDTH, window.innerWidth - MIN_WORKSPACE_WIDTH);
    if (event.key === 'Home') {
      setExplorerPaneWidth(MIN_EXPLORER_PANE_WIDTH);
      return;
    }
    if (event.key === 'End') {
      setExplorerPaneWidth(maxWidth);
      return;
    }
    setExplorerPaneWidth((current) =>
      clamp(
        current + (event.key === 'ArrowRight' ? RESIZE_KEYBOARD_STEP : -RESIZE_KEYBOARD_STEP),
        MIN_EXPLORER_PANE_WIDTH,
        maxWidth,
      ),
    );
  }

  function handleResultsResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }

    event.preventDefault();
    const maxHeight = Math.max(MIN_RESULTS_PANE_HEIGHT, window.innerHeight - MIN_EDITOR_HEIGHT - 66);
    if (event.key === 'Home') {
      setResultsPaneHeight(MIN_RESULTS_PANE_HEIGHT);
      return;
    }
    if (event.key === 'End') {
      setResultsPaneHeight(maxHeight);
      return;
    }
    setResultsPaneHeight((current) =>
      clamp(
        current + (event.key === 'ArrowUp' ? RESIZE_KEYBOARD_STEP : -RESIZE_KEYBOARD_STEP),
        MIN_RESULTS_PANE_HEIGHT,
        maxHeight,
      ),
    );
  }

  async function saveEditorTab(tab: EditorTab, chooseLocation: boolean) {
    if (!chooseLocation && tab.sql === tab.savedSQL) {
      return;
    }

    if (scriptAutosaveTimeoutRef.current !== null) {
      window.clearTimeout(scriptAutosaveTimeoutRef.current);
      scriptAutosaveTimeoutRef.current = null;
    }

    setSavingScriptID(tab.id);
    try {
      const response = await SaveScript(domain.SaveScriptRequest.createFrom({
        path: chooseLocation ? '' : tab.path,
        title: tab.title,
        sql: tab.sql,
        profileId: tab.profileID,
        database: tab.database,
        chooseLocation,
        defaultFilename: scriptDefaultFilename(tab),
      }));

      if (!response.path && chooseLocation) {
        return;
      }

      // Clear only an error left by an earlier save: other messages in the
      // results pane (e.g. a blocked run) must survive the autosave.
      updateTab(tab.id, (current) => ({
        ...current,
        path: response.path || tab.path,
        title: response.title || tab.title,
        savedSQL: tab.sql,
        error: current.error.startsWith(SCRIPT_SAVE_ERROR_PREFIX) ? '' : current.error,
      }));
    } catch (err) {
      updateTab(tab.id, { error: `${SCRIPT_SAVE_ERROR_PREFIX}${formatError(err)}` });
    } finally {
      setSavingScriptID('');
    }
  }

  function handleSaveActiveScriptAs() {
    if (activeWorkspaceIsQuery && activeTab) {
      void saveEditorTab(activeTab, true);
    }
  }

  function addEditorTab() {
    const nextIndex = tabCounterRef.current + 1;
    tabCounterRef.current = nextIndex;
    const nextTab = createEditorTab(nextIndex, activeProfileID, selectedDatabase);
    setTabs((current) => [...current, nextTab]);
    setActiveTabID(nextTab.id);
    setActiveWorkspaceTabID(nextTab.id);
  }

  function cycleWorkspaceTab(direction: 1 | -1) {
    const tabIDs = [
      ...tabsRef.current.map((tab) => tab.id),
      ...objectTabsRef.current.map((tab) => tab.id),
      ...activityTabsRef.current.map((tab) => tab.id),
      ...schemaDiffTabsRef.current.map((tab) => tab.id),
    ];
    if (tabIDs.length <= 1) {
      return;
    }

    const activeIndex = tabIDs.indexOf(activeWorkspaceTabIDRef.current);
    const nextIndex = activeIndex === -1
      ? 0
      : (activeIndex + direction + tabIDs.length) % tabIDs.length;
    const nextTabID = tabIDs[nextIndex];

    if (tabsRef.current.some((tab) => tab.id === nextTabID)) {
      setActiveTabID(nextTabID);
    }
    setActiveWorkspaceTabID(nextTabID);
  }

  function closeEditorTab(tabID: string, transactionEnded = false) {
    const tab = tabsRef.current.find((candidate) => candidate.id === tabID);
    if (!tab || tab.running || tab.resultTabs.some((resultTab) => resultTab.running) || tabsRef.current.length <= 1) {
      return;
    }
    if (tab.transaction && !transactionEnded) {
      setCloseTransactionTabID(tabID);
      return;
    }

    const remainingTabs = tabsRef.current.filter((candidate) => candidate.id !== tabID);
    setTabs(remainingTabs);
    if (activeTabIDRef.current === tabID) {
      setActiveTabID(remainingTabs[0]?.id ?? '');
    }
    if (activeWorkspaceTabIDRef.current === tabID) {
      setActiveWorkspaceTabID(remainingTabs[0]?.id ?? objectTabsRef.current[0]?.id ?? '');
    }
  }

  function closeResultTab(tabID: string, resultTabID: string) {
    const tab = tabsRef.current.find((candidate) => candidate.id === tabID);
    const resultTabIndex = tab?.resultTabs.findIndex((candidate) => candidate.id === resultTabID) ?? -1;
    const resultTab = resultTabIndex >= 0 ? tab?.resultTabs[resultTabIndex] : undefined;
    if (!tab || !resultTab || resultTab.running) {
      return;
    }

    updateTab(tabID, (current) => {
      const remainingResultTabs = current.resultTabs.filter((candidate) => candidate.id !== resultTabID);
      const previousResultTab = current.resultTabs[resultTabIndex - 1];
      return {
        ...current,
        resultTabs: remainingResultTabs,
        activeResultTabID: current.activeResultTabID === resultTabID
          ? previousResultTab?.id ?? ''
          : current.activeResultTabID,
      };
    });

    if (resultTab.job && terminalStatuses.has(resultTab.job.status)) {
      const profileID = resultTab.job.profileId || resultTab.profileID;
      if (profileID) {
        void DisposeJob(profileID, resultTab.job.jobId).catch((err) => {
          showErrorToast(`Could not release ${resultTab.title}: ${formatError(err)}`);
        });
      }
    }
  }

  function closeObjectTab(tabID: string, discardEdits = false) {
    const tab = objectTabsRef.current.find((candidate) => candidate.id === tabID);
    if (tab?.dataApplying) {
      return;
    }
    if (tab && hasEdits(tab.dataEdits) && !discardEdits) {
      const total = countEdits(tab.dataEdits!).total;
      setConfirmRequest({
        title: 'Discard unapplied changes?',
        message: `${tab.title} has ${total} unapplied ${total === 1 ? 'change' : 'changes'} to its data. Closing the tab throws ${total === 1 ? 'it' : 'them'} away.`,
        confirmLabel: 'Discard and close',
        danger: true,
        onConfirm: () => closeObjectTab(tabID, true),
      });
      return;
    }
    const remainingTabs = objectTabsRef.current.filter((candidate) => candidate.id !== tabID);
    setObjectTabs(remainingTabs);
    if (activeWorkspaceTabIDRef.current === tabID) {
      setActiveWorkspaceTabID(activeTabIDRef.current || remainingTabs[0]?.id || '');
    }
  }

  /** Opens the CSV import dialog for a table, once its columns are known. */
  async function openImportDialog(profileID: string, database: string, schema: string, table: string) {
    const profile = profiles.find((candidate) => candidate.id === profileID);
    if (!profile) {
      return;
    }
    try {
      const info = await GetTableInfo(profileID, database, schema, table);
      setImportTarget({
        profileID,
        profileName: profile.name || profile.id,
        prod: profileEnvironment(profile) === 'prod',
        database: database || profile.database,
        schema: schema || 'public',
        table,
        columns: info.columns ?? [],
      });
    } catch (err) {
      showErrorToast(`Couldn't read the table's columns: ${formatError(err)}`);
    }
  }

  /** After an import: say so, and reload the table's open Data view unless it has edits. */
  function handleImported(target: ImportTarget, rows: number) {
    setImportTarget(null);
    showToast(`Imported ${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'} into ${target.schema}.${target.table}.`, 'info');
    objectTabsRef.current
      .filter((tab) => tab.node.profileID === target.profileID && (tab.node.database || '') === target.database
        && (tab.node.schema || 'public') === target.schema && (tab.node.objectName ?? tab.node.label) === target.table
        && tab.data.schema && !hasEdits(tab.dataEdits))
      .forEach((tab) => void loadObjectData(tab));
  }

  /** Opens (or switches to) the connection's Activity tab. */
  function openActivityTab(profileID: string, database?: string) {
    const profile = profiles.find((candidate) => candidate.id === profileID);
    if (!profile) {
      return;
    }
    const id = `activity:${profileID}`;
    if (!activityTabsRef.current.some((tab) => tab.id === id)) {
      setActivityTabs((current) => [
        ...current,
        { id, profileID, database: database || profile.database, title: `Activity: ${profile.name || profile.id}` },
      ]);
    }
    setActiveWorkspaceTabID(id);
  }

  /** Opens a Schema diff tab, comparing from source (when given). */
  function openSchemaDiffTab(source?: SchemaDiffSide) {
    schemaDiffCounterRef.current += 1;
    const tab = newSchemaDiffTab(schemaDiffCounterRef.current, source ?? { profileID: '', database: '' }, { profileID: '', database: '' });
    setSchemaDiffTabs((current) => [...current, tab]);
    setActiveWorkspaceTabID(tab.id);
  }

  function updateSchemaDiffTab(tabID: string, change: Partial<SchemaDiffTab>) {
    setSchemaDiffTabs((current) => current.map((tab) => (tab.id === tabID ? { ...tab, ...change } : tab)));
  }

  function closeSchemaDiffTab(tabID: string) {
    const remaining = schemaDiffTabsRef.current.filter((candidate) => candidate.id !== tabID);
    setSchemaDiffTabs(remaining);
    if (activeWorkspaceTabIDRef.current === tabID) {
      setActiveWorkspaceTabID(activeTabIDRef.current || remaining[0]?.id || '');
    }
  }

  function closeActivityTab(tabID: string) {
    const remaining = activityTabsRef.current.filter((candidate) => candidate.id !== tabID);
    setActivityTabs(remaining);
    if (activeWorkspaceTabIDRef.current === tabID) {
      setActiveWorkspaceTabID(activeTabIDRef.current || remaining[0]?.id || '');
    }
  }

  /** The confirm dialog as a promise: true when confirmed. */
  function askConfirm(request: Omit<ConfirmRequest, 'onConfirm'>) {
    return new Promise<boolean>((resolve) => {
      confirmResolveRef.current = resolve;
      setConfirmRequest({ ...request, onConfirm: () => resolve(true) });
    });
  }

  async function handleToggleMaximize() {
    WindowToggleMaximise();
    window.setTimeout(() => {
      void WindowIsMaximised().then(setWindowMaximized).catch(() => undefined);
    }, 80);
  }

  function updateProfileField<K extends keyof ProfileFormState>(
    field: K,
    value: ProfileFormState[K],
  ) {
    setProfileForm((current) => ({ ...current, [field]: value }));
  }

  function openProfileDialog(form: ProfileFormState) {
    setProfileForm(form);
    setConnectionTest(null);
    setProfileFormError('');
    setShowProfileForm(true);
  }

  function handleAddConnection(folder = '') {
    openProfileDialog({ ...defaultProfileForm, folder });
  }

  function handleEditProfile(profile: domain.ConnProfile) {
    openProfileDialog(profileToForm(profile));
  }

  function closeProfileDialog() {
    setShowProfileForm(false);
    setConnectionTest(null);
    setProfileFormError('');
  }

  async function handleSaveProfile() {
    setSavingProfile(true);
    setProfileFormError('');

    try {
      const profile = buildProfile(profileForm);
      await SaveProfile(profile);
      await refreshProfiles(profile.id);
      closeProfileDialog();
      setProfileForm({ ...defaultProfileForm });
      showToast(`Saved "${profile.name}"`, 'info');
      // Settings may have changed: drop what was loaded with the old ones.
      resetExplorerNode(explorerNodeID('profile', profile.id));
      setServerInfoByProfileID((current) => {
        const next = { ...current };
        delete next[profile.id];
        return next;
      });
    } catch (err) {
      setProfileFormError(formatError(err));
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTestProfile() {
    setTestingProfile(true);
    setConnectionTest(null);
    setProfileFormError('');

    try {
      const profile = buildProfile(profileForm);
      const testResult = await TestConnectionProfile(profile);
      setConnectionTest({
        ok: testResult.ok,
        message: testResult.message || (testResult.ok ? 'Connection works' : 'Connection test failed'),
      });
    } catch (err) {
      setConnectionTest({ ok: false, message: formatError(err) });
    } finally {
      setTestingProfile(false);
    }
  }

  function handleDeleteProfile(profile: domain.ConnProfile) {
    const name = profile.name || profile.id;
    setConfirmRequest({
      title: `Delete "${name}"?`,
      message: 'The connection and its saved password are removed from this app. The database itself is not touched.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => void deleteProfile(profile),
    });
  }

  async function deleteProfile(profile: domain.ConnProfile) {
    setDeletingProfileID(profile.id);

    try {
      await DeleteProfile(profile.id);
      await refreshProfiles();
      setDatabaseOptionsByProfileID((current) => {
        const next = { ...current };
        delete next[profile.id];
        return next;
      });
      setObjectTabs((current) => current.filter((tab) => tab.node.profileID !== profile.id));
      setActivityTabs((current) => current.filter((tab) => tab.profileID !== profile.id));
      if (activeObjectTab?.node.profileID === profile.id || activeActivityTab?.profileID === profile.id) {
        setActiveWorkspaceTabID(activeTabID);
      }
      if (profileForm.id === profile.id) {
        closeProfileDialog();
        setProfileForm({ ...defaultProfileForm });
      }
      showToast(`Deleted "${profile.name || profile.id}"`, 'info');
    } catch (err) {
      showErrorToast(formatError(err));
    } finally {
      setDeletingProfileID('');
    }
  }

  async function handleMoveProfileToFolder(profileID: string, folder: string) {
    const profile = profiles.find((candidate) => candidate.id === profileID);
    const nextFolder = folder.trim();
    if (!profile || (profile.folder ?? '') === nextFolder) {
      return;
    }

    setGlobalError('');

    try {
      await SaveProfile(domain.ConnProfile.createFrom({
        ...profile,
        folder: nextFolder,
      }));
      await refreshProfiles(profileID);
      showToast(`Moved "${profile.name || profile.id}" to ${nextFolder}`, 'info');
    } catch (err) {
      showErrorToast(formatError(err));
    }
  }

  async function handleMoveProfileToRoot(profileID: string) {
    const profile = profiles.find((candidate) => candidate.id === profileID);
    if (!profile || !profile.folder) {
      return;
    }

    setGlobalError('');

    try {
      await SaveProfile(domain.ConnProfile.createFrom({
        ...profile,
        folder: '',
      }));
      await refreshProfiles(profileID);
      showToast(`Moved "${profile.name || profile.id}" out of ${profile.folder}`, 'info');
    } catch (err) {
      showErrorToast(formatError(err));
    }
  }

  /**
   * Runs the selection or the statement at the cursor (or, with wholeScript, the whole
   * script). With explain, that one statement is wrapped in EXPLAIN (FORMAT JSON), and
   * the result shows as a plan. 'analyze' executes the statement, so it is checked and
   * confirmed like any run of it.
   */
  // action: 'plan' and 'analyze' explain the statement; 'dry-run' shows what
  // the writes would do (rolled back), then runs them if the user says so.
  async function executeQuery(openInNewResultTab: boolean, wholeScript = false, action?: 'plan' | 'analyze' | 'dry-run', rerunSQL?: string) {
    const explain = action === 'plan' || action === 'analyze' ? action : undefined;
    const profile = selectedProfile;
    const tab = activeTab;
    const editorText = editorRef.current?.getModel()?.getValue() ?? tab?.sql ?? '';
    const target: SQLExecutionTarget = rerunSQL !== undefined
      ? { sql: rerunSQL, mode: splitSQLStatements(rerunSQL).length > 1 ? 'script' : 'statement', startOffset: 0, endOffset: rerunSQL.length }
      : wholeScript
        ? { sql: editorText.trim(), mode: 'script', startOffset: 0, endOffset: editorText.length }
        : getSQLExecutionTarget(editorRef.current, tab?.sql ?? '');

    if (!profile) {
      if (tab) {
        updateTab(tab.id, {
          activeResultTabID: '',
          error: 'Select a connection profile before running a query.',
        });
      }
      return;
    }

    if (!target.sql.trim()) {
      if (tab) {
        updateTab(tab.id, {
          activeResultTabID: '',
          error: 'Enter a SQL statement before running.',
        });
      }
      return;
    }

    if (!tab) {
      return;
    }

    const database = tab.database || profile.database;

    if (!database) {
      updateTab(tab.id, {
        activeResultTabID: '',
        error: 'Select a database before running a query.',
      });
      return;
    }

    if (checkingRunTabID === tab.id || paramsRequest) {
      return;
    }

    // :name and $1 placeholders: ask for their values and put them into the
    // SQL, so the safety check, history and the run all see what really runs.
    let sql = target.sql;
    const params = findSQLParams(sql);
    if (params.length > 0) {
      const scriptKey = tab.path || tab.id;
      const values = await askForParams({ sql, params, initialValues: readStoredQueryParams()[scriptKey] ?? {} });
      if (!values) {
        return;
      }
      saveQueryParams(scriptKey, values);
      sql = substituteSQLParams(sql, params, values);
    }

    if (explain) {
      const statements = splitSQLStatements(sql);
      if (statements.length !== 1) {
        updateTab(tab.id, {
          activeResultTabID: '',
          error: 'Explain works on one statement at a time. Put the cursor in it, or select just that statement.',
        });
        setResultsPaneOpen(true);
        return;
      }
      sql = explainSQL(statements[0].sql, explain);
    }

    const request = domain.RunQueryRequest.createFrom({
      profileId: profile.id,
      database,
      sql,
      statements: [
        {
          startOffset: target.startOffset,
          endOffset: target.endOffset,
          text: sql,
        },
      ],
      mode: target.mode,
      limit: RESULT_PREVIEW_ROW_LIMIT,
      readOnly: isReadOnlyRun(profileEnvironment(profile), tab.allowWrites),
      continueOnError,
      // Explain Analyze executes the statement: undo whatever it changed.
      rollBack: explain === 'analyze',
      // Manual commit: begin (or continue) the tab's transaction. Explain never begins one.
      manualCommit: Boolean(tab.manualCommit) && !explain,
      transactionSessionId: tab.transaction?.sessionID ?? '',
    });
    const inTransaction = request.manualCommit || Boolean(request.transactionSessionId);

    // Safety check before anything runs: blocked by a read-only tab, needs
    // confirmation (with dry-run results), or fine to run straight away.
    setCheckingRunTabID(tab.id);
    let check: domain.RunCheck;
    try {
      check = await (action === 'dry-run' ? DryRunQuery(request) : CheckRun(request));
    } catch (err) {
      updateTab(tab.id, {
        activeResultTabID: '',
        error: `Could not check the query before running it: ${formatError(err)}`,
      });
      setResultsPaneOpen(true);
      return;
    } finally {
      setCheckingRunTabID('');
    }

    if (check.blockedByReadOnly) {
      updateTab(tab.id, {
        activeResultTabID: '',
        error: `This query modifies data, and this Prod tab is read-only. Turn on "Allow writes" in the toolbar to ${action === 'dry-run' ? 'dry-run' : 'run'} it.`,
      });
      setResultsPaneOpen(true);
      return;
    }

    if (action === 'dry-run') {
      if (!check.statements.some((statement) => statement.write)) {
        updateTab(tab.id, {
          activeResultTabID: '',
          error: 'Nothing to dry-run: this query doesn\'t change any data. Run it as usual.',
        });
        setResultsPaneOpen(true);
        return;
      }
      // The dialog shows what the run would do, so it stands in for the confirmation.
      const confirmed = await confirmRun({
        check,
        profileName: profile.name || profile.id,
        database,
        dryRun: true,
        inTransaction: Boolean(tab.transaction),
      });
      if (!confirmed) {
        return;
      }
    } else if (check.requiresConfirmation) {
      const confirmed = await confirmRun({ check, profileName: profile.name || profile.id, database });
      if (!confirmed) {
        return;
      }
    }

    let resultTabID = '';
    if (openInNewResultTab) {
      resultTabCounterRef.current += 1;
      resultTabID = `query_result_${resultTabCounterRef.current}`;
      const previousResultNumber = resultTabNumberByEditorRef.current.get(tab.id)
        ?? tab.resultTabs.length + 1;
      const resultNumber = previousResultNumber + 1;
      resultTabNumberByEditorRef.current.set(tab.id, resultNumber);
      const nextResultTab: QueryResultTab = {
        id: resultTabID,
        title: `Result ${resultNumber}`,
        profileID: profile.id,
        database,
        sql,
        job: null,
        activeJobID: '',
        result: { schema: null, rows: null },
        running: true,
        error: '',
      };
      updateTab(tab.id, (current) => ({
        ...current,
        resultTabs: [...current.resultTabs, nextResultTab],
        activeResultTabID: resultTabID,
      }));
    } else {
      updateTab(tab.id, {
        activeResultTabID: '',
        error: '',
        result: { schema: null, rows: null },
        job: null,
        running: true,
      });
    }
    setResultsPaneOpen(true);

    try {
      const response = await RunQuery(request);
      jobOwnersRef.current.set(response.jobId, { tabID: tab.id, resultTabID: resultTabID ?? '' });
      if (inTransaction) {
        transactionJobsRef.current.set(response.jobId, tab.id);
      }
      lastRunJobsRef.current.set(response.jobId, { tabID: tab.id, sql, database });
      window.setTimeout(() => jobOwnersRef.current.delete(response.jobId), 10 * 60 * 1000);
      noteHistoryRun(response.jobId, {
        profileId: profile.id,
        profileName: profile.name || profile.id,
        environment: profileEnvironment(profile),
        database,
        sql,
      });

      const early = earlyCompletedJobsRef.current.get(response.jobId);
      if (early) {
        earlyCompletedJobsRef.current.delete(response.jobId);
        if (transactionJobsRef.current.delete(response.jobId)) {
          applyTransactionState(tab.id, early);
        }
        recordLastRun(early);
        if (resultTabID) {
          updateQueryResultTab(tab.id, resultTabID, { activeJobID: '', job: early, running: false });
          if (shouldLoadResults(early)) {
            void loadFirstResultTabPage(profile.id, early, tab.id, resultTabID);
          }
        } else {
          updateTab(tab.id, { activeJobID: '', job: early, running: false });
          if (shouldLoadResults(early)) {
            void loadFirstResultPage(profile.id, early, tab.id);
          }
        }
        return;
      }

      const queuedJob = domain.JobSummary.createFrom({
        jobId: response.jobId,
        profileId: profile.id,
        database,
        status: 'queued',
        startedAt: 0,
        endedAt: 0,
        resultSets: [],
      });
      if (resultTabID) {
        updateQueryResultTab(tab.id, resultTabID, {
          activeJobID: response.jobId,
          job: queuedJob,
        });
      } else {
        updateTab(tab.id, {
          activeJobID: response.jobId,
          job: queuedJob,
        });
      }
    } catch (err) {
      if (/no longer open/.test(formatError(err))) {
        updateTab(tab.id, { transaction: undefined });
      }
      if (resultTabID) {
        updateQueryResultTab(tab.id, resultTabID, {
          running: false,
          error: formatError(err),
        });
      } else {
        updateTab(tab.id, {
          running: false,
          error: formatError(err),
        });
      }
    }
  }

  function confirmRun(confirmation: RunConfirmationRequest): Promise<boolean> {
    return new Promise((resolve) => {
      runConfirmationResolveRef.current = resolve;
      setRunConfirmation(confirmation);
    });
  }

  function askForParams(request: ParamsRequest): Promise<Record<string, SQLParamValue> | null> {
    return new Promise((resolve) => {
      paramsResolveRef.current = resolve;
      setParamsRequest(request);
    });
  }

  function settleParams(values: Record<string, SQLParamValue> | null) {
    paramsResolveRef.current?.(values);
    paramsResolveRef.current = null;
    setParamsRequest(null);
    // Back to the editor, as after any run.
    window.setTimeout(() => editorRef.current?.focus(), 0);
  }

  function settleRunConfirmation(confirmed: boolean) {
    runConfirmationResolveRef.current?.(confirmed);
    runConfirmationResolveRef.current = null;
    setRunConfirmation(null);
  }

  async function handleRun() {
    await executeQuery(false);
  }

  async function handleRunInNewResultTab() {
    await executeQuery(true);
  }

  handleExplainRef.current = (kind) => {
    void executeQuery(false, false, kind);
  };

  openForeignKeyTargetLatestRef.current = openForeignKeyTarget;

  handleDryRunRef.current = () => {
    if (!activeTab?.running) {
      void executeQuery(false, false, 'dry-run');
    }
  };

  // "Select first 100 rows" opens a tab and runs it once the editor shows it.
  useEffect(() => {
    const pending = pendingRunTabIDRef.current;
    if (!pending || activeTab?.id !== pending || selectedProfile?.id !== activeTab.profileID) {
      return;
    }
    if (editorRef.current?.getValue() !== activeTab.sql) {
      return;
    }
    pendingRunTabIDRef.current = '';
    void executeQuery(false);
  });

  handleRunRef.current = () => {
    if (!activeTab?.running) {
      void handleRun();
    }
  };

  handleRunInNewResultTabRef.current = () => {
    void handleRunInNewResultTab();
  };

  handleRunScriptRef.current = () => {
    if (!activeTab?.running) {
      void executeQuery(false, true);
    }
  };

  async function handleCancel() {
    const tab = activeTab;
    const cancelProfileID = activeResultTab?.job?.profileId
      || activeResultTab?.profileID
      || tab?.job?.profileId
      || tab?.profileID
      || activeProfileID;
    if (!cancelProfileID || !tab || !visibleActiveJobID) {
      return;
    }

    try {
      await CancelJob(cancelProfileID, visibleActiveJobID);
    } catch (err) {
      if (activeResultTab) {
        updateQueryResultTab(tab.id, activeResultTab.id, { error: formatError(err) });
      } else {
        updateTab(tab.id, { error: formatError(err) });
      }
    }
  }

  async function handleExplorerNodeClick(node: ExplorerTreeNode) {
    setSelectedExplorerNodeID(node.id);

    if (isLeafPart(node)) {
      return; // Columns and keys only select; double-click or Enter inserts.
    }

    if (node.kind === 'connection') {
      updateActiveConnection(node.profileID);
    }

    if (isInspectableExplorerObject(node)) {
      setSelectedProfileID(node.profileID);
      openObjectInfoTab(node);
      return;
    }

    await toggleExplorerNode(node);
  }

  function openObjectInfoTab(node: ExplorerTreeNode) {
    const tabID = objectInfoTabID(node);
    const existing = objectTabsRef.current.find((tab) => tab.id === tabID);

    if (!existing) {
      const tab: ObjectInfoTab = {
        id: tabID,
        title: node.objectName ?? node.label,
        node,
        section: 'overview',
        state: { loading: true, error: '', info: null },
        data: { schema: null, rows: null },
        dataFilter: '',
        dataJob: null,
        dataActiveJobID: '',
        dataRunning: false,
        dataError: '',
      };
      setObjectTabs((current) => [...current, tab]);
    } else {
      updateObjectTab(tabID, { node });
    }

    setActiveWorkspaceTabID(tabID);
    void loadObjectInfo(tabID, node);
  }

  function openQuickOpenObject(item: ObjectQuickOpenItem) {
    const node: ExplorerTreeNode = {
      id: explorerNodeID(
        'object',
        item.profileID,
        item.database,
        item.schema,
        item.kind,
        item.name,
      ),
      label: item.name,
      kind: item.kind,
      profileID: item.profileID,
      database: item.database,
      schema: item.schema,
      objectName: item.name,
      expanded: false,
      loaded: true,
      loading: false,
      children: [],
    };

    setObjectQuickOpenOpen(false);
    setSelectedProfileID(item.profileID);
    setSelectedExplorerNodeID(node.id);
    openObjectInfoTab(node);
  }

  /**
   * Follows a foreign-key link from a result cell: the referenced table's tab,
   * on its Data section, filtered to the row.
   */
  function openForeignKeyTarget(target: LinkTarget) {
    const node: ExplorerTreeNode = {
      id: explorerNodeID('object', target.profileID, target.database, target.schema, 'table', target.table),
      label: target.table,
      kind: 'table',
      profileID: target.profileID,
      database: target.database,
      schema: target.schema,
      objectName: target.table,
      expanded: false,
      loaded: true,
      loading: false,
      children: [],
    };
    const tabID = objectInfoTabID(node);
    const existing = objectTabsRef.current.find((tab) => tab.id === tabID);
    if (existing && hasEdits(existing.dataEdits)) {
      setActiveWorkspaceTabID(tabID);
      showToast(`${target.schema}.${target.table} has changes not applied yet: apply or discard them, then follow the link again.`, 'info');
      return;
    }
    // The tab loads the filtered rows once it shows (and has its info).
    const data: Partial<ObjectInfoTab> = {
      section: 'data',
      dataFilter: target.filter,
      data: { schema: null, rows: null },
      dataJob: null,
      dataActiveJobID: '',
      dataRunning: false,
      dataError: '',
      dataEdits: emptyEdits(),
      dataEditError: '',
    };
    if (existing) {
      updateObjectTab(tabID, data);
    } else {
      setObjectTabs((current) => [...current, {
        id: tabID,
        title: target.table,
        node,
        section: 'data',
        state: { loading: true, error: '', info: null },
        data: { schema: null, rows: null },
        dataFilter: target.filter,
        dataJob: null,
        dataActiveJobID: '',
        dataRunning: false,
        dataError: '',
      }]);
      void loadObjectInfo(tabID, node);
    }
    setActiveWorkspaceTabID(tabID);
  }

  function openLinkedObjectInfo(tab: ObjectInfoTab, target: ObjectLinkTarget) {
    const node: ExplorerTreeNode = {
      id: explorerNodeID(
        'object',
        tab.node.profileID,
        tab.node.database ?? '',
        target.schema,
        target.kind,
        target.name,
      ),
      label: target.name,
      kind: target.kind,
      profileID: tab.node.profileID,
      database: tab.node.database,
      schema: target.schema,
      objectName: target.name,
      expanded: false,
      loaded: true,
      loading: false,
      children: [],
    };
    setSelectedProfileID(tab.node.profileID);
    setSelectedExplorerNodeID(node.id);
    openObjectInfoTab(node);
  }

  // A restored object tab loads its info, and its data if that section was open,
  // only once it is shown.
  useEffect(() => {
    const tab = activeObjectTab;
    if (!tab) {
      return;
    }
    if (!tab.state.info && !tab.state.loading && !tab.state.error) {
      void loadObjectInfo(tab.id, tab.node);
      return;
    }
    if (tab.section === 'data' && tab.state.info && !tab.data.schema && !tab.dataRunning && !tab.dataError && !tab.dataJob) {
      void loadObjectData(tab);
    }
  }, [activeObjectTab]);

  async function loadObjectInfo(tabID: string, node: ExplorerTreeNode) {
    updateObjectTab(tabID, { state: { loading: true, error: '', info: null } });

    try {
      const info = await GetObjectInfo(
        node.profileID,
        node.database ?? '',
        node.schema ?? '',
        node.objectName ?? node.label,
        node.kind as never,
      );
      updateObjectTab(tabID, {
        state: { loading: false, error: '', info: domain.ObjectInfo.createFrom(info) },
      });
    } catch (err) {
      updateObjectTab(tabID, { state: { loading: false, error: formatError(err), info: null } });
    }
  }

  async function loadObjectData(tab: ObjectInfoTab) {
    if (!isDataExplorerObject(tab.node) || tab.dataRunning) {
      return;
    }

    updateObjectTab(tab.id, {
      section: 'data',
      data: { schema: null, rows: null },
      dataJob: null,
      dataActiveJobID: '',
      dataRunning: true,
      dataError: '',
      dataEdits: emptyEdits(),
      dataEditError: '',
    });

    try {
      const filter = tab.dataFilter.trim();
      // An editable table also loads its row key as text, to name rows exactly in edits.
      const info = tab.state.info;
      const keyColumns = info?.kind === 'table' && info.editability?.editable ? info.editability.keyColumns ?? [] : [];
      const sql = [
        `select ${['*', ...keyTextSelectList(keyColumns)].join(', ')}`,
        `from ${quoteIdentifier(tab.node.schema ?? 'public')}.${quoteIdentifier(tab.node.objectName ?? tab.node.label)}`,
        ...(filter ? [`where ${filter}`] : []),
        `limit 100;`,
      ].join('\n');
      const response = await RunQuery(domain.RunQueryRequest.createFrom({
        profileId: tab.node.profileID,
        database: tab.node.database ?? '',
        sql,
        statements: [{ startOffset: 0, endOffset: sql.length, text: sql }],
        mode: 'statement',
        limit: RESULT_PREVIEW_ROW_LIMIT,
        readOnly: true,
      }));

      updateObjectTab(tab.id, {
        dataActiveJobID: response.jobId,
        dataJob: domain.JobSummary.createFrom({
          jobId: response.jobId,
          profileId: tab.node.profileID,
          database: tab.node.database,
          status: 'queued',
          startedAt: 0,
          endedAt: 0,
          resultSets: [],
        }),
      });
      void syncObjectDataJob(tab.id, tab.node.profileID, response.jobId);
    } catch (err) {
      updateObjectTab(tab.id, {
        dataRunning: false,
        dataError: formatError(err),
      });
    }
  }

  function updateDataEdits(tabID: string, change: (edits: TableEdits) => TableEdits) {
    updateObjectTab(tabID, (current) => ({
      ...current,
      dataEdits: change(current.dataEdits ?? emptyEdits()),
      dataEditError: '',
    }));
  }

  /** The pending edits of a table's Data grid as statements, or null when there are none. */
  function dataEditStatements(tab: ObjectInfoTab) {
    const target = editTableFor(tab.state.info, tab.data.schema);
    const rows = tab.data.rows;
    if (!target || !rows || !hasEdits(tab.dataEdits)) {
      return null;
    }
    const rowsByID = new Map(rows.rows.map((row, index) => [resultRowID(rows, index), row] as const));
    return editStatements(target.table, tab.dataEdits!, rowsByID);
  }

  function reviewDataEdits(tab: ObjectInfoTab) {
    const statements = dataEditStatements(tab);
    if (statements) {
      openQueryTab(tab.node.profileID, tab.node.database ?? '', ['BEGIN;', ...statements.map((statement) => statement.sql), 'COMMIT;'].join('\n'));
    }
  }

  /**
   * Applies a table's pending edits in one transaction: checked and confirmed like
   * any write, run with the transaction held open, and committed only when every
   * UPDATE and DELETE found its row. Otherwise everything is rolled back.
   */
  async function applyDataEdits(tab: ObjectInfoTab) {
    const statements = dataEditStatements(tab);
    const profile = profiles.find((candidate) => candidate.id === tab.node.profileID);
    if (!statements || !profile || tab.dataApplying) {
      return;
    }
    const database = tab.node.database || profile.database;
    const sql = statements.map((statement) => statement.sql).join('\n');
    const request = domain.RunQueryRequest.createFrom({
      profileId: profile.id,
      database,
      sql,
      statements: [{ startOffset: 0, endOffset: sql.length, text: sql }],
      mode: 'script',
      limit: 1,
      readOnly: false,
      manualCommit: true,
    });
    const fail = (message: string) => updateObjectTab(tab.id, { dataApplying: false, dataEditError: message });

    updateObjectTab(tab.id, { dataApplying: true, dataEditError: '' });
    try {
      const check = await CheckRun(request);
      if (check.requiresConfirmation) {
        const confirmed = await confirmRun({ check, profileName: profile.name || profile.id, database });
        if (!confirmed) {
          updateObjectTab(tab.id, { dataApplying: false });
          return;
        }
      }
      const response = await RunQuery(request);
      const job = await waitForJob(profile.id, response.jobId);
      const session = job.transactionSessionId;
      const missing = statements.findIndex((statement, index) => (
        job.resultSets[index] && job.resultSets[index].rowsAffected !== statement.expectRows
      ));
      if (job.status !== 'succeeded' || missing >= 0) {
        if (session) {
          await RollbackTransaction(profile.id, session).catch(() => undefined);
        }
        fail(job.status !== 'succeeded'
          ? `Nothing was saved: ${jobStatusError(job)}`
          : `Nothing was saved: the ${statements[missing].label} found no row. It changed or was deleted since the data was loaded; refresh and try again.`);
        return;
      }
      if (session) {
        await CommitTransaction(profile.id, session);
      }
      void DisposeJob(profile.id, job.jobId).catch(() => undefined);
      const counts = statements.length;
      showToast(`Saved ${counts} ${counts === 1 ? 'change' : 'changes'} to ${tab.node.objectName ?? tab.node.label}.`, 'info');
      updateObjectTab(tab.id, { dataApplying: false, dataEdits: emptyEdits() });
      const latest = objectTabsRef.current.find((candidate) => candidate.id === tab.id);
      if (latest) {
        void loadObjectData({ ...latest, dataApplying: false, dataRunning: false });
      }
    } catch (err) {
      fail(`Nothing was saved: ${formatError(err)}`);
    }
  }

  /** Polls a job until it ends; for runs no tab shows. */
  async function waitForJob(profileID: string, jobID: string) {
    for (;;) {
      const job = await GetJob(profileID, jobID);
      if (terminalStatuses.has(job.status)) {
        return job;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
  }

  async function syncObjectDataJob(tabID: string, profileID: string, jobID: string) {
    try {
      const nextJob = await GetJob(profileID, jobID);

      if (terminalStatuses.has(nextJob.status)) {
        updateObjectTab(tabID, {
          dataJob: nextJob,
          dataRunning: false,
          dataActiveJobID: '',
          dataError: nextJob.status === 'succeeded' ? '' : jobStatusError(nextJob),
        });

        if (nextJob.status === 'succeeded') {
          await loadFirstObjectDataPage(nextJob.profileId || profileID, nextJob, tabID);
        }
        return;
      }

      updateObjectTab(tabID, {
        dataJob: nextJob,
        dataRunning: true,
        dataActiveJobID: jobID,
      });
    } catch (err) {
      updateObjectTab(tabID, {
        dataRunning: false,
        dataActiveJobID: '',
        dataError: formatError(err),
      });
    }
  }

  async function toggleExplorerNode(node: ExplorerTreeNode) {
    if (node.kind === 'folder' || node.kind === 'group' || node.loaded) {
      updateExplorerNode(node.id, (current) => ({ ...current, expanded: !current.expanded }));
      return;
    }
    await loadExplorerNode(node);
  }

  /** Loads (or reloads) a node's children and expands it. */
  async function loadExplorerNode(node: ExplorerTreeNode) {
    updateExplorerNode(node.id, (current) => ({
      ...current,
      expanded: true,
      loading: true,
      error: '',
    }));

    try {
      const children = await loadExplorerChildren(node);
      updateExplorerNode(node.id, (current) => ({
        ...current,
        children,
        loaded: true,
        loading: false,
        error: '',
      }));
    } catch (err) {
      updateExplorerNode(node.id, (current) => ({
        ...current,
        children: [],
        expanded: false,
        loaded: false,
        loading: false,
        error: formatError(err),
      }));
    }
  }

  function refreshExplorerNode(node: ExplorerTreeNode) {
    if (node.kind === 'group' && node.parentID) {
      const tableNode = findExplorerNode(explorerNodes, node.parentID);
      if (tableNode) {
        void loadExplorerNode(tableNode);
      }
      return;
    }
    if (node.kind === 'group') {
      const schemaNode = findExplorerNode(
        explorerNodes,
        explorerNodeID('schema', node.profileID, node.database ?? '', node.schema ?? ''),
      );
      if (schemaNode) {
        void loadExplorerNode(schemaNode);
      }
      return;
    }
    if (node.kind !== 'folder') {
      void loadExplorerNode(node);
    }
    if (node.kind === 'connection' && node.profileID === activeProfileID) {
      setConnectionRetryCount((count) => count + 1);
    }
  }

  /** Forgets what the tree loaded under a node, e.g. after its connection settings changed. */
  function resetExplorerNode(nodeID: string) {
    updateExplorerNode(nodeID, (current) => ({
      ...current,
      children: [],
      expanded: false,
      loaded: false,
      loading: false,
      error: '',
    }));
  }

  function openQueryTab(profileID: string, database: string, sql?: string, run = false) {
    const nextIndex = tabCounterRef.current + 1;
    tabCounterRef.current = nextIndex;
    const nextTab = createEditorTab(nextIndex, profileID, database);
    if (sql !== undefined) {
      nextTab.sql = sql;
      nextTab.savedSQL = sql;
    }
    setTabs((current) => [...current, nextTab]);
    setActiveTabID(nextTab.id);
    setActiveWorkspaceTabID(nextTab.id);
    setSelectedProfileID(profileID);
    pendingRunTabIDRef.current = run ? nextTab.id : '';
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${text.length > 60 ? `${text.slice(0, 57)}…` : text}`, 'info');
    } catch (err) {
      showErrorToast(`Could not copy: ${formatError(err)}`);
    }
  }

  function selectVisibleStatement(index: number) {
    if (!activeTab) {
      return;
    }
    if (activeResultTab) {
      updateQueryResultTab(activeTab.id, activeResultTab.id, (current) => ({ ...current, result: { ...current.result, activeStatement: index } }));
    } else {
      updateTab(activeTab.id, (current) => ({ ...current, result: { ...current.result, activeStatement: index } }));
    }
  }

  async function copyResultText(text: string, summary: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${summary}`, 'info');
    } catch (err) {
      showErrorToast(`Could not copy: ${formatError(err)}`);
    }
  }

  /** Opens a new, unrun query tab holding SQL generated from the table's columns and keys. */
  async function openSQLTemplate(node: ExplorerTreeNode, database: string, kind: SQLTemplateKind) {
    try {
      const info = await GetTableInfo(node.profileID, database, node.schema ?? '', node.objectName ?? node.label);
      openQueryTab(node.profileID, database, sqlTemplate(kind, info));
    } catch (err) {
      showErrorToast(`Couldn't generate SQL: ${formatError(err)}`);
    }
  }

  function explorerNodeMenuItems(node: ExplorerTreeNode): ContextMenuItem[] {
    const database = node.database ?? profiles.find((profile) => profile.id === node.profileID)?.database ?? '';
    const refresh: ContextMenuItem = { label: 'Refresh', icon: RefreshCw, onSelect: () => refreshExplorerNode(node) };

    switch (node.kind) {
      case 'folder':
        return [{ label: 'New connection in this folder', icon: Plus, onSelect: () => handleAddConnection(node.label) }];
      case 'connection': {
        const profile = profiles.find((candidate) => candidate.id === node.profileID);
        const busy = savingProfile || testingProfile || deletingProfileID === node.profileID;
        return [
          { label: 'New query', icon: SquarePen, onSelect: () => openQueryTab(node.profileID, profile?.database ?? '') },
          { label: 'Show activity', icon: Activity, onSelect: () => openActivityTab(node.profileID) },
          { label: 'Compare schema with…', icon: GitCompareArrows, onSelect: () => openSchemaDiffTab({ profileID: node.profileID, database: profile?.database ?? '' }) },
          refresh,
          { kind: 'separator' },
          { label: 'Edit connection…', icon: Pencil, disabled: !profile || busy, onSelect: () => profile && handleEditProfile(profile) },
          { label: 'Delete connection…', icon: Trash2, danger: true, disabled: !profile || busy, onSelect: () => profile && handleDeleteProfile(profile) },
        ];
      }
      case 'database':
      case 'schema':
        return [
          { label: 'New query', icon: SquarePen, onSelect: () => openQueryTab(node.profileID, database) },
          ...(node.kind === 'database'
            ? [
              { label: 'Show activity', icon: Activity, onSelect: () => openActivityTab(node.profileID, database) },
              { label: 'Compare schema with…', icon: GitCompareArrows, onSelect: () => openSchemaDiffTab({ profileID: node.profileID, database }) },
            ]
            : []),
          refresh,
        ];
      case 'group':
        return [refresh];
      case 'column': {
        const name = node.objectName ?? node.label;
        const table = node.id.split(':').map(decodeURIComponent)[5] ?? '';
        return [
          { label: 'Insert into editor', icon: SquarePen, hint: 'Double-click', onSelect: () => insertIntoEditor(sqlName(name)) },
          { label: 'Copy name', icon: Copy, onSelect: () => void copyToClipboard(name) },
          { kind: 'separator' },
          { label: 'Open table', icon: PanelTop, disabled: !table, onSelect: () => openTableByName(node, node.schema ?? '', table) },
        ];
      }
      case 'index':
      case 'foreign_key':
      case 'reference': {
        const items: ContextMenuItem[] = [];
        if (node.target) {
          items.push({
            label: node.kind === 'foreign_key' ? 'Open referenced table' : 'Open referencing table',
            icon: PanelTop,
            hint: 'Double-click',
            onSelect: () => openTableByName(node, node.target!.schema, node.target!.name),
          });
        }
        items.push({
          label: 'Copy definition',
          icon: Copy,
          disabled: !node.definition,
          onSelect: () => void copyToClipboard(node.definition ?? ''),
        });
        return items;
      }
      default: {
        const name = node.objectName ?? node.label;
        const qualified = `${sqlName(node.schema ?? 'public')}.${sqlName(name)}`;
        const items: ContextMenuItem[] = [
          { label: 'Open', icon: PanelTop, onSelect: () => void handleExplorerNodeClick(node) },
        ];
        if (['table', 'view', 'materialized_view'].includes(node.kind)) {
          items.push({
            label: 'Select first 100 rows',
            icon: Play,
            onSelect: () => openQueryTab(node.profileID, database, `SELECT *\nFROM ${qualified}\nLIMIT 100;`, true),
          });
          const template = (label: string, kind: SQLTemplateKind): ContextMenuItem => ({
            label,
            onSelect: () => void openSQLTemplate(node, database, kind),
          });
          if (node.kind === 'table') {
            items.push({
              label: 'Import CSV…',
              icon: FileUp,
              onSelect: () => void openImportDialog(node.profileID, database, node.schema ?? 'public', name),
            });
          }
          items.push({
            kind: 'submenu',
            label: 'Generate SQL',
            icon: FileCode2,
            items: node.kind === 'table'
              ? [
                  template('SELECT', 'select'),
                  template('INSERT', 'insert'),
                  template('UPDATE', 'update'),
                  template('DELETE', 'delete'),
                  { kind: 'separator' },
                  template('CREATE TABLE', 'create'),
                ]
              : [
                  template('SELECT', 'select'),
                  { kind: 'separator' },
                  template(node.kind === 'view' ? 'CREATE VIEW' : 'CREATE MATERIALIZED VIEW', 'create'),
                ],
          });
        }
        items.push(
          { kind: 'separator' },
          { label: 'Copy name', icon: Copy, onSelect: () => void copyToClipboard(name) },
          { label: 'Copy qualified name', icon: Copy, onSelect: () => void copyToClipboard(qualified) },
        );
        return items;
      }
    }
  }

  function noteHistoryRun(jobID: string, run: NonNullable<ReturnType<typeof pendingHistoryRef.current.get>>['run']) {
    const pending = pendingHistoryRef.current.get(jobID) ?? {};
    pendingHistoryRef.current.set(jobID, { ...pending, run });
    recordHistoryIfReady(jobID);
  }

  /** Called for every finished job; only query-tab runs (noted by noteHistoryRun) are recorded. */
  function noteHistoryJobEnded(summary: domain.JobSummary) {
    if (!terminalStatuses.has(summary.status)) {
      return;
    }
    const pending = pendingHistoryRef.current.get(summary.jobId) ?? {};
    pendingHistoryRef.current.set(summary.jobId, { ...pending, summary });
    recordHistoryIfReady(summary.jobId);
    // A job that isn't a query-tab run (e.g. a table's data) is never claimed: forget it.
    window.setTimeout(() => {
      const left = pendingHistoryRef.current.get(summary.jobId);
      if (left && !left.run) {
        pendingHistoryRef.current.delete(summary.jobId);
      }
    }, 30000);
  }

  function recordHistoryIfReady(jobID: string) {
    const pending = pendingHistoryRef.current.get(jobID);
    if (!pending?.run || !pending.summary) {
      return;
    }
    pendingHistoryRef.current.delete(jobID);
    const { run, summary } = pending;
    const last = summary.resultSets?.[summary.resultSets.length - 1];
    // Writes report rows affected; reads report rows returned.
    const isWrite = /^(INSERT|UPDATE|DELETE|MERGE|COPY)\b/i.test(last?.commandTag ?? '');
    const rowCount = !last ? -1 : isWrite ? last.rowsAffected : last.rowCountKnown ? last.rowCount : -1;
    const startedAt = summary.startedAt || Date.now();
    AddHistory(domain.HistoryEntry.createFrom({
      ...run,
      id: '',
      startedAt,
      durationMs: summary.endedAt && summary.startedAt ? Math.max(0, summary.endedAt - summary.startedAt) : 0,
      status: summary.status,
      rowCount,
      error: summary.error?.message ?? '',
    }))
      .then(() => setHistoryVersion((version) => version + 1))
      .catch((err) => console.warn('could not record query history', err));
  }

  function openHistoryEntry(entry: domain.HistoryEntry) {
    const profileExists = profiles.some((profile) => profile.id === entry.profileId);
    openQueryTab(profileExists ? entry.profileId : activeProfileID, profileExists ? entry.database : selectedDatabase, entry.sql);
  }

  /** Reruns a history entry in a new tab, on the connection picked from a menu. */
  function openRunOnMenu(entry: domain.HistoryEntry, anchor: HTMLElement) {
    const box = anchor.getBoundingClientRect();
    const items: ContextMenuItem[] = [...profiles]
      .sort((left, right) => (left.name || left.id).localeCompare(right.name || right.id, undefined, { sensitivity: 'base' }))
      .map((profile) => {
        const original = profile.id === entry.profileId;
        const environment = profileEnvironment(profile);
        return {
          label: profile.name || profile.id,
          icon: Plug,
          hint: [original ? 'original' : '', environment === 'dev' ? '' : environmentLabel(environment)].filter(Boolean).join(' · '),
          danger: environment === 'prod',
          // The same database on the original connection; elsewhere that
          // connection's own default, as the other server may not have it.
          onSelect: () => openQueryTab(profile.id, original ? entry.database : profile.database || entry.database, entry.sql, true),
        };
      });
    setContextMenu({
      x: box.right,
      y: box.bottom + 2,
      items: items.length > 0 ? items : [{ label: 'No connections', disabled: true, onSelect: () => {} }],
      returnFocus: anchor,
    });
  }

  function deleteHistoryEntry(entry: domain.HistoryEntry) {
    setHistoryEntries((current) => current.filter((candidate) => candidate.id !== entry.id));
    DeleteHistory(entry.id)
      .catch((err) => showErrorToast(`Could not delete the history entry: ${formatError(err)}`))
      .finally(() => setHistoryVersion((version) => version + 1));
  }

  function clearHistory() {
    const onlyConnection = historyScope === 'connection' && selectedProfile;
    setConfirmRequest({
      title: onlyConnection ? `Clear the history of "${selectedProfile.name || selectedProfile.id}"?` : 'Clear all query history?',
      message: 'The recorded queries are deleted from this computer. This cannot be undone.',
      confirmLabel: 'Clear history',
      danger: true,
      onConfirm: () => {
        ClearHistory(onlyConnection ? selectedProfile.id : '')
          .catch((err) => showErrorToast(`Could not clear the history: ${formatError(err)}`))
          .finally(() => setHistoryVersion((version) => version + 1));
      },
    });
  }

  function openObjectQuickOpen() {
    setObjectQuickOpenOpen(true);
    setObjectQuickOpenQuery('');
    setObjectQuickOpenActiveIndex(0);
    setObjectQuickOpenInteractionMode('keyboard');
  }

  /** Everything the command palette offers, with why a command can't run right now. */
  function buildCommands(): Command[] {
    const noQueryTab = activeWorkspaceIsQuery && activeTab ? undefined : 'Open a query tab first.';
    const running = activeWorkspaceIsQuery && visibleRunning && visibleActiveJobID;
    const profileName = selectedProfile ? selectedProfile.name || selectedProfile.id : '';
    const commands: Command[] = [
      { id: 'run', group: 'Query', label: 'Run query', shortcut: 'Ctrl+Enter', icon: Play, disabledReason: runDisabledReason || undefined, run: () => void handleRun() },
      { id: 'run-script', group: 'Query', label: 'Run the whole script', shortcut: 'Ctrl+Shift+Enter', icon: Play, disabledReason: runDisabledReason || undefined, run: () => handleRunScriptRef.current() },
      {
        id: 'continue-on-error', group: 'Query',
        label: continueOnError ? 'Stop scripts at the first failed statement' : 'Continue scripts after a failed statement',
        icon: Play,
        run: () => setContinueOnError((current) => !current),
      },
      { id: 'explain', group: 'Query', label: 'Explain the statement', shortcut: 'Ctrl+E', icon: ListTree, disabledReason: runDisabledReason || undefined, run: () => handleExplainRef.current('plan') },
      { id: 'explain-analyze', group: 'Query', label: 'Explain Analyze the statement (runs it)', shortcut: 'Ctrl+Shift+E', icon: ListTree, disabledReason: runDisabledReason || undefined, run: () => handleExplainRef.current('analyze') },
      { id: 'dry-run', group: 'Query', label: 'Dry run: show what the statement would change, then roll back', shortcut: 'Ctrl+Shift+D', icon: FlaskConical, disabledReason: runDisabledReason || undefined, run: () => handleDryRunRef.current() },
      {
        id: 'manual-commit', group: 'Query',
        label: activeTab?.manualCommit ? 'Switch to auto-commit' : 'Switch to manual commit',
        icon: GitCommitHorizontal,
        disabledReason: noQueryTab || (activeTab?.transaction ? 'Commit or roll back the open transaction first.' : undefined),
        run: () => activeTab && updateTab(activeTab.id, { manualCommit: !activeTab.manualCommit }),
      },
      {
        id: 'commit', group: 'Query', label: 'Commit the transaction', icon: Check,
        disabledReason: !activeTab?.transaction ? 'No transaction is open in this tab.'
          : activeTab.transaction.state === 'failed' ? 'The transaction failed: it can only be rolled back.' : undefined,
        run: () => activeTab && void endTransaction(activeTab.id, true),
      },
      {
        id: 'rollback', group: 'Query', label: 'Roll back the transaction', icon: Undo2,
        disabledReason: activeTab?.transaction ? undefined : 'No transaction is open in this tab.',
        run: () => activeTab && void endTransaction(activeTab.id, false),
      },
      { id: 'run-new-tab', group: 'Query', label: 'Run in a new result tab', shortcut: 'Ctrl+\\', icon: Play, disabledReason: runDisabledReason || undefined, run: () => void handleRunInNewResultTab() },
      { id: 'cancel', group: 'Query', label: 'Cancel the running query', icon: Square, disabledReason: running ? undefined : 'No query is running in this tab.', run: () => void handleCancel() },
      { id: 'new-tab', group: 'Tabs', label: 'New query tab', shortcut: 'Ctrl+T', icon: SquarePen, run: addEditorTab },
      {
        id: 'close-tab', group: 'Tabs', label: 'Close tab', shortcut: 'Ctrl+W', icon: X,
        disabledReason: tabs.length <= 1 && activeWorkspaceIsQuery ? 'The last query tab stays open.' : undefined,
        run: () => (activeObjectTab
          ? closeObjectTab(activeObjectTab.id)
          : activeActivityTab
            ? closeActivityTab(activeActivityTab.id)
            : activeSchemaDiffTab
              ? closeSchemaDiffTab(activeSchemaDiffTab.id)
              : closeEditorTab(activeTabID)),
      },
      { id: 'next-tab', group: 'Tabs', label: 'Next tab', shortcut: 'Ctrl+Tab', icon: ChevronsRight, run: () => cycleWorkspaceTab(1) },
      { id: 'previous-tab', group: 'Tabs', label: 'Previous tab', shortcut: 'Ctrl+Shift+Tab', icon: ChevronsLeft, run: () => cycleWorkspaceTab(-1) },
      { id: 'save-as', group: 'Tabs', label: 'Save script as…', icon: Save, disabledReason: noQueryTab, run: handleSaveActiveScriptAs },
      { id: 'open-object', group: 'Go to', label: 'Open object…', shortcut: 'Ctrl+P', icon: Search, run: openObjectQuickOpen },
      {
        id: 'filter-tree', group: 'Go to', label: 'Filter the connection tree', icon: Search,
        run: () => {
          setExplorerPaneOpen(true);
          window.setTimeout(() => document.querySelector<HTMLInputElement>('.explorer-filter input')?.focus(), 0);
        },
      },
      { id: 'toggle-explorer', group: 'View', label: explorerPaneOpen ? 'Hide the connection tree' : 'Show the connection tree', icon: PanelLeft, run: () => setExplorerPaneOpen((open) => !open) },
      {
        id: 'toggle-results', group: 'View', label: resultsPaneOpen ? 'Hide the results pane' : 'Show the results pane', icon: PanelBottom,
        disabledReason: activeWorkspaceIsQuery ? undefined : 'The results pane is only in query tabs.',
        run: () => setResultsPaneOpen((open) => !open),
      },
      {
        id: 'toggle-history', group: 'View',
        label: historyOpen && sidePaneView === 'history' ? 'Hide query history' : 'Show query history',
        icon: HistoryIcon,
        run: () => (historyOpen && sidePaneView === 'history' ? setHistoryOpen(false) : showSidePane('history')),
      },
      {
        id: 'toggle-snippets', group: 'View',
        label: historyOpen && sidePaneView === 'snippets' ? 'Hide snippets' : 'Show snippets',
        icon: BookMarked,
        run: () => (historyOpen && sidePaneView === 'snippets' ? setHistoryOpen(false) : showSidePane('snippets')),
      },
      {
        id: 'save-snippet', group: 'Query', label: 'Save as snippet…', icon: BookmarkPlus,
        disabledReason: noQueryTab,
        run: () => {
          const codeEditor = editorRef.current;
          openSnippetDialog(snippetDraft({ sql: codeEditor ? getSQLExecutionTarget(codeEditor, codeEditor.getValue()).sql : '' }));
        },
      },
      ...snippets.map((snippet) => ({
        id: `insert-snippet:${snippet.id}`, group: 'Snippets', label: `Insert snippet: ${snippet.name}`, icon: BookMarked,
        disabledReason: noQueryTab,
        run: () => insertStatementIntoEditor(snippet.sql),
      })),
      { id: 'collapse-tree', group: 'View', label: 'Collapse the connection tree', icon: ChevronsDownUp, run: () => setExplorerNodes((current) => collapseExplorerNodes(current)) },
      {
        id: 'activity', group: 'Connection', label: profileName ? `Show activity on "${profileName}"` : 'Show server activity', icon: Activity,
        disabledReason: selectedProfile ? undefined : 'Pick a connection first.',
        run: () => selectedProfile && openActivityTab(selectedProfile.id, selectedDatabase),
      },
      {
        id: 'schema-diff', group: 'Connection', label: 'Compare schemas (schema diff)', icon: GitCompareArrows,
        run: () => openSchemaDiffTab(selectedProfile ? { profileID: selectedProfile.id, database: selectedDatabase } : undefined),
      },
      { id: 'add-connection', group: 'Connection', label: 'Add connection…', icon: Plus, run: () => handleAddConnection() },
      {
        id: 'edit-connection', group: 'Connection', label: profileName ? `Edit connection "${profileName}"…` : 'Edit connection…', icon: Pencil,
        disabledReason: selectedProfile ? undefined : 'Select a connection first.',
        run: () => selectedProfile && handleEditProfile(selectedProfile),
      },
      {
        id: 'reconnect', group: 'Connection', label: 'Reconnect', icon: RefreshCw,
        disabledReason: selectedProfile ? undefined : 'Select a connection first.',
        run: () => setConnectionRetryCount((count) => count + 1),
      },
    ];
    if (activeWorkspaceIsQuery && activeTab && activeEnvironment === 'prod') {
      commands.push({
        id: 'allow-writes', group: 'Query', label: activeTab.allowWrites ? 'Make this Prod tab read-only' : 'Allow writes in this Prod tab', icon: activeTab.allowWrites ? Lock : LockOpen,
        run: () => updateTab(activeTab.id, { allowWrites: !activeTab.allowWrites }),
      });
    }
    for (const profile of profiles) {
      if (profile.id === activeProfileID) continue;
      commands.push({
        id: `connection-${profile.id}`, group: 'Switch connection', label: profile.name || profile.id, icon: Plug,
        disabledReason: activeWorkspaceIsQuery ? undefined : 'Open a query tab first.',
        run: () => updateActiveConnection(profile.id),
      });
    }
    for (const database of databaseOptions) {
      if (database === selectedDatabase) continue;
      commands.push({
        id: `database-${database}`, group: 'Switch database', label: database, icon: Database,
        disabledReason: activeWorkspaceIsQuery ? undefined : 'Open a query tab first.',
        run: () => updateActiveDatabase(database),
      });
    }
    return commands;
  }

  /** Inserts text at the cursor (replacing any selection) of the active query tab. */
  function openSnippetDialog(draft: SnippetDraft) {
    setSnippetDialog(draft);
  }

  async function saveSnippet(snippet: domain.Snippet) {
    const saved = await SaveSnippet(snippet);
    setSnippets((current) =>
      [...current.filter((candidate) => candidate.id !== saved.id), saved]
        .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })),
    );
    setSnippetDialog(null);
    // Show where it went.
    setSidePaneView('snippets');
    setHistoryOpen(true);
    showToast(snippet.id ? `Saved "${saved.name}"` : `Saved snippet "${saved.name}"`, 'info');
  }

  function deleteSnippet(snippet: domain.Snippet) {
    setConfirmRequest({
      title: `Delete the snippet "${snippet.name}"?`,
      message: 'This cannot be undone.',
      confirmLabel: 'Delete snippet',
      danger: true,
      onConfirm: () => {
        DeleteSnippet(snippet.id)
          .then(() => setSnippets((current) => current.filter((candidate) => candidate.id !== snippet.id)))
          .catch((err) => showErrorToast(`Could not delete the snippet: ${formatError(err)}`));
      },
    });
  }

  function showSidePane(view: SidePaneView) {
    setSidePaneView(view);
    setHistoryOpen(true);
  }

  /**
   * Inserts a whole statement (a snippet, a history entry): over the selection
   * if there is one, else after the statement at the cursor, ended with a
   * semicolon and kept apart from its neighbours by a blank line, so the
   * cursor lands in a statement of its own and Ctrl+Enter runs just that.
   */
  function insertStatementIntoEditor(sql: string) {
    const codeEditor = editorRef.current;
    const model = codeEditor?.getModel();
    if (!activeWorkspaceIsQuery || !codeEditor || !model) {
      showToast('Open a query tab to insert into it.', 'info');
      return;
    }
    const statement = sql.trim().endsWith(';') ? sql.trim() : `${sql.trim()};`;
    const selection = codeEditor.getSelection();
    if (selection && !selection.isEmpty()) {
      insertIntoEditor(statement);
      return;
    }

    const source = model.getValue();
    const position = codeEditor.getPosition() ?? model.getPositionAt(source.length);
    const lineIsBlank = model.getLineContent(position.lineNumber).trim() === '';
    const lineStart = model.getOffsetAt({ lineNumber: position.lineNumber, column: 1 });
    const point = statementInsertPoint(source, lineIsBlank ? lineStart : model.getOffsetAt(position), lineIsBlank);

    const edits: editor.IIdentifiedSingleEditOperation[] = [];
    if (point.needsSemicolon) {
      // End the statement before, or the two would run as one.
      const at = model.getPositionAt(point.semicolonOffset);
      edits.push({ range: { startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column }, text: point.semicolonOnOwnLine ? '\n;' : ';' });
    }
    let insertedText: string;
    let insertRange: IRange;
    if (lineIsBlank) {
      insertRange = { startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: model.getLineMaxColumn(position.lineNumber) };
      insertedText = statement;
    } else {
      const at = model.getPositionAt(point.offset);
      insertRange = { startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column };
      insertedText = `\n\n${statement}`;
    }
    edits.push({ range: insertRange, text: insertedText, forceMoveMarkers: true });
    codeEditor.executeEdits('statement-insert', edits);
    codeEditor.pushUndoStop();

    // The text after the insert is unchanged, so the inserted statement ends
    // that far from the end; the cursor goes just before its semicolon.
    const tail = lineIsBlank ? source.slice(lineStart + model.getLineContent(position.lineNumber).length) : source.slice(point.offset);
    const end = model.getPositionAt(model.getValue().length - tail.length - 1);
    codeEditor.setPosition(end);
    codeEditor.revealPositionInCenterIfOutsideViewport(end);
    codeEditor.focus();
  }

  function insertIntoEditor(text: string) {
    const codeEditor = editorRef.current;
    if (!activeWorkspaceIsQuery || !codeEditor) {
      showToast('Open a query tab to insert into it.', 'info');
      return;
    }
    const selections = codeEditor.getSelections() ?? [];
    codeEditor.executeEdits(
      'explorer-insert',
      selections.map((selection) => ({ range: selection, text, forceMoveMarkers: true })),
    );
    codeEditor.focus();
  }

  /** Opens the tab of a table (or view) by name, on the given node's connection and database. */
  function openTableByName(from: ExplorerTreeNode, schema: string, name: string) {
    const node: ExplorerTreeNode = {
      id: explorerNodeID('object', from.profileID, from.database ?? '', schema, 'table', name),
      label: name,
      kind: 'table',
      profileID: from.profileID,
      database: from.database,
      schema,
      objectName: name,
      expanded: false,
      loaded: false,
      loading: false,
      children: [],
    };
    setSelectedProfileID(from.profileID);
    openObjectInfoTab(node);
  }

  function activateExplorerNode(node: ExplorerTreeNode) {
    if (node.kind === 'column') {
      insertIntoEditor(sqlName(node.objectName ?? node.label));
    } else if ((node.kind === 'foreign_key' || node.kind === 'reference') && node.target) {
      openTableByName(node, node.target.schema, node.target.name);
    } else if (node.kind === 'index' && node.definition) {
      void copyToClipboard(node.definition);
    }
  }

  function openExplorerContextMenu(node: ExplorerTreeNode, x: number, y: number, returnFocus: HTMLElement | null) {
    setSelectedExplorerNodeID(node.id);
    setContextMenu({ x, y, items: explorerNodeMenuItems(node), returnFocus });
  }

  function updateExplorerNode(
    nodeID: string,
    updater: (node: ExplorerTreeNode) => ExplorerTreeNode,
  ) {
    setExplorerNodes((current) => updateExplorerNodeList(current, nodeID, updater));
  }

  async function loadExplorerChildren(node: ExplorerTreeNode): Promise<ExplorerTreeNode[]> {
    if (node.kind === 'connection') {
      const databases = await ListExplorerDatabases(node.profileID);
      return databases.map((database) => ({
        id: explorerNodeID('database', node.profileID, database.name),
        label: database.name,
        kind: 'database',
        profileID: node.profileID,
        database: database.name,
        expanded: false,
        loaded: false,
        loading: false,
        children: [],
      }));
    }

    if (node.kind === 'database') {
      const schemas = await ListExplorerSchemas(node.profileID, node.database ?? '');
      return schemas.map((schema) => ({
        id: explorerNodeID('schema', node.profileID, node.database ?? '', schema.name),
        label: schema.name,
        kind: 'schema',
        profileID: node.profileID,
        database: node.database,
        schema: schema.name,
        expanded: false,
        loaded: false,
        loading: false,
        children: [],
      }));
    }

    if (node.kind === 'schema') {
      const objects = await ListExplorerSchemaObjects(node.profileID, node.database ?? '', node.schema ?? '');
      return groupExplorerObjects(node, objects);
    }

    if (node.kind === 'table' || node.kind === 'view' || node.kind === 'materialized_view') {
      const info = await GetTableInfo(node.profileID, node.database ?? '', node.schema ?? '', node.objectName ?? node.label);
      return tablePartNodes(node, info);
    }

    return [];
  }

  /** Every statement's result set of a multi-statement job, first page of rows each. */
  async function loadStatementResults(profileID: string, job: domain.JobSummary): Promise<StatementResult[]> {
    return Promise.all(job.resultSets.map(async (summary) => {
      if (summary.error) {
        return { summary, schema: null, rows: null, error: summary.error.message };
      }
      try {
        const [schema, rows] = await Promise.all([
          GetResultSchema(profileID, domain.GetResultSchemaRequest.createFrom({ jobId: job.jobId, resultSetId: summary.resultSetId })),
          GetRows(profileID, domain.GetRowsRequest.createFrom({
            jobId: job.jobId,
            resultSetId: summary.resultSetId,
            start: 0,
            count: RESULT_PREVIEW_ROW_LIMIT,
          })),
        ]);
        return { summary, schema, rows, error: '' };
      } catch (err) {
        return { summary, schema: null, rows: null, error: formatError(err) };
      }
    }));
  }

  async function statementResultState(profileID: string, job: domain.JobSummary): Promise<ResultState> {
    const statements = await loadStatementResults(profileID, job);
    return { schema: null, rows: null, statements, activeStatement: defaultStatementIndex(statements) };
  }

  async function loadFirstResultPage(
    profileID: string,
    completedJob: domain.JobSummary,
    tabID: string,
  ) {
    if (isMultiStatementJob(completedJob)) {
      updateTab(tabID, { result: await statementResultState(profileID, completedJob) });
      return;
    }
    const resultSetID = completedJob.resultSets[0]?.resultSetId || 'rs_1';

    try {
      const [schema, rows] = await Promise.all([
        GetResultSchema(profileID, domain.GetResultSchemaRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
        })),
        GetRows(profileID, domain.GetRowsRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
          start: 0,
          count: RESULT_PREVIEW_ROW_LIMIT,
        })),
      ]);

      updateTab(tabID, { result: { schema, rows } });
    } catch (err) {
      updateTab(tabID, { error: formatError(err) });
    }
  }

  async function loadFirstResultTabPage(
    profileID: string,
    completedJob: domain.JobSummary,
    tabID: string,
    resultTabID: string,
  ) {
    if (isMultiStatementJob(completedJob)) {
      updateQueryResultTab(tabID, resultTabID, { result: await statementResultState(profileID, completedJob) });
      return;
    }
    const resultSetID = completedJob.resultSets[0]?.resultSetId || 'rs_1';

    try {
      const [schema, rows] = await Promise.all([
        GetResultSchema(profileID, domain.GetResultSchemaRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
        })),
        GetRows(profileID, domain.GetRowsRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
          start: 0,
          count: RESULT_PREVIEW_ROW_LIMIT,
        })),
      ]);

      updateQueryResultTab(tabID, resultTabID, { result: { schema, rows } });
    } catch (err) {
      updateQueryResultTab(tabID, resultTabID, { error: formatError(err) });
    }
  }

  async function loadFirstObjectDataPage(
    profileID: string,
    completedJob: domain.JobSummary,
    tabID: string,
  ) {
    const resultSetID = completedJob.resultSets[0]?.resultSetId || 'rs_1';

    try {
      const [schema, rows] = await Promise.all([
        GetResultSchema(profileID, domain.GetResultSchemaRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
        })),
        GetRows(profileID, domain.GetRowsRequest.createFrom({
          jobId: completedJob.jobId,
          resultSetId: resultSetID,
          start: 0,
          count: RESULT_PREVIEW_ROW_LIMIT,
        })),
      ]);

      updateObjectTab(tabID, { data: { schema, rows } });
    } catch (err) {
      updateObjectTab(tabID, { dataError: formatError(err) });
    }
  }

  // Polling restarts only when jobs start or stop, not on every tab change
  // (autosave changes tabs), which used to keep postponing the first poll.
  const hasActiveJobs = tabs.some(
    (tab) => tab.activeJobID || tab.resultTabs.some((resultTab) => resultTab.activeJobID),
  ) || objectTabs.some((tab) => tab.dataActiveJobID);
  useEffect(() => {
    if (!hasActiveJobs) {
      return;
    }

    let canceled = false;

    async function pollRunningJobs() {
      const runningTabs = tabsRef.current.filter((tab) => tab.activeJobID);
      await Promise.all(
        runningTabs.map(async (tab) => {
          try {
            const nextJob = await GetJob(tab.job?.profileId || tab.profileID || selectedProfileIDRef.current, tab.activeJobID);
            if (canceled) {
              return;
            }

            if (terminalStatuses.has(nextJob.status)) {
              noteHistoryJobEnded(nextJob);
              updateTab(tab.id, {
                job: nextJob,
                running: false,
                activeJobID: '',
              });

              if (shouldLoadResults(nextJob)) {
                await loadFirstResultPage(nextJob.profileId, nextJob, tab.id);
              }
              return;
            }

            updateTab(tab.id, { job: nextJob, running: true });
          } catch (err) {
            if (!canceled) {
              updateTab(tab.id, {
                running: false,
                activeJobID: '',
                error: formatError(err),
              });
            }
          }
        }),
      );

      const runningResultTabs = tabsRef.current.flatMap((tab) =>
        tab.resultTabs
          .filter((resultTab) => resultTab.activeJobID)
          .map((resultTab) => ({ tab, resultTab })),
      );
      await Promise.all(
        runningResultTabs.map(async ({ tab, resultTab }) => {
          try {
            const nextJob = await GetJob(
              resultTab.job?.profileId || resultTab.profileID || selectedProfileIDRef.current,
              resultTab.activeJobID,
            );
            if (canceled) {
              return;
            }

            if (terminalStatuses.has(nextJob.status)) {
              noteHistoryJobEnded(nextJob);
              updateQueryResultTab(tab.id, resultTab.id, {
                job: nextJob,
                running: false,
                activeJobID: '',
              });

              if (shouldLoadResults(nextJob)) {
                await loadFirstResultTabPage(nextJob.profileId, nextJob, tab.id, resultTab.id);
              }
              return;
            }

            updateQueryResultTab(tab.id, resultTab.id, { job: nextJob, running: true });
          } catch (err) {
            if (!canceled) {
              updateQueryResultTab(tab.id, resultTab.id, {
                running: false,
                activeJobID: '',
                error: formatError(err),
              });
            }
          }
        }),
      );

      const runningObjectTabs = objectTabsRef.current.filter((tab) => tab.dataActiveJobID);
      await Promise.all(
        runningObjectTabs.map(async (tab) => {
          try {
            const nextJob = await GetJob(tab.dataJob?.profileId || tab.node.profileID, tab.dataActiveJobID);
            if (canceled) {
              return;
            }

            if (terminalStatuses.has(nextJob.status)) {
              updateObjectTab(tab.id, {
                dataJob: nextJob,
                dataRunning: false,
                dataActiveJobID: '',
                dataError: nextJob.status === 'succeeded' ? '' : jobStatusError(nextJob),
              });

              if (nextJob.status === 'succeeded') {
                await loadFirstObjectDataPage(nextJob.profileId, nextJob, tab.id);
              }
              return;
            }

            updateObjectTab(tab.id, { dataJob: nextJob, dataRunning: true });
          } catch (err) {
            if (!canceled) {
              updateObjectTab(tab.id, {
                dataRunning: false,
                dataActiveJobID: '',
                dataError: formatError(err),
              });
            }
          }
        }),
      );
    }

    const interval = window.setInterval(() => {
      void pollRunningJobs();
    }, 1000);

    return () => {
      canceled = true;
      window.clearInterval(interval);
    };
  }, [hasActiveJobs]);

  return (
    <ForeignKeyLinkContext.Provider value={openForeignKeyTargetRef.current}>
    <main className={`app-shell${activeEnvironment === 'prod' ? ' env-prod' : ''}`}>
      <header className="app-titlebar">
        <div className="titlebar-left">
          <img className="app-title-icon" src={appIconURL} alt="DB Explorer" />
        </div>
        <div className="titlebar-center titlebar-control titlebar-tabs">
          <div className="tab-strip">
            {tabs.map((tab) => (
              <button
                type="button"
                key={tab.id}
                title={tabSaveError(tab) ? `${tabTooltip(tab)}\n${tabSaveError(tab)}` : tabTooltip(tab)}
                className={tab.id === activeWorkspaceTabID ? 'tab active' : 'tab'}
                onClick={() => {
                  setActiveTabID(tab.id);
                  setActiveWorkspaceTabID(tab.id);
                }}
              >
                <span className="tab-icon"><FileCode2 size={15} strokeWidth={1.8} /></span>
                <span>{tabDisplayTitle(tab)}</span>
                {tabSaveError(tab) && (
                  <span className="tab-save-error" aria-label="Not saved">
                    <TriangleAlert size={12} strokeWidth={2.2} />
                  </span>
                )}
                {(tab.running || tab.resultTabs.some((resultTab) => resultTab.running)) && <span className="tab-dot" />}
                {tabs.length > 1 && (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`Close ${tabDisplayTitle(tab)}`}
                    className="tab-close"
                    onClick={(event) => {
                      event.stopPropagation();
                      closeEditorTab(tab.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        closeEditorTab(tab.id);
                      }
                    }}
                  >
                    <X size={13} strokeWidth={2} />
                  </span>
                )}
              </button>
            ))}
            {objectTabs.map((tab) => {
              const Icon = iconForObjectTabKind(tab.node.kind);
              const tooltip = `${tab.title} (${objectKindLabel(tab.node.kind).toLowerCase()})`;
              return (
                <button
                  type="button"
                  key={tab.id}
                  title={tooltip}
                  className={tab.id === activeWorkspaceTabID ? 'tab active object-tab' : 'tab object-tab'}
                  onClick={() => setActiveWorkspaceTabID(tab.id)}
                >
                  <span className={`tab-icon ${tab.node.kind}`}><Icon size={15} strokeWidth={1.8} /></span>
                  <span>{tab.title}</span>
                  {tab.dataRunning && <span className="tab-dot" />}
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`Close ${tab.title}`}
                    className="tab-close"
                    onClick={(event) => {
                      event.stopPropagation();
                      closeObjectTab(tab.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        closeObjectTab(tab.id);
                      }
                    }}
                  >
                    <X size={13} strokeWidth={2} />
                  </span>
                </button>
              );
            })}
            {activityTabs.map((tab) => (
              <button
                type="button"
                key={tab.id}
                title={`${tab.title} (sessions and locks)`}
                className={tab.id === activeWorkspaceTabID ? 'tab active object-tab' : 'tab object-tab'}
                onClick={() => setActiveWorkspaceTabID(tab.id)}
              >
                <span className="tab-icon"><Activity size={15} strokeWidth={1.8} /></span>
                <span>{tab.title}</span>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`Close ${tab.title}`}
                  className="tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    closeActivityTab(tab.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.stopPropagation();
                      closeActivityTab(tab.id);
                    }
                  }}
                >
                  <X size={13} strokeWidth={2} />
                </span>
              </button>
            ))}
            {schemaDiffTabs.map((tab) => (
              <button
                type="button"
                key={tab.id}
                title="Compare two databases' schemas"
                className={tab.id === activeWorkspaceTabID ? 'tab active object-tab' : 'tab object-tab'}
                onClick={() => setActiveWorkspaceTabID(tab.id)}
              >
                <span className="tab-icon"><GitCompareArrows size={15} strokeWidth={1.8} /></span>
                <span>{tab.title}</span>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`Close ${tab.title}`}
                  className="tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    closeSchemaDiffTab(tab.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.stopPropagation();
                      closeSchemaDiffTab(tab.id);
                    }
                  }}
                >
                  <X size={13} strokeWidth={2} />
                </span>
              </button>
            ))}
            <button type="button" className="new-tab" onClick={addEditorTab} aria-label="New query tab">
              <Plus size={16} strokeWidth={2} />
            </button>
          </div>
        </div>
        <div className="titlebar-right titlebar-control">
          <div className="layout-controls" aria-label="Layout controls">
            <button
              type="button"
              aria-label="Toggle explorer pane"
              aria-pressed={explorerPaneOpen}
              title="Toggle explorer pane"
              className={explorerPaneOpen ? 'active' : undefined}
              onClick={() => setExplorerPaneOpen((current) => !current)}
            >
              <LayoutPaneIcon pane="left" open={explorerPaneOpen} size={16} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              aria-label="Toggle results pane"
              aria-pressed={showResultsPane}
              title={activeWorkspaceIsQuery ? 'Toggle results pane' : 'Results pane is only available in query tabs'}
              className={showResultsPane ? 'active' : undefined}
              // Object tabs show their data themselves, so there is no pane to toggle;
              // the query tabs' open/closed choice is kept for when you return to one.
              disabled={!activeWorkspaceIsQuery}
              onClick={() => setResultsPaneOpen((current) => !current)}
            >
              <LayoutPaneIcon pane="bottom" open={showResultsPane} size={16} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              aria-label="Toggle history pane"
              aria-pressed={historyOpen}
              title="Toggle query history and snippets"
              className={historyOpen ? 'active' : undefined}
              onClick={() => setHistoryOpen((current) => !current)}
            >
              <LayoutPaneIcon pane="right" open={historyOpen} size={16} strokeWidth={1.8} />
            </button>
          </div>
          <div className="window-controls">
            <button type="button" aria-label="Minimize window" onClick={WindowMinimise}>
              <Minus size={15} strokeWidth={2} />
            </button>
            <button
              type="button"
              aria-label={windowMaximized ? 'Restore window' : 'Maximize window'}
              onClick={() => void handleToggleMaximize()}
            >
              {windowMaximized ? <Copy size={15} strokeWidth={1.8} style={{ transform: 'scaleX(-1)' }} /> : <Square size={15} strokeWidth={1.8} />}
            </button>
            <button type="button" aria-label="Close window" className="window-close" onClick={Quit}>
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      </header>

      <div
        className={appBodyClassName}
        style={appBodyStyle}
      >
        {explorerPaneOpen && (
          <aside className="explorer-pane">
            <header className="pane-header">
              <span>Connections</span>
              <div className="pane-header-actions">
                <button
                  type="button"
                  aria-label="Collapse all"
                  title="Collapse all"
                  onClick={() => setExplorerNodes((current) => collapseExplorerNodes(current))}
                  disabled={explorerNodes.length === 0}
                >
                  <ChevronsDownUp size={15} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  aria-label="Add connection"
                  title="Add connection"
                  onClick={() => handleAddConnection()}
                >
                  <Plus size={15} strokeWidth={2} />
                </button>
              </div>
            </header>
            <div className="explorer-filter">
              <Search size={13} strokeWidth={2} />
              <input
                value={explorerFilter}
                placeholder="Filter loaded objects"
                aria-label="Filter the connection tree"
                spellCheck={false}
                onChange={(event) => setExplorerFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setExplorerFilter('');
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    document.querySelector<HTMLElement>('.explorer-tree [role=treeitem][tabindex="0"]')?.focus();
                  }
                }}
              />
              {explorerFilter && (
                <button type="button" aria-label="Clear filter" title="Clear filter" onClick={() => setExplorerFilter('')}>
                  <X size={13} strokeWidth={2} />
                </button>
              )}
            </div>
            <div className="explorer-content">
              {loadingProfiles ? (
                <div className="empty-tree">Loading connections…</div>
              ) : profiles.length === 0 ? (
                <div className="empty-state">
                  <Plug size={22} strokeWidth={1.6} />
                  <p>No connections yet</p>
                  <button type="button" className="primary" onClick={() => handleAddConnection()}>
                    Add a connection
                  </button>
                </div>
              ) : (
                <ExplorerTree
                  nodes={explorerNodes}
                  filter={explorerFilter}
                  selectedProfileID={activeProfileID}
                  selectedNodeID={selectedExplorerNodeID}
                  onNodeClick={(node) => void handleExplorerNodeClick(node)}
                  onNodeActivate={activateExplorerNode}
                  onNodeToggle={(node) => void toggleExplorerNode(node)}
                  onNodeRetry={(node) => refreshExplorerNode(node)}
                  onNodeContextMenu={openExplorerContextMenu}
                  onMoveConnectionToFolder={(profileID, folder) => void handleMoveProfileToFolder(profileID, folder)}
                  onMoveConnectionToRoot={(profileID) => void handleMoveProfileToRoot(profileID)}
                  describeNode={(node) => {
                    if (node.kind !== 'connection') {
                      return undefined;
                    }
                    const profile = profiles.find((candidate) => candidate.id === node.profileID);
                    return profile ? `${profile.user}@${profile.host}:${profile.port}/${profile.database}` : undefined;
                  }}
                />
              )}
            </div>
          </aside>
        )}
        {explorerPaneOpen && (
          <div
            className="resize-handle resize-handle-vertical"
            role="separator"
            aria-label="Resize explorer pane"
            aria-orientation="vertical"
            aria-valuemin={MIN_EXPLORER_PANE_WIDTH}
            aria-valuemax={Math.max(MIN_EXPLORER_PANE_WIDTH, window.innerWidth - MIN_WORKSPACE_WIDTH)}
            aria-valuenow={explorerPaneWidth}
            tabIndex={0}
            onPointerDown={handleExplorerResizePointerDown}
            onKeyDown={handleExplorerResizeKeyDown}
            onDoubleClick={() => setExplorerPaneWidth(DEFAULT_EXPLORER_PANE_WIDTH)}
          />
        )}

        <section className={showResultsPane ? 'workspace' : 'workspace results-collapsed'} style={workspaceStyle}>
          <header className="top-bar">
            <div className="toolbar">
              <button
                type="button"
                onClick={handleRun}
                disabled={runButtonDisabled}
                aria-label="Run"
                title={runDisabledReason || 'Run query (Ctrl+Enter)'}
              >
                <Play size={15} strokeWidth={2} />
                <span>Run</span>
              </button>
              <button
                type="button"
                onClick={handleCancel}
                disabled={!activeWorkspaceIsQuery || !visibleRunning || !visibleActiveJobID}
                aria-label="Cancel"
                title="Cancel the running query"
              >
                <Square size={14} strokeWidth={2} />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                onClick={handleSaveActiveScriptAs}
                disabled={!activeWorkspaceIsQuery || !activeTab || savingScriptID === activeTab.id}
                aria-label="Save As"
                title="Save script to another location"
              >
                <Save size={15} strokeWidth={2} />
                <span>Save As</span>
              </button>
              {activeWorkspaceIsQuery && activeTab ? (
                <TransactionControls
                  manualCommit={Boolean(activeTab.manualCommit)}
                  transaction={activeTab.transaction}
                  running={activeTab.running || activeTab.resultTabs.some((resultTab) => resultTab.running)}
                  ending={endingTransactionTabID === activeTab.id}
                  onToggleManualCommit={() => updateTab(activeTab.id, { manualCommit: !activeTab.manualCommit })}
                  onEnd={(commit) => void endTransaction(activeTab.id, commit)}
                />
              ) : null}
            </div>
            <div className="top-bar-connection">
              <ConnectionDropdown
                profiles={profiles}
                selectedProfileID={activeProfileID}
                disabled={connectionPickerDisabled}
                onChange={updateActiveConnection}
              />
              <DatabaseDropdown
                databases={databaseOptions}
                selectedDatabase={selectedDatabase}
                disabled={databasePickerDisabled}
                loading={databaseOptionsState?.loading ?? false}
                error={databaseOptionsState?.error ?? ''}
                onChange={updateActiveDatabase}
              />
              {connectionStatus.kind === 'error' ? (
                <button
                  type="button"
                  className="connection-status error"
                  title={`${describeConnectionError(connectionStatus.detail) ?? connectionStatus.detail}\nClick to try again.`}
                  aria-label="Connection error. Retry"
                  onClick={() => setConnectionRetryCount((count) => count + 1)}
                >
                  <span className="connection-status-dot" />
                  <span>Retry</span>
                </button>
              ) : (
                <div
                  className={`connection-status ${connectionStatus.kind}`}
                  title={connectionStatus.detail || connectionStatus.label}
                  role="status"
                  aria-label={connectionStatus.label}
                >
                  <span className="connection-status-dot" />
                  <span>{connectionStatus.label}</span>
                </div>
              )}
              {selectedProfile && <EnvironmentBadge environment={activeEnvironment} />}
              {activeWorkspaceIsQuery && activeTab && activeEnvironment === 'prod' && (
                <button
                  type="button"
                  className={`allow-writes${activeTab.allowWrites ? ' on' : ''}`}
                  aria-pressed={Boolean(activeTab.allowWrites)}
                  aria-label={activeTab.allowWrites ? 'Writes allowed' : 'Read-only'}
                  onClick={() => updateTab(activeTab.id, { allowWrites: !activeTab.allowWrites })}
                  disabled={Boolean(activeTab.transaction)}
                  title={activeTab.transaction
                    ? 'The open transaction keeps the mode it began with: commit or roll it back first.'
                    : activeTab.allowWrites
                    ? 'Writes are allowed in this tab; each one asks for confirmation. Click to make the tab read-only again.'
                    : 'This Prod tab is read-only. Click to allow writes in this tab only.'}
                >
                  {activeTab.allowWrites ? <LockOpen size={14} strokeWidth={2} /> : <Lock size={14} strokeWidth={2} />}
                  <span>{activeTab.allowWrites ? 'Writes allowed' : 'Read-only'}</span>
                </button>
              )}
            </div>
            <div className="top-bar-spacer" />
          </header>

          <section className="editor-region">
            {activeSchemaDiffTab ? (
              <SchemaDiffView
                key={activeSchemaDiffTab.id}
                tab={activeSchemaDiffTab}
                profiles={profiles}
                onChange={(change) => updateSchemaDiffTab(activeSchemaDiffTab.id, change)}
                onOpenScript={(side, sql) => openQueryTab(side.profileID, side.database, sql)}
                onCopy={(text) => void copyToClipboard(text)}
              />
            ) : activeActivityTab ? (
              <ActivityView
                key={activeActivityTab.id}
                profileID={activeActivityTab.profileID}
                profileName={activeActivityTab.title.replace(/^Activity: /, '')}
                database={activeActivityTab.database}
                prod={profileEnvironment(profiles.find((profile) => profile.id === activeActivityTab.profileID)) === 'prod'}
                confirm={askConfirm}
                onOpenSQL={(sql) => openQueryTab(activeActivityTab.profileID, activeActivityTab.database, sql)}
                onNotify={showToast}
              />
            ) : activeObjectTab ? (
              <ObjectInfoWorkspace
                tab={activeObjectTab}
                onSectionChange={(section) => {
                  updateObjectTab(activeObjectTab.id, { section });
                  if (section === 'data' && !activeObjectTab.data.schema && !activeObjectTab.dataRunning) {
                    void loadObjectData(activeObjectTab);
                  }
                }}
                onRefreshData={() => void loadObjectData(activeObjectTab)}
                onDataFilterChange={(dataFilter) => updateObjectTab(activeObjectTab.id, { dataFilter })}
                onOpenObject={(target) => openLinkedObjectInfo(activeObjectTab, target)}
                onCopyText={copyResultText}
                onImportCSV={activeObjectTab.node.kind === 'table' ? () => void openImportDialog(
                  activeObjectTab.node.profileID,
                  activeObjectTab.node.database ?? '',
                  activeObjectTab.node.schema ?? 'public',
                  activeObjectTab.node.objectName ?? activeObjectTab.node.label,
                ) : undefined}
                dataEditing={{
                  onChange: (change) => updateDataEdits(activeObjectTab.id, change),
                  onApply: () => void applyDataEdits(activeObjectTab),
                  onReview: () => reviewDataEdits(activeObjectTab),
                  onDiscard: () => updateObjectTab(activeObjectTab.id, { dataEdits: emptyEdits(), dataEditError: '' }),
                }}
              />
            ) : (
              <Editor
                key={activeTab?.id}
                defaultLanguage="sql"
                value={activeTab?.sql ?? ''}
                onChange={(value) => updateActiveTabSQL(value ?? '')}
                beforeMount={handleEditorBeforeMount}
                onMount={handleEditorMount}
                theme="db-explorer-dark"
                loading={<div className="editor-loading" />}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  lineHeight: 22,
                  fontFamily: 'JetBrains Mono, Menlo, Consolas, monospace',
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  folding: true,
                  foldingStrategy: 'auto',
                  showFoldingControls: 'mouseover',
                  tabSize: 4,
                }}
              />
            )}
          </section>

          {showResultsPane && (
            <div
              className="resize-handle resize-handle-horizontal"
              role="separator"
              aria-label="Resize results pane"
              aria-orientation="horizontal"
              aria-valuemin={MIN_RESULTS_PANE_HEIGHT}
              aria-valuemax={Math.max(MIN_RESULTS_PANE_HEIGHT, window.innerHeight - MIN_EDITOR_HEIGHT - 66)}
              aria-valuenow={resultsPaneHeight}
              tabIndex={0}
              onPointerDown={handleResultsResizePointerDown}
              onKeyDown={handleResultsResizeKeyDown}
              onDoubleClick={() => setResultsPaneHeight(DEFAULT_RESULTS_PANE_HEIGHT)}
            />
          )}

          {showResultsPane && (
            <section className="results-region">
              <header className="results-header">
                <div className="result-tab-strip" role="tablist" aria-label="Query results">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!activeResultTab}
                    className={!activeResultTab ? 'result-tab active' : 'result-tab'}
                    onClick={() => activeTab && updateTab(activeTab.id, { activeResultTabID: '' })}
                  >
                    <span>Result 1</span>
                    {activeTab?.running && <span className="tab-dot" />}
                  </button>
                  {activeTab?.resultTabs.map((resultTab) => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={resultTab.id === activeResultTab?.id}
                      key={resultTab.id}
                      title={resultTab.sql}
                      className={resultTab.id === activeResultTab?.id ? 'result-tab active' : 'result-tab'}
                      onClick={() => updateTab(activeTab.id, { activeResultTabID: resultTab.id })}
                    >
                      <span>{resultTab.title}</span>
                      {resultTab.running && <span className="tab-dot" />}
                      {!resultTab.running && (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Close ${resultTab.title}`}
                          className="tab-close"
                          onClick={(event) => {
                            event.stopPropagation();
                            closeResultTab(activeTab.id, resultTab.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              event.stopPropagation();
                              closeResultTab(activeTab.id, resultTab.id);
                            }
                          }}
                        >
                          <X size={13} strokeWidth={2} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                <div className="result-summary">
                  <span className="result-label">
                    {visiblePlan
                      ? 'Query plan'
                      : visibleStatements
                      ? `${visibleStatements.length} statements${visibleRows ? ` · ${resultLabel(visibleRows, visibleJob, visibleShownRows).replace(/^Results: /, '')}` : ''}`
                      : visibleRows ? resultLabel(visibleRows, visibleJob, visibleShownRows) : 'Results'}
                  </span>
                  <span className={`status-pill ${status}`}>{status}</span>
                </div>
              </header>
              {visibleError ? (
                <ErrorMessage message={visibleError} />
              ) : visibleStatements ? (
                <StatementResults
                  statements={visibleStatements}
                  active={visibleResult.activeStatement ?? 0}
                  job={visibleJob}
                  continueOnError={continueOnError}
                  onContinueOnErrorChange={setContinueOnError}
                  onSelect={selectVisibleStatement}
                  onCopyText={copyResultText}
                  onShownRowCountChange={setVisibleShownRows}
                />
              ) : visiblePlan ? (
                <PlanView key={visibleJob?.jobId} plan={visiblePlan} notice={visibleJob?.notice} onCopyText={copyResultText} />
              ) : visibleResult.schema && visibleResult.rows ? (
                <ResultTable
                  schema={visibleResult.schema}
                  rows={visibleResult.rows}
                  linkSource={visibleJob ? { profileID: visibleJob.profileId, database: visibleJob.database } : undefined}
                  onCopyText={copyResultText}
                  onShownRowCountChange={setVisibleShownRows}
                />
              ) : (
                <div className="result-placeholder">
                  {visibleRunning ? (
                    <span className="placeholder-line">
                      <LoaderCircle size={15} strokeWidth={2} className="spin" />
                      {isMultiStatementJob(visibleJob)
                        ? `Running… ${visibleJob?.resultSets.length} statements done`
                        : 'Running…'}
                    </span>
                  ) : (
                    <>
                      {activeTab?.lastRun && !activeResultTab ? (
                        <div className="last-run">
                          <span className="last-run-meta">
                            Last run {new Date(activeTab.lastRun.at).toLocaleString()}
                            {activeTab.lastRun.summary ? ` · ${activeTab.lastRun.summary}` : ''}
                          </span>
                          <code className="last-run-sql" title={activeTab.lastRun.sql}>{activeTab.lastRun.sql.replace(/\s+/g, ' ').trim()}</code>
                          <button
                            type="button"
                            disabled={Boolean(runDisabledReason)}
                            title={runDisabledReason || 'Run this again; nothing runs on its own after a restart'}
                            onClick={() => void executeQuery(false, false, undefined, activeTab.lastRun!.sql)}
                          >
                            <Play size={14} strokeWidth={2} />
                            Run again
                          </button>
                        </div>
                      ) : null}
                      <span className="placeholder-line">Run a query to see its results here.</span>
                      <span className="placeholder-hint">
                        <kbd>Ctrl</kbd>+<kbd>Enter</kbd> runs the statement at the cursor, or the selection;{' '}
                        <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> runs the whole script.
                      </span>
                    </>
                  )}
                </div>
              )}
            </section>
          )}
        </section>
        {historyOpen && sidePaneView === 'snippets' && (
          <SnippetsPanel
            snippets={snippets}
            loading={snippetsLoading}
            error={snippetsError}
            search={snippetSearch}
            tag={snippetTag}
            onViewChange={setSidePaneView}
            onSearchChange={setSnippetSearch}
            onTagChange={setSnippetTag}
            onNew={() => {
              const codeEditor = activeWorkspaceIsQuery ? editorRef.current : null;
              const selection = codeEditor?.getSelection();
              const selected = selection && !selection.isEmpty() ? codeEditor?.getModel()?.getValueInRange(selection) ?? '' : '';
              openSnippetDialog(snippetDraft({ sql: selected }));
            }}
            onInsert={(snippet) => insertStatementIntoEditor(snippet.sql)}
            onOpen={(snippet) => openQueryTab(activeProfileID, selectedDatabase, snippet.sql)}
            onCopy={(snippet) => void copyToClipboard(snippet.sql)}
            onEdit={(snippet) => openSnippetDialog(snippetDraft(snippet))}
            onDelete={deleteSnippet}
            onClose={() => setHistoryOpen(false)}
          />
        )}
        {historyOpen && sidePaneView === 'history' && (
          <HistoryPanel
            entries={historyEntries}
            loading={historyLoading}
            error={historyError}
            search={historySearch}
            scope={historyScope}
            connectionName={selectedProfile ? selectedProfile.name || selectedProfile.id : ''}
            onSearchChange={setHistorySearch}
            onScopeChange={setHistoryScope}
            onOpen={openHistoryEntry}
            onInsert={(entry) => insertStatementIntoEditor(entry.sql)}
            onCopy={(entry) => void copyToClipboard(entry.sql)}
            onSaveAsSnippet={(entry) => openSnippetDialog(snippetDraft({ sql: entry.sql.trim() }))}
            onRunOn={openRunOnMenu}
            onDelete={deleteHistoryEntry}
            onClear={clearHistory}
            onClose={() => setHistoryOpen(false)}
            onViewChange={setSidePaneView}
          />
        )}
      </div>
      {commandPaletteOpen && <CommandPalette commands={buildCommands()} onClose={() => setCommandPaletteOpen(false)} />}
      {objectQuickOpenOpen && (
        <div className="quick-open-backdrop" onMouseDown={() => setObjectQuickOpenOpen(false)}>
          <section
            className="quick-open"
            role="dialog"
            aria-modal="true"
            aria-label="Open object"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="quick-open-input-row">
              <Search size={16} strokeWidth={2} />
              <input
                ref={quickOpenInputRef}
                value={objectQuickOpenQuery}
                onChange={(event) => setObjectQuickOpenQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setObjectQuickOpenOpen(false);
                    return;
                  }

                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setObjectQuickOpenInteractionMode('keyboard');
                    setObjectQuickOpenActiveIndex((current) =>
                      visibleObjectQuickOpenItems.length === 0
                        ? 0
                        : Math.min(current + 1, visibleObjectQuickOpenItems.length - 1),
                    );
                    return;
                  }

                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setObjectQuickOpenInteractionMode('keyboard');
                    setObjectQuickOpenActiveIndex((current) => Math.max(0, current - 1));
                    return;
                  }

                  if (event.key === 'Enter') {
                    event.preventDefault();
                    const selectedItem = visibleObjectQuickOpenItems[objectQuickOpenActiveIndex];
                    if (selectedItem) {
                      openQuickOpenObject(selectedItem);
                    }
                  }
                }}
                placeholder="Search objects by name, schema, or type"
                aria-label="Search database objects"
              />
            </div>
            <div
              ref={quickOpenListRef}
              className={
                objectQuickOpenInteractionMode === 'keyboard'
                  ? 'quick-open-list keyboard-nav'
                  : 'quick-open-list'
              }
              role="listbox"
            >
              {objectQuickOpenLoading ? (
                <div className="quick-open-empty">Loading objects</div>
              ) : objectQuickOpenError ? (
                <div className="quick-open-empty error">{objectQuickOpenError}</div>
              ) : visibleObjectQuickOpenItems.length === 0 ? (
                <div className="quick-open-empty">No objects found</div>
              ) : (
                visibleObjectQuickOpenItems.map((item, index) => {
                  const Icon = iconForObjectTabKind(item.kind);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      data-quick-open-index={index}
                      aria-selected={index === objectQuickOpenActiveIndex}
                      className={index === objectQuickOpenActiveIndex ? 'quick-open-item active' : 'quick-open-item'}
                      onMouseMove={() => {
                        setObjectQuickOpenInteractionMode('mouse');
                        setObjectQuickOpenActiveIndex(index);
                      }}
                      onClick={() => openQuickOpenObject(item)}
                    >
                      <span className={`quick-open-icon ${item.kind}`}>
                        <Icon size={16} strokeWidth={1.8} />
                      </span>
                      <span className="quick-open-label">
                        <strong>{item.name}</strong>
                        <span>{item.schema} - {item.profileName} / {item.database}</span>
                      </span>
                      <span className="quick-open-kind">{objectKindLabel(item.kind)}</span>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
      <StatusBar
        jobs={jobStatusItems}
        open={statusPanelOpen}
        connection={statusBarConnection}
        transaction={activeWorkspaceIsQuery ? activeTab?.transaction : undefined}
        otherTransactions={tabs.filter((tab) => tab.transaction && !(activeWorkspaceIsQuery && tab.id === activeTab?.id)).length}
        onToggle={() => setStatusPanelOpen((current) => !current)}
      />
      {toast && (
        <div className={`toast ${toast.kind}`} role="status" aria-live="polite">
          <span>{toast.message}</span>
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      )}
      {showProfileForm && (
        <ConnectionDialog
          form={profileForm}
          folders={uniqueStrings(profiles.map((profile) => (profile.folder ?? '').trim()).filter(Boolean)).sort()}
          saving={savingProfile}
          testing={testingProfile}
          testResult={connectionTest}
          error={profileFormError}
          onChange={updateProfileField}
          onSave={() => void handleSaveProfile()}
          onTest={() => void handleTestProfile()}
          onClose={closeProfileDialog}
        />
      )}
      {snippetDialog && (
        <SnippetDialog
          initial={snippetDialog}
          existingTags={allTags(snippets)}
          onSave={saveSnippet}
          onClose={() => setSnippetDialog(null)}
        />
      )}
      {confirmRequest && (
        <ConfirmDialog
          request={confirmRequest}
          onClose={() => {
            setConfirmRequest(null);
            // The dialog closes before it confirms: let a confirm resolve first.
            const resolve = confirmResolveRef.current;
            confirmResolveRef.current = null;
            window.setTimeout(() => resolve?.(false), 0);
          }}
        />
      )}
      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          onClose={() => {
            contextMenu.returnFocus?.focus();
            setContextMenu(null);
          }}
        />
      )}
      {importTarget ? (
        <ImportDialog
          target={importTarget}
          onClose={() => setImportTarget(null)}
          onImported={(rows) => handleImported(importTarget, rows)}
        />
      ) : null}
      {(() => {
        const closing = tabs.find((tab) => tab.id === closeTransactionTabID);
        return closing?.transaction ? (
          <CloseTransactionDialog
            title={tabDisplayTitle(closing)}
            transaction={closing.transaction}
            ending={endingTransactionTabID === closing.id}
            onCancel={() => setCloseTransactionTabID('')}
            onEnd={(commit) => {
              void endTransaction(closing.id, commit).then((ended) => {
                setCloseTransactionTabID('');
                if (ended) {
                  closeEditorTab(closing.id, true);
                }
              });
            }}
          />
        ) : null;
      })()}
      {runConfirmation && (
        <RunConfirmationDialog
          request={runConfirmation}
          onConfirm={() => settleRunConfirmation(true)}
          onCancel={() => settleRunConfirmation(false)}
        />
      )}
      {paramsRequest && (
        <ParamsDialog
          request={paramsRequest}
          onRun={(values) => settleParams(values)}
          onCancel={() => settleParams(null)}
        />
      )}
    </main>
    </ForeignKeyLinkContext.Provider>
  );
}
