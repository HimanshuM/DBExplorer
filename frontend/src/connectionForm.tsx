import { CircleAlert, CircleCheck, FolderOpen, KeyRound, LoaderCircle } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { ChooseFile } from '../wailsjs/go/api/ScriptAPI';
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
  sslRootCert: '',
  sslCert: '',
  sslKey: '',
  sshEnabled: false,
  sshHost: '',
  sshPort: '22',
  sshUser: '',
  sshAuth: 'password',
  sshKeyPath: '',
  sshHostKey: '',
  sshSecret: '',
  clearSshSecret: false,
};

const sshAuthOptions = [
  { value: 'password', label: 'Password' },
  { value: 'key', label: 'Private key' },
  { value: 'agent', label: 'SSH agent' },
];

/** The fingerprint in a failed test's "host key is not trusted yet / has CHANGED" message. */
export function untrustedHostKey(message: string) {
  const match = /SSH host key of .* (?:is not trusted yet: |has CHANGED \(now )(SHA256:[A-Za-z0-9+/=]+)/.exec(message);
  return match ? { fingerprint: match[1], changed: message.includes('CHANGED') } : null;
}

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
  const hostKey = testResult && !testResult.ok ? untrustedHostKey(testResult.message) : null;

  async function browse(field: 'sslRootCert' | 'sslCert' | 'sslKey' | 'sshKeyPath', title: string) {
    const path = await ChooseFile(title).catch(() => '');
    if (path) {
      onChange(field, path);
    }
  }

  const fileField = (field: 'sslRootCert' | 'sslCert' | 'sslKey' | 'sshKeyPath', label: string, placeholder: string) => (
    <label className="span-2">
      <span>{label}</span>
      <span className="file-field">
        <input value={form[field]} placeholder={placeholder} onChange={(event) => onChange(field, event.target.value)} disabled={busy} spellCheck={false} />
        <button type="button" onClick={() => void browse(field, label)} disabled={busy} aria-label={`Browse for the ${label.toLowerCase()}`} title="Browse…">
          <FolderOpen size={14} strokeWidth={2} />
        </button>
      </span>
    </label>
  );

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
            {hostKey ? (
              <button
                type="button"
                className={`link-button trust-host-key${hostKey.changed ? ' danger' : ''}`}
                onClick={() => onChange('sshHostKey', hostKey.fingerprint)}
                title={`Trust ${hostKey.fingerprint} for this connection, then test again`}
              >
                <KeyRound size={13} strokeWidth={2} /> {hostKey.changed ? 'Trust the new key' : 'Trust this host key'}
              </button>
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
        {form.sslMode !== 'disable' ? (
          <fieldset className="form-section span-2">
            <legend>SSL certificates (optional)</legend>
            {fileField('sslRootCert', 'CA certificate', 'Checks the server (verify-ca, verify-full)')}
            {fileField('sslCert', 'Client certificate', 'For servers that ask for one')}
            {fileField('sslKey', 'Client key', 'The client certificate’s key')}
          </fieldset>
        ) : null}
        <label className="form-check span-2">
          <input type="checkbox" checked={form.sshEnabled} onChange={(event) => onChange('sshEnabled', event.target.checked)} disabled={busy} />
          Connect through an SSH tunnel
        </label>
        {form.sshEnabled ? (
          <fieldset className="form-section span-2">
            <legend>SSH tunnel</legend>
            <p className="form-hint span-2">Host and port above are then as the SSH server sees them, often localhost.</p>
            <div className="form-row span-2">
              <label>
                <span>SSH host</span>
                <input value={form.sshHost} onChange={(event) => onChange('sshHost', event.target.value)} disabled={busy} />
              </label>
              <label>
                <span>Port</span>
                <input inputMode="numeric" value={form.sshPort} onChange={(event) => onChange('sshPort', event.target.value)} disabled={busy} />
              </label>
            </div>
            <label>
              <span>SSH user</span>
              <input value={form.sshUser} autoComplete="off" onChange={(event) => onChange('sshUser', event.target.value)} disabled={busy} />
            </label>
            <div className="form-field">
              <span id="connection-ssh-auth-label">Authentication</span>
              <Select
                labelledBy="connection-ssh-auth-label"
                options={sshAuthOptions}
                value={form.sshAuth}
                disabled={busy}
                ariaLabel="SSH authentication"
                className="form-select-menu"
                onChange={(value) => onChange('sshAuth', value as ProfileFormState['sshAuth'])}
              />
            </div>
            {form.sshAuth === 'key' ? fileField('sshKeyPath', 'Private key file', '~/.ssh/id_ed25519') : null}
            {form.sshAuth !== 'agent' ? (
              <div className="password-field span-2">
                <label>
                  <span>{form.sshAuth === 'key' ? 'Key passphrase' : 'SSH password'}</span>
                  <input
                    type="password"
                    value={form.clearSshSecret ? '' : form.sshSecret}
                    placeholder={form.clearSshSecret
                      ? 'It will be removed'
                      : editing ? 'Leave blank to keep the saved one' : form.sshAuth === 'key' ? 'Only if the key has one' : undefined}
                    autoComplete="new-password"
                    onChange={(event) => onChange('sshSecret', event.target.value)}
                    disabled={busy || form.clearSshSecret}
                  />
                </label>
                {editing ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      onChange('clearSshSecret', !form.clearSshSecret);
                      onChange('sshSecret', '');
                    }}
                    disabled={busy}
                  >
                    {form.clearSshSecret ? 'Keep the saved one' : `Remove the saved ${form.sshAuth === 'key' ? 'passphrase' : 'password'}`}
                  </button>
                ) : null}
              </div>
            ) : null}
            <label className="span-2">
              <span>Host key fingerprint</span>
              <input
                value={form.sshHostKey}
                placeholder="Empty: checked against ~/.ssh/known_hosts"
                spellCheck={false}
                onChange={(event) => onChange('sshHostKey', event.target.value.trim())}
                disabled={busy}
              />
            </label>
          </fieldset>
        ) : null}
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
  const sshPort = Number.parseInt(form.sshPort || '22', 10);
  if (form.sshEnabled) {
    if (!form.sshHost.trim() || !form.sshUser.trim()) {
      throw new Error('The SSH tunnel needs a host and a user.');
    }
    if (!Number.isInteger(sshPort) || sshPort <= 0 || sshPort > 65535) {
      throw new Error('The SSH port must be a valid TCP port.');
    }
    if (form.sshAuth === 'key' && !form.sshKeyPath.trim()) {
      throw new Error('Choose the private key file for the SSH tunnel.');
    }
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
    ssl: form.sslMode === 'disable' ? {} : {
      rootCert: form.sslRootCert.trim(),
      cert: form.sslCert.trim(),
      key: form.sslKey.trim(),
    },
    // Kept when switched off, so turning the tunnel back on restores it.
    ssh: {
      enabled: form.sshEnabled,
      host: form.sshHost.trim(),
      port: form.sshHost.trim() ? sshPort : 0,
      user: form.sshUser.trim(),
      auth: form.sshHost.trim() ? form.sshAuth : '',
      keyPath: form.sshAuth === 'key' ? form.sshKeyPath.trim() : '',
      hostKey: form.sshHostKey.trim(),
    },
  });
}

function passwordPlaceholder(form: ProfileFormState) {
  if (form.clearPassword) {
    return 'The saved password will be removed';
  }
  return form.id ? 'Leave blank to keep the saved password' : undefined;
}

function profileOptions(form: ProfileFormState): Record<string, string> {
  const options: Record<string, string> = {};
  if (form.clearPassword) {
    options.clearPassword = 'true';
  } else if (form.password) {
    options.password = form.password;
  }
  if (form.clearSshSecret) {
    options.clearSshSecret = 'true';
  } else if (form.sshSecret) {
    options.sshSecret = form.sshSecret;
  }
  return options;
}

function createProfileID() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `conn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
