import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { Dialog } from './components/Dialog';
import { Select } from './components/Select';
import { ErrorMessage, describeConnectionError } from './connectionErrors';
import { type ProfileFormState } from './types';
import { environmentOptions, type Environment } from './environment';

export const defaultProfileForm: ProfileFormState = {
  id: '',
  name: '',
  folder: '',
  host: 'localhost',
  port: '5432',
  user: 'postgres',
  password: '',
  clearPassword: false,
  database: 'postgres',
  sslMode: 'disable',
  environment: 'dev',
};

export type ConnectionTestState = { ok: boolean; message: string } | null;

const sslModeOptions = [
  { value: 'disable', label: 'disable' },
  { value: 'prefer', label: 'prefer' },
  { value: 'require', label: 'require' },
  { value: 'verify-ca', label: 'verify-ca' },
  { value: 'verify-full', label: 'verify-full' },
];

export function ConnectionDialog({
  form,
  folders,
  saving,
  testing,
  testResult,
  error,
  onChange,
  onSave,
  onTest,
  onClose,
}: {
  form: ProfileFormState;
  /** Existing folder names, offered as suggestions. */
  folders: string[];
  saving: boolean;
  testing: boolean;
  testResult: ConnectionTestState;
  error: string;
  onChange: <K extends keyof ProfileFormState>(field: K, value: ProfileFormState[K]) => void;
  onSave: () => void;
  onTest: () => void;
  onClose: () => void;
}) {
  const busy = saving || testing;
  const editing = Boolean(form.id);

  return (
    <Dialog
      title={editing ? 'Edit connection' : 'New connection'}
      className="connection-dialog"
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      initialFocus="input[name=name]"
      footer={
        <>
          <div className="dialog-footer-status" aria-live="polite">
            {testing ? (
              <span className="test-status">
                <LoaderCircle size={14} strokeWidth={2} className="spin" /> Testing connection…
              </span>
            ) : testResult ? (
              <span className={`test-status ${testResult.ok ? 'ok' : 'failed'}`} title={testResult.ok ? undefined : testResult.message}>
                {testResult.ok ? <CircleCheck size={14} strokeWidth={2} /> : <CircleAlert size={14} strokeWidth={2} />}
                {testResult.ok ? 'Connection works' : describeConnectionError(testResult.message) ?? testResult.message}
              </span>
            ) : null}
          </div>
          <button type="button" onClick={onTest} disabled={busy}>
            Test connection
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="connection-form" className="primary" disabled={busy}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form
        id="connection-form"
        className="connection-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) {
            onSave();
          }
        }}
      >
        <label className="span-2">
          <span>Name</span>
          <input
            name="name"
            value={form.name}
            onChange={(event) => onChange('name', event.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          <span>Folder</span>
          <input
            value={form.folder}
            list="connection-folders"
            placeholder="None"
            onChange={(event) => onChange('folder', event.target.value)}
            disabled={busy}
          />
          <datalist id="connection-folders">
            {folders.map((folder) => (
              <option key={folder} value={folder} />
            ))}
          </datalist>
        </label>
        <div className="form-field">
          <span id="connection-environment-label">Environment</span>
          <Select
            labelledBy="connection-environment-label"
            options={environmentOptions}
            value={form.environment}
            disabled={busy}
            ariaLabel="Environments"
            className="form-select-menu"
            onChange={(value) => onChange('environment', value as Environment)}
          />
        </div>
        <div className="form-row span-2">
          <label>
            <span>Host</span>
            <input
              value={form.host}
              onChange={(event) => onChange('host', event.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            <span>Port</span>
            <input
              inputMode="numeric"
              value={form.port}
              onChange={(event) => onChange('port', event.target.value)}
              disabled={busy}
            />
          </label>
        </div>
        <label>
          <span>User</span>
          <input
            value={form.user}
            autoComplete="off"
            onChange={(event) => onChange('user', event.target.value)}
            disabled={busy}
          />
        </label>
        <div className="password-field">
          <label>
            <span>Password</span>
            <input
              type="password"
              value={form.clearPassword ? '' : form.password}
              placeholder={passwordPlaceholder(form)}
              autoComplete="new-password"
              onChange={(event) => onChange('password', event.target.value)}
              disabled={busy || form.clearPassword}
            />
          </label>
          {editing ? (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                onChange('clearPassword', !form.clearPassword);
                onChange('password', '');
              }}
              disabled={busy}
            >
              {form.clearPassword ? 'Keep the saved password' : 'Remove the saved password'}
            </button>
          ) : null}
        </div>
        <label>
          <span>Database</span>
          <input
            value={form.database}
            onChange={(event) => onChange('database', event.target.value)}
            disabled={busy}
          />
        </label>
        <div className="form-field">
          <span id="connection-ssl-label">SSL mode</span>
          <Select
            labelledBy="connection-ssl-label"
            options={sslModeOptions}
            value={form.sslMode}
            disabled={busy}
            ariaLabel="SSL modes"
            className="form-select-menu"
            onChange={(value) => onChange('sslMode', value)}
          />
        </div>
        {error ? <ErrorMessage message={error} className="message error span-2" /> : null}
      </form>
    </Dialog>
  );
}

export function buildProfile(form: ProfileFormState) {
  const id = form.id.trim() || createProfileID();
  const port = Number.parseInt(form.port, 10);

  if (!form.name.trim()) {
    throw new Error('Connection name is required.');
  }
  if (!form.host.trim()) {
    throw new Error('Host is required.');
  }
  if (!form.user.trim()) {
    throw new Error('User is required.');
  }
  if (!form.database.trim()) {
    throw new Error('Database is required.');
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('Port must be a valid TCP port.');
  }

  return domain.ConnProfile.createFrom({
    id,
    name: form.name.trim(),
    folder: form.folder.trim(),
    kind: 'postgres',
    host: form.host.trim(),
    port,
    user: form.user.trim(),
    database: form.database.trim(),
    sslMode: form.sslMode,
    environment: form.environment,
    options: profileOptions(form),
  });
}

function passwordPlaceholder(form: ProfileFormState) {
  if (form.clearPassword) {
    return 'The saved password will be removed';
  }
  return form.id ? 'Leave blank to keep the saved password' : undefined;
}

function profileOptions(form: ProfileFormState): Record<string, string> {
  if (form.clearPassword) {
    return { clearPassword: 'true' };
  }
  return form.password ? { password: form.password } : {};
}

function createProfileID() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `conn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
