// Injected before the frontend loads (Playwright addInitScript).
// Replaces the Wails Go bindings (window.go.api.*) and runtime (window.runtime)
// so the real React frontend runs in a plain browser against fake data.
// Any binding without a handler resolves to null and logs "stub missing <API> <fn>"
// as a console warning - add a handler below when a flow needs it.
(() => {
  const listeners = {};
  const emit = (name, payload) => (listeners[name] || []).forEach((cb) => cb(payload));

  const profile = {
    id: 'stub', name: 'Stub DB', kind: 'postgres', host: '127.0.0.1', port: 5432,
    user: 'postgres', database: 'postgres', sslMode: 'disable', options: {},
    environment: window.__STUB_ENVIRONMENT || 'dev',
  };

  // Column categories the frontend understands: number | bool | datetime | anything else = string.
  const col = (name, category, dbTypeName) => ({
    name, nullable: true, type: { dbTypeName, category, isArray: false, nullable: true },
  });
  const schema = {
    columns: [
      col('id', 'number', 'int4'),
      col('name', 'string', 'text'),
      col('balance', 'number', 'numeric'),
      col('created_at', 'datetime', 'timestamptz'),
      col('active', 'bool', 'bool'),
      col('notes', 'string', 'text'),
    ],
  };
  const ROW_COUNT = window.__STUB_ROW_COUNT || 500;
  const day = 86400000;
  const base = Date.UTC(2026, 0, 1);
  const rows = Array.from({ length: ROW_COUNT }, (_, i) => {
    const id = i + 1;
    return [
      id,
      `Customer ${id}`,
      ((id * 7919) % 1000000 / 100).toFixed(2), // numerics arrive as strings from the Go side
      new Date(base - id * day).toISOString().slice(0, 19),
      id % 3 === 0,
      id % 7 === 0 ? null : `note ${(id * 2654435761 >>> 0).toString(16)}`,
    ];
  });

  let jobSeq = 0;
  const handlers = {
    ConnectionAPI: {
      ListProfiles: () => [profile],
      GetProfile: () => profile,
      TestConnection: () => ({ ok: true, message: 'ok' }),
      TestConnectionProfile: () => ({ ok: true, message: 'ok' }),
    },
    HistoryAPI: {
      AddHistory: (entry) => ({ ...entry, id: `h_${Date.now()}` }),
      ListHistory: () => [],
      DeleteHistory: () => null,
      ClearHistory: () => null,
    },
    ExplorerAPI: {
      ListDatabases: () => [{ name: 'postgres' }],
      ServerInfo: () => ({ version: 'PostgreSQL 16.4', user: 'postgres' }),
      ListSchemas: () => [{ name: 'public' }],
      ListSchemaObjects: () => [],
      GetForeignKeyLinks: () => [],
    },
    SnippetAPI: {
      ListSnippets: () => [],
      SaveSnippet: (snippet) => snippet,
      DeleteSnippet: () => null,
    },
    ScriptAPI: {
      // window.__STUB_WORKSPACE_FAILURES: how many LoadWorkspace calls fail
      // first, as when the backend is still starting. window.__stubSaves
      // counts the saves, to check that a failed load never saves.
      LoadWorkspace: () => {
        window.__stubLoads = (window.__stubLoads || 0) + 1;
        if (window.__stubLoads <= (window.__STUB_WORKSPACE_FAILURES || 0)) {
          throw new Error('backend not ready');
        }
        if (window.__STUB_WORKSPACE_EMPTY) {
          // A first start: the backend sends no tabs at all (null).
          return { tabs: null, activeTabId: '' };
        }
        return {
          tabs: [{ id: 'query_1', title: 'Saved tab', sql: 'select 42', savedSql: 'select 42', profileId: 'stub', database: 'postgres' }],
          activeTabId: 'query_1',
        };
      },
      SaveWorkspace: () => {
        window.__stubSaves = (window.__stubSaves || 0) + 1;
        return null;
      },
      SaveScript: (req) => ({ path: req.path || '/tmp/stub-query.sql', title: req.title || 'Query 1' }),
    },
    QueryAPI: {
      // Real backend: RunQuery returns immediately, then the Go side emits
      // job:started -> job:resultset -> job:completed events (see job_events.go).
      // The summary status must be 'succeeded' (not 'completed') or the
      // frontend never fetches rows.
      RunQuery: (req) => {
        const jobId = `job${++jobSeq}`;
        const rs = {
          resultSetId: 'rs1', statementIndex: 0, commandTag: `SELECT ${rows.length}`,
          rowsAffected: 0, rowCountKnown: true, rowCount: rows.length,
        };
        const summary = {
          jobId, profileId: req.profileId, database: req.database,
          startedAt: Date.now(), endedAt: 0, resultSets: [],
        };
        setTimeout(() => {
          emit('job:started', { ...summary, status: 'running' });
          emit('job:resultset', { summary: { ...summary, status: 'running', resultSets: [rs] }, schema });
          emit('job:completed', { ...summary, status: 'succeeded', endedAt: Date.now(), resultSets: [rs] });
        }, 50);
        return { jobId, sessionId: 'stub-session', backendPid: 1 };
      },
      // No safety checks in the stub: every query runs straight away.
      CheckRun: (req) => ({
        environment: 'dev', readOnly: req.readOnly, blockedByReadOnly: false,
        requiresConfirmation: false, statements: [],
      }),
      GetResultSchema: () => schema,
      GetRows: (_profileID, req) => {
        const slice = rows.slice(req.start, req.start + req.count);
        return {
          start: req.start, rows: slice, rowKeys: slice.map((r) => `r${r[0]}`),
          rowCountKnown: true, rowCount: rows.length,
        };
      },
      GetJob: () => null,
      CancelJob: () => null,
      DisposeJob: () => null,
      RollbackAllTransactions: () => null,
    },
  };

  const namespace = (api) => new Proxy({}, {
    get: (_, fn) => async (...args) => {
      const handler = handlers[api]?.[fn];
      if (!handler) console.warn('stub missing', api, String(fn));
      return handler ? handler(...args) : null;
    },
  });
  window.go = {
    api: Object.fromEntries(Object.keys(handlers).map((api) => [api, namespace(api)])),
  };
  window.runtime = new Proxy({
    EventsOnMultiple: (name, cb) => {
      (listeners[name] ||= []).push(cb);
      return () => { listeners[name] = listeners[name].filter((x) => x !== cb); };
    },
    EventsEmit: (name, ...data) => emit(name, ...data),
    WindowIsMaximised: async () => false,
  }, { get: (target, key) => target[key] ?? (() => Promise.resolve(null)) });
})();
