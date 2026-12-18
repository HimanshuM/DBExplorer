# DBExplorer product vision

DBExplorer today is a desktop database explorer and SQL script runner. It's built with Wails (a Go backend and a React frontend) and currently supports PostgreSQL. This document describes where it should go beyond that.

It doesn't cover the basic explorer features that are still missing. Those are tracked separately and are worth doing regardless.

## The core idea

What makes a database tool smart isn't adding a chat box. It's how much the tool understands about the user's databases, and how safely it can act on that.

A generic AI chat tool only sees one prompt at a time. DBExplorer holds the live connection, the schema, Postgres's statistics, the query history, and whatever notes the user adds over time. That accumulated knowledge is the advantage, and every feature below either builds it up or uses it.

The current code already provides a useful base:

- **Query jobs:** queries run as jobs that can be cancelled, track their Postgres session, and report progress through events.
- **Scripts:** a script workspace saves the user's queries.
- **Connections:** connection profiles can be grouped into folders, for example "Dev DBs".
- **Explorer:** a schema tree lists databases, schemas and objects, and shows details for each object.

## Directions

### 1. Learn what the database means

This layer captures what the data means. Every other smart feature draws on it.

- **Infer relationships with no foreign keys.** Many real databases don't declare them. Infer them from naming conventions (`customer_id` → `customers.id`) and from overlapping values.
- **Tag columns** as personal data, enum-like, money or other units, soft-delete flags, and so on. Derive the tags from Postgres's own statistics (`pg_stats`) plus a small sample of rows.
- **Keep a data dictionary.** It should persist in the workspace, and users should be able to edit and correct it.

This is hard for a generic tool to copy, because it builds up over time.

### 2. An assistant grounded in that knowledge

- **Write and fix queries.** Turn plain-English questions into SQL, explain an existing query, and fix a failing query using the actual error and schema.
- **Diagnose slow queries.** For "why is this slow?", run `EXPLAIN`, read the plan, and suggest concrete fixes.
- **Guardrails from day one:**
  - read-only transactions by default
  - an `EXPLAIN` cost check before running
  - row limits
  - no write runs without the user seeing it first

### 3. A safety net for writes and production

- **Dry runs.** Run an `UPDATE` or `DELETE` inside a transaction that is always rolled back. Report how many rows it would affect and show a before/after preview.
- **Environment tags.** Mark each connection as dev, staging or prod.
  - Prod connections are read-only by default and show a clear visual warning.
  - Writes against prod need explicit confirmation.

This is cheap to build, useful immediately, and it's where a smart tool earns the user's trust.

### 4. Comparing databases

- **Schema diff:** compare two connections (for example Dev1 and Dev2) and generate a migration script from the difference.
- **Data diff:** compare reference and configuration tables.
- **Drift alerts:** for example, "Dev2 is missing 3 indexes that Dev1 has."

### 5. A performance copilot

- **Query plans:** show them visually, and compare two plans side by side.
- **Index suggestions:** test them as hypothetical indexes using the `hypopg` extension, so nothing is built until the user decides.
- **Slow-query digest:** summarize the slowest queries from `pg_stat_statements`.
- **Locks:** show a live view of locks and blocked sessions. The job engine already knows each session's Postgres process ID.

### 6. Exploring without writing SQL

- **Foreign-key links:** clicking a foreign-key cell in the results grid opens the related row.
- **Entity view:** pick one record, such as a customer, and see every related row across all tables, using the relationships from direction 1.
- **Analysis:** turn results into charts and pivot tables, and keep notebooks that mix SQL, notes and charts.

### 7. A safe gateway for AI agents

Make DBExplorer's connections available to AI agents (for example Claude Code) through an MCP server. The gateway would provide:

- policies per connection and environment
- read-only enforcement
- an audit log of everything an agent ran
- redaction of personal data in what agents see

This changes what the product is: from "a database client" to "the trusted way AI touches your databases." It's the most distinctive direction and the long-term strategic bet.

## Order of work

1. **Prerequisite: store passwords securely.** Connection passwords are currently stored in plain text in `profiles.json`. Move them to the OS keyring before any feature that sends context to a language model.
2. **Directions 1 and 3.** These are the foundation, and they're useful even without AI.
3. **Direction 2.** This is where the earlier work pays off: an assistant built on that knowledge will be noticeably better than generic AI SQL tools.
4. **Directions 4, 5 and 6.** Pick these up based on what's needed day to day. Comparing Dev1 and Dev2 is already a real use case.
5. **Direction 7.** Keep it in view from the start: the work on directions 1 and 3 should be designed so it can later be exposed to agents.
