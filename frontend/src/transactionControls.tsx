import { Check, GitCommitHorizontal, LoaderCircle, TriangleAlert, Undo2 } from 'lucide-react';
import { Dialog } from './components/Dialog';
import type { OpenTransaction } from './types';

/**
 * The toolbar's transaction controls: the Auto-commit / Manual commit switch and,
 * in manual mode, Commit and Rollback.
 */
export function TransactionControls({
  manualCommit,
  transaction,
  running,
  ending,
  onToggleManualCommit,
  onEnd,
}: {
  manualCommit: boolean;
  transaction: OpenTransaction | undefined;
  /** A query is running in the tab: Commit and Rollback wait for it. */
  running: boolean;
  ending: boolean;
  onToggleManualCommit: () => void;
  onEnd: (commit: boolean) => void;
}) {
  const failed = transaction?.state === 'failed';
  const busyReason = running ? 'Wait for the running query to finish, or cancel it.' : '';
  return (
    <div className="transaction-controls" role="group" aria-label="Transaction">
      <button
        type="button"
        className={`transaction-mode${manualCommit ? ' manual' : ''}`}
        aria-pressed={manualCommit}
        disabled={Boolean(transaction)}
        onClick={onToggleManualCommit}
        title={transaction
          ? 'Commit or roll back the open transaction before switching to auto-commit.'
          : manualCommit
            ? 'Manual commit: runs share one transaction until you Commit or Roll back. Click for auto-commit.'
            : 'Auto-commit: each run commits on its own. Click to switch to manual commit.'}
      >
        <GitCommitHorizontal size={14} strokeWidth={2} />
        <span>{manualCommit ? 'Manual commit' : 'Auto-commit'}</span>
      </button>
      {manualCommit ? (
        <>
          <button
            type="button"
            className="transaction-commit"
            disabled={!transaction || failed || running || ending}
            onClick={() => onEnd(true)}
            title={busyReason || (failed
              ? 'A statement failed, so the transaction can only be rolled back.'
              : transaction ? 'Commit the open transaction' : 'No transaction is open: the next run begins one.')}
          >
            {ending ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : <Check size={14} strokeWidth={2} />}
            <span>Commit</span>
          </button>
          <button
            type="button"
            className="transaction-rollback"
            disabled={!transaction || running || ending}
            onClick={() => onEnd(false)}
            title={busyReason || (transaction ? 'Roll back the open transaction' : 'No transaction is open.')}
          >
            <Undo2 size={14} strokeWidth={2} />
            <span>Rollback</span>
          </button>
        </>
      ) : null}
    </div>
  );
}

/** The status bar's marker for the active tab's open transaction. */
export function TransactionMarker({ transaction, others }: { transaction: OpenTransaction | undefined; others: number }) {
  if (!transaction && others === 0) {
    return null;
  }
  if (!transaction) {
    return (
      <span className="transaction-marker other" title="Other tabs have open transactions; their locks and changes stay until they commit or roll back.">
        {others === 1 ? '1 open transaction in another tab' : `${others} open transactions in other tabs`}
      </span>
    );
  }
  const failed = transaction.state === 'failed';
  return (
    <span
      className={`transaction-marker${failed ? ' failed' : ''}`}
      title={failed
        ? 'A statement failed inside the transaction. Roll it back to continue.'
        : `Open since ${new Date(transaction.startedAt).toLocaleTimeString()}. Its changes are visible only in this tab until you commit.`}
    >
      {failed ? <TriangleAlert size={12} strokeWidth={2} /> : <span className="transaction-marker-dot" />}
      {failed ? 'Transaction failed: roll back' : `Transaction open · ${transaction.runs} ${transaction.runs === 1 ? 'run' : 'runs'}`}
      {others > 0 ? ` (+${others} in other tabs)` : ''}
    </span>
  );
}

/** Asked when a tab with an open transaction is closed. */
export function CloseTransactionDialog({
  title,
  transaction,
  ending,
  onCancel,
  onEnd,
}: {
  title: string;
  transaction: OpenTransaction;
  ending: boolean;
  onCancel: () => void;
  onEnd: (commit: boolean) => void;
}) {
  const failed = transaction.state === 'failed';
  return (
    <Dialog
      title="Close a tab with an open transaction?"
      icon={<TriangleAlert size={18} strokeWidth={2} />}
      role="alertdialog"
      onClose={onCancel}
      initialFocus=".dialog-footer button:last-child"
      footer={
        <>
          <button type="button" onClick={onCancel} disabled={ending}>Cancel</button>
          <button type="button" className="danger" onClick={() => onEnd(false)} disabled={ending}>Roll back and close</button>
          {!failed && (
            <button type="button" className="primary" onClick={() => onEnd(true)} disabled={ending}>Commit and close</button>
          )}
        </>
      }
    >
      <p className="dialog-text">
        {title} has a {failed ? 'failed' : 'open'} transaction ({transaction.runs} {transaction.runs === 1 ? 'run' : 'runs'}).
        {failed ? ' It can only be rolled back.' : ' Commit it to keep its changes, or roll it back to discard them.'}
      </p>
    </Dialog>
  );
}
