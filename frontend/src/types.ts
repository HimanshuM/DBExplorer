import type { TableEdits } from './tableEdits';
import { domain } from '../wailsjs/go/models';
import { type Environment } from './environment';

export type ResultState = {
  schema: domain.ResultSchema | null;
  rows: domain.GetRowsResponse | null;
  /** One entry per statement, when the run had several; schema and rows are then unused. */
  statements?: StatementResult[];
  /** Index into statements of the one shown. */
  activeStatement?: number;
};

export type StatementResult = {
  summary: domain.ResultSetSummary;
  schema: domain.ResultSchema | null;
  rows: domain.GetRowsResponse | null;
  /** The statement's own error, or a failure to load its rows. */
  error: string;
};

export type QueryResultTab = {
  id: string;
  title: string;
  profileID: string;
  database: string;
  sql: string;
  job: domain.JobSummary | null;
  activeJobID: string;
  result: ResultState;
  running: boolean;
  error: string;
};

export type SQLExecutionTarget = {
  sql: string;
  mode: 'selection' | 'statement' | 'script';
  startOffset: number;
  endOffset: number;
  cursorEndOffset?: number;
};

export type JobResultSetEvent = {
  summary: domain.JobSummary;
  schema: domain.ResultSchema;
};

export type EditorTab = {
  id: string;
  title: string;
  path: string;
  profileID: string;
  database: string;
  sql: string;
  savedSQL: string;
  job: domain.JobSummary | null;
  activeJobID: string;
  result: ResultState;
  resultTabs: QueryResultTab[];
  activeResultTabID: string;
  running: boolean;
  error: string;
  /** Prod only: writes allowed for this tab. Never saved, so it resets on restart. */
  allowWrites?: boolean;
  /** Manual commit: runs share one transaction until Commit or Rollback. Never saved. */
  manualCommit?: boolean;
  /** The manual-commit transaction this tab has open. */
  transaction?: OpenTransaction;
  /** What the tab ran last; kept across restarts so it can be run again. */
  lastRun?: LastRun;
};

export type LastRun = {
  sql: string;
  database: string;
  at: number;
  status: string;
  /** e.g. "20 rows", "UPDATE 3", or the error. */
  summary: string;
};

export type OpenTransaction = {
  profileID: string;
  /** The backend session that holds the transaction. */
  sessionID: string;
  /** failed: a statement failed, so only a rollback is possible. */
  state: 'open' | 'failed';
  startedAt: number;
  /** Runs made in it so far. */
  runs: number;
};

/** A connection's Activity tab: its server's sessions and locks. */
export type ActivityTab = {
  id: string;
  profileID: string;
  /** The database the activity queries connect to. */
  database: string;
  title: string;
};

/** One side of a schema comparison. */
export type SchemaDiffSide = { profileID: string; database: string };

export type SchemaDiffTab = {
  id: string;
  title: string;
  source: SchemaDiffSide;
  target: SchemaDiffSide;
  running: boolean;
  error: string;
  result: domain.SchemaDiffResult | null;
  /** When the result was read, for the script's header. */
  comparedAt: number;
  /** The source and target the result compared. */
  resultFor: string;
};

export type ObjectInfoSection = 'overview' | 'ddl' | 'columns' | 'indexes' | 'foreignKeys' | 'references' | 'values' | 'usedBy' | 'functions' | 'data';

export type ObjectInfoTab = {
  id: string;
  title: string;
  node: ExplorerTreeNode;
  section: ObjectInfoSection;
  state: ObjectInfoState;
  data: ResultState;
  dataFilter: string;
  dataJob: domain.JobSummary | null;
  dataActiveJobID: string;
  dataRunning: boolean;
  dataError: string;
  /** Edits made in the Data grid, not yet applied. */
  dataEdits?: TableEdits;
  dataApplying?: boolean;
  /** Why the last Apply failed; the edits are kept. */
  dataEditError?: string;
};

export type JobStatusItem = {
  id: string;
  label: string;
  status: string;
  database?: string;
  profileID?: string;
  profileName?: string;
  jobID: string;
  startedAt?: number;
  endedAt?: number;
  error?: string;
  resultSetCount?: number;
  active: boolean;
};

export type ExplorerTreeNodeKind =
  | 'folder'
  | 'connection'
  | 'database'
  | 'schema'
  | 'group'
  | 'table'
  | 'view'
  | 'materialized_view'
  | 'sequence'
  | 'function'
  | 'type'
  // Inside a table or view:
  | 'column'
  | 'index'
  | 'foreign_key'
  | 'reference';

export type ExplorerTreeNode = {
  id: string;
  label: string;
  detail?: string;
  kind: ExplorerTreeNodeKind;
  profileID: string;
  /** Connection nodes only. */
  environment?: Environment;
  database?: string;
  schema?: string;
  objectName?: string;
  /** Columns: the key the column is part of, shown as its icon. */
  marker?: 'primary' | 'foreign';
  /** Groups under a table: the table node, which is what refreshes them. */
  parentID?: string;
  /** Foreign keys and references: the table at the other end. */
  target?: { schema: string; name: string };
  /** Indexes, foreign keys and references: their SQL definition. */
  definition?: string;
  expanded: boolean;
  loaded: boolean;
  loading: boolean;
  error?: string;
  children: ExplorerTreeNode[];
};

export type ObjectInfoState = {
  loading: boolean;
  error: string;
  info: domain.ObjectInfo | null;
};

export type ProfileFormState = {
  id: string;
  name: string;
  folder: string;
  host: string;
  port: string;
  user: string;
  password: string;
  /** Remove the saved password when the form is saved (editing only). */
  clearPassword: boolean;
  database: string;
  sslMode: string;
  environment: Environment;
  sslRootCert: string;
  sslCert: string;
  sslKey: string;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshAuth: 'password' | 'key' | 'agent';
  sshKeyPath: string;
  /** Trusted host key fingerprint; empty checks ~/.ssh/known_hosts. */
  sshHostKey: string;
  /** The SSH password, or the key's passphrase. Never shown once saved. */
  sshSecret: string;
  clearSshSecret: boolean;
};
