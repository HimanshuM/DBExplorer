import { tabDisplayTitle, terminalStatuses } from './queryTabs';
import { domain } from '../wailsjs/go/models';
import { EnvironmentBadge, type Environment } from './environment';
import { formatDuration } from './format';
import { TransactionMarker } from './transactionControls';
import {
  type EditorTab,
  type ExplorerTreeNode,
  type JobStatusItem,
  type ObjectInfoTab,
  type OpenTransaction,
} from './types';

/** The active connection, as the status bar shows it on the right. */
export type StatusBarConnection = {
  name: string;
  environment: Environment;
  database: string;
  /** user@host:port */
  address: string;
  /** e.g. "PostgreSQL 16.4"; empty until known. */
  version: string;
};

export function StatusBar({
  jobs,
  open,
  connection,
  transaction,
  otherTransactions = 0,
  onToggle,
}: {
  jobs: JobStatusItem[];
  open: boolean;
  connection: StatusBarConnection | null;
  /** The active tab's open transaction. */
  transaction?: OpenTransaction;
  /** How many other tabs have one open. */
  otherTransactions?: number;
  onToggle: () => void;
}) {
  const activeJobs = jobs.filter((job) => !terminalStatuses.has(job.status));
  const latest = latestJob(jobs);
  const label =
    activeJobs.length > 0
      ? activeJobs.length === 1
        ? `${activeJobs[0].label}: running…`
        : `${activeJobs.length} queries running`
      : latest
        ? jobSummary(latest)
        : 'No queries run yet';

  return (
    <footer className="status-bar">
      <button
        type="button"
        className="status-bar-button"
        onClick={onToggle}
        aria-expanded={open}
        // title="Query status"
      >
        <span className={activeJobs.length > 0 ? 'status-indicator active' : 'status-indicator'} />
        <span>{label}</span>
      </button>
      <TransactionMarker transaction={transaction} others={otherTransactions} />
      {connection && (
        <div className="status-connection" title={[connection.name, connection.database, connection.address, connection.version].filter(Boolean).join(' · ')}>
          <EnvironmentBadge environment={connection.environment} compact />
          <span className="status-connection-name">{connection.name}</span>
          {connection.database && <span className="status-connection-part">{connection.database}</span>}
          <span className="status-connection-part status-connection-address">{connection.address}</span>
          {connection.version && <span className="status-connection-part status-connection-version">{connection.version}</span>}
        </div>
      )}
      <div className={open ? 'status-popover open' : 'status-popover'} role="status">
        {jobs.length === 0 ? (
          <div className="status-popover-empty">No queries have run in this workspace.</div>
        ) : (
          jobs.map((job) => (
            <div key={job.id} className={job.active ? 'status-popover-row active' : 'status-popover-row'}>
              <div className="status-popover-row-main">
                <span className={`status-pill ${job.status}`}>{job.status}</span>
                <span className="status-popover-label">{job.label}</span>
                <span className="status-popover-meta">{job.database || 'No database'}</span>
              </div>
              <dl className="status-details">
                <div>
                  <dt>Job</dt>
                  <dd>{job.jobID}</dd>
                </div>
                <div>
                  <dt>Connection</dt>
                  <dd>{job.profileName || job.profileID || 'Unknown'}</dd>
                </div>
                <div>
                  <dt>Started</dt>
                  <dd>{formatJobTime(job.startedAt)}</dd>
                </div>
                <div>
                  <dt>Ended</dt>
                  <dd>{formatJobTime(job.endedAt)}</dd>
                </div>
                <div>
                  <dt>Results</dt>
                  <dd>{job.resultSetCount ?? 0}</dd>
                </div>
              </dl>
              {job.error && <div className="status-popover-error">{job.error}</div>}
            </div>
          ))
        )}
      </div>
    </footer>
  );
}

export function collectJobStatusItems(
  tabs: EditorTab[],
  objectTabs: ObjectInfoTab[],
  profiles: domain.ConnProfile[],
  activeWorkspaceTabID: string,
): JobStatusItem[] {
  const profileNames = new Map(profiles.map((profile) => [profile.id, profile.name || profile.id]));
  const queryJobs = tabs.flatMap((tab) => {
    const jobs: JobStatusItem[] = [];
    if (tab.job) {
      const job = tab.job;
      jobs.push({
        id: `query:${job.jobId}`,
        label: tabDisplayTitle(tab),
        status: job.status,
        database: job.database,
        profileID: job.profileId || tab.profileID,
        profileName: profileNames.get(job.profileId || tab.profileID),
        jobID: job.jobId,
        startedAt: job.startedAt,
        endedAt: job.endedAt,
        error: job.error?.message,
        resultSetCount: job.resultSets?.length ?? 0,
        active: tab.id === activeWorkspaceTabID && !tab.activeResultTabID,
      });
    }

    tab.resultTabs.forEach((resultTab) => {
      const job = resultTab.job;
      if (!job) {
        return;
      }
      jobs.push({
        id: `query-result:${job.jobId}`,
        label: `${tabDisplayTitle(tab)} / ${resultTab.title}`,
        status: job.status,
        database: job.database || resultTab.database,
        profileID: job.profileId || resultTab.profileID || tab.profileID,
        profileName: profileNames.get(job.profileId || resultTab.profileID || tab.profileID),
        jobID: job.jobId,
        startedAt: job.startedAt,
        endedAt: job.endedAt,
        error: job.error?.message,
        resultSetCount: job.resultSets?.length ?? 0,
        active: tab.id === activeWorkspaceTabID && tab.activeResultTabID === resultTab.id,
      });
    });

    return jobs;
  });

  const dataJobs = objectTabs.flatMap((tab) => {
    const job = tab.dataJob;
    if (!job) {
      return [];
    }
    return [{
      id: `object:${job.jobId}`,
      label: `Data: ${qualifiedObjectLabel(tab.node)}`,
      status: job.status,
      database: job.database,
      profileID: job.profileId || tab.node.profileID,
      profileName: profileNames.get(job.profileId || tab.node.profileID),
      jobID: job.jobId,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      error: job.error?.message,
      resultSetCount: job.resultSets?.length ?? 0,
      active: tab.id === activeWorkspaceTabID,
    }];
  });

  return [...queryJobs, ...dataJobs];
}

/** The most recently started job (the list is in tab order, not time order). */
function latestJob(jobs: JobStatusItem[]) {
  return jobs.reduce<JobStatusItem | null>(
    (latest, job) => (!latest || (job.startedAt ?? 0) > (latest.startedAt ?? 0) ? job : latest),
    null,
  );
}

const statusWords: Record<string, string> = {
  succeeded: 'succeeded',
  failed: 'failed',
  canceled: 'canceled',
  queued: 'queued',
  running: 'running',
};

/** e.g. "Query 2: succeeded in 12 ms at 16:12:18". */
function jobSummary(job: JobStatusItem) {
  const duration = formatDuration(job.startedAt, job.endedAt);
  const time = job.endedAt ? formatJobTime(job.endedAt) : '';
  return [
    `${job.label}: ${statusWords[job.status] ?? job.status}`,
    duration ? `in ${duration}` : '',
    time ? `at ${time}` : '',
  ].filter(Boolean).join(' ');
}

function formatJobTime(value?: number) {
  if (!value) {
    return 'Not set';
  }

  const milliseconds = value < 1000000000000 ? value * 1000 : value;
  return new Date(milliseconds).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function qualifiedObjectLabel(node: ExplorerTreeNode) {
  return node.schema ? `${node.schema}.${node.objectName ?? node.label}` : node.objectName ?? node.label;
}
