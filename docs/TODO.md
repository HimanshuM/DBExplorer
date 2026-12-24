# TODO

Everyday usability features that are still missing. The bigger, longer-term directions are in [product-vision.md](product-vision.md).

## Highest value

- [x] **Edit table data in the results grid.** A table's Data section, when the table has a primary key or unique NOT NULL index: edit cells, Set to NULL, add, delete and revert rows (right-click), with a pending-changes bar for Review SQL / Discard / Apply. Apply is checked and confirmed like any write, runs in one transaction, and rolls everything back if a row changed since it was loaded.
- [x] **Explicit transaction mode.** The toolbar's Auto-commit / Manual commit switch, per tab. In manual mode runs share one transaction, held on its own session, until Commit or Rollback. The status bar shows it while open; closing the tab asks; a page reload rolls back what it can no longer reach.
- [x] **Explain / Explain Analyze from the editor.** Ctrl+E and Ctrl+Shift+E show a tree of the plan: each node's cost or time and rows, its own share, the slowest node marked, and warnings on big sequential scans and bad row estimates. Explain Analyze runs inside a transaction that is rolled back. First step towards direction 5 in the vision doc.
- [x] **Generate SQL from the tree.** Right-click a table or view → Generate SQL: SELECT with every column, INSERT, UPDATE and DELETE templates with `:name` parameters, and the CREATE statement. Each opens in a new tab.

## Cheap wins

- [x] **Copy from the grid in different shapes:** CSV or TSV, Markdown, JSON, an `IN (...)` list, or INSERT statements for the selected rows. Right-click the grid → "Copy … as".
- [x] **A detail view for one cell or row:** a side panel for long text, pretty-printed JSON and JSONB, and arrays. Ctrl+I or right-click → "Show value".
- [x] **Query parameters:** when the SQL contains `:name` or `$1`, ask for the values before running and remember them per script.
- [x] **Snippets / saved queries** with names and tags, separate from scripts. Right pane → Snippets; "Save as Snippet…" in the editor menu, the command palette and history.
- [x] **Rerun a history entry against another connection.** The ⇄ button on a history entry.
- [x] **Multiple statements in one run:** one result tab per statement, with a "stop on error" or "continue" choice. Ctrl+Shift+Enter runs the whole script.
- [x] **Find in results** (Ctrl+F within the grid), and showing how many rows the quick filter matched, e.g. "23 of 1,000". Search options → "Highlight matches" finds instead of filtering.

## Somewhat larger

- [x] **Activity view:** right-click a connection or database → Show activity. Live sessions (refreshed every 2 s) with who waits on whom, long open transactions flagged, Cancel query and Terminate (confirmed), and a Locks view.
- [x] **Import CSV into a table:** right-click a table (or the Data view's import button) → Import CSV…. Delimiter detection, header matching by name, a preview, a dry run that loads every row and rolls back, and an all-or-nothing import that names the file line of a bad row.
- [x] **SSH tunnels and SSL/TLS settings on connections.** SSL CA, client certificate and key files; an SSH tunnel with password, private key (and passphrase) or agent login, its secret in the keyring, and host keys checked against a pinned fingerprint or `~/.ssh/known_hosts`. A failed test offers to trust an unknown key.
- [x] **Restore the session on restart:** object and Activity tabs (with their section and data filter) and the tab in front come back; each script keeps its cursor and scroll; a script's last run shows with Run again. Nothing runs on its own, and restored tabs load only when shown.

## Next

- [x] **Loose ends from the last round:** SSH passwords and passphrases in the profile file move to the keyring on startup, like database passwords; an SSH tunnel closes two minutes after its last connection, so changed or deleted connections don't leave tunnels open; the Activity view names locked tables in every database, not just the one it is connected to.
- [x] **Dry run on demand, with before and after.** Ctrl+Shift+D (or the editor's right-click menu, or the command palette) runs the writes at the cursor in a transaction that is rolled back, on any connection, and shows the rows they would change, with Run to go ahead. An UPDATE on a table with a key shows each changed value as old → new, in the dry run and in the Prod confirmation alike.
- [x] **Follow foreign keys from the grid.** A small link icon at the right edge of a foreign-key cell (dim until the row is hovered; none on NULL) opens the referenced table on its Data view, filtered to that row, so clicking the cell itself still selects and edits it. Composite keys work when all their columns are in the result. Also "Open referenced row in …" in the grid's right-click menu, for the keyboard. Works in query results and in a table's Data view.
- [x] **The rows that point to a row:** right-click a row → "Show referencing rows" (a submenu when several tables point here) opens the referencing table's Data view filtered to the rows pointing at it, e.g. a customer's orders. Works for composite and self-referencing keys; a foreign key into a partitioned table is listed once.
- [x] **Schema diff between two connections**, e.g. Dev1 and Dev2: right-click a connection or database → Compare schema with… (or the command palette). Compares schemas, enum types, sequences, tables (partitioned too), columns, constraints, indexes, views and materialized views, lists what is only in the source, only in the target or different, and writes a script, in one transaction, that makes the target match. Statements that lose data are commented out unless asked for; ones that may fail say why. Nothing runs from the diff: Open in editor puts the script in a query tab on the target, where the usual checks apply. Direction 4 in the vision doc.
- [x] **Schema diff, next:** functions and procedures, triggers, domains and composite types, privileges (GRANT/REVOKE, leaving out owners' own) and comments are compared too. Renames are detected when an object only in each side has the same definition and no other candidate (tables, columns, sequences, constraints, indexes): the script renames it, keeping the data, with a note to check.
