/**
 * The Thread store's tables (`store.ts`): each one's definition, the migration or later addition that made it, and
 * which of what the store holds in memory a write to it can change (`heldBy`), so a statement drops only the caches
 * it can make stale.
 */

/**
 * Every table of the store, and what the store holds in memory that a write to it can change: the parent `edges`
 * (the edges, and the native sessions of their children's Threads), each Thread's record and conversations
 * (`threads`), `both`, or `neither`. A statement that writes a table goes by this (`heldBy`); a table that isn't
 * here, and a statement that can't be read, drop both, so a table or a statement added without a line here is slow,
 * never stale. `test:flush-costs` fails on a table of the schema that has no line.
 */
export const HELD_BY_TABLE = new Map<string, "edges" | "threads" | "both" | "neither">(Object.entries({
  thread_parents: "edges", native_claims: "edges", sources: "edges",
  memberships: "both", threads: "both", sessions: "both",
  journals: "threads", journal_accounts: "neither", fin_launches: "neither", session_reservations: "neither", journal_natives: "neither", placed_admissions: "neither",
  agent_answer_ops: "neither", agent_answers: "neither", agent_asks_aside: "neither", agent_cancels: "neither", agent_notice_refusals: "neither", agent_placings: "neither", agent_pull_wakes: "neither", agent_report_action_ops: "neither",
  agent_report_actions: "neither", agent_spawns: "neither", apex_mail_out: "neither", apex_messages: "neither", apexes: "neither", fin_messages: "neither", fin_pulls: "neither", app_environments: "neither", executions: "neither", fin_moves: "neither",
  limit_notices: "neither", locators: "neither", moves: "neither", operations: "neither", placement_changes: "neither", principals: "neither",
  retired_worktrees: "neither", store_meta: "neither", store_migrations: "neither", thread_environments: "neither", thread_places: "neither",
  thread_api_runs: "neither", thread_issues: "neither", thread_marks: "neither", thread_tidy: "neither", thread_purposes: "neither", thread_reports: "neither", thread_splits: "neither", thread_worktree_repositories: "neither",
  thread_worktrees: "neither", title_changes: "neither", title_exchanges: "neither", turn_waits: "neither", wait_starts: "neither",
}))

/** The tables a Session's execution is read from (`executionsOf`): its row, its Session's merges, its move. */
const EXECUTION_READS = new Set(["executions", "sessions", "moves"])

const TABLE_WRITE = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`]?([A-Za-z_]+)/i

const READ_ONLY = /^\s*(?:SELECT|PRAGMA\s+\w+\s*$|PRAGMA\s+table_info)/i

/** A statement that rewrites edges' records alone: it makes no edge and removes none. */
export function rewritesEdgeRecord(text: string): boolean {
  // An UPDATE that sets `child_thread` moves an edge to another child: that one's Sessions are read again.
  return TABLE_WRITE.exec(text)?.[1] === "thread_parents" && /^\s*UPDATE\b/i.test(text) && !/\bchild_thread\s*=/i.test(text.split(/\bWHERE\b/i)[0] ?? "")
}

/**
 * A native session claimed, or a source found, on this device: one row more for the edges' child Sessions, added to
 * what was read (`nativeAdded`) rather than the join read again.
 */
export const CLAIM_NATIVE = "INSERT INTO native_claims (device_id, harness, native_id, session_id) VALUES (?, ?, ?, ?)"
export const ADD_SOURCE = "INSERT INTO sources (device_id, harness, key, session_id, first_seen_at) VALUES (?, ?, ?, ?, ?)"

/** The tables the edges' child Sessions are read from (`childNatives`), but the edges themselves. */
const CHILD_NATIVE_READS = new Set(["native_claims", "memberships", "sources"])

/**
 * Whether a statement can change the edges' child Sessions: it writes a claim, a membership or a source, makes an edge,
 * removes one or moves it to another child, or what it writes can't be told. A Thread's or a Session's row, or an
 * edge's record rewritten, leaves them.
 */
export function changesChildNatives(text: string): boolean {
  const table = TABLE_WRITE.exec(text)?.[1]
  if (!table) return !READ_ONLY.test(text)
  if (table === "thread_parents") return !rewritesEdgeRecord(text)
  return CHILD_NATIVE_READS.has(table) || !HELD_BY_TABLE.has(table)
}

/** Whether a statement can change a Session's execution: it writes one of `EXECUTION_READS`, or what it writes can't be told. */
export function writesExecutions(text: string): boolean {
  const table = TABLE_WRITE.exec(text)?.[1]
  if (table) return EXECUTION_READS.has(table) || !HELD_BY_TABLE.has(table)
  return !READ_ONLY.test(text)
}

/** A report alone cannot answer a question or set one aside. Unknown writes still drop both views. */
export function writesAnswersOrAsides(text: string): boolean {
  const table = TABLE_WRITE.exec(text)?.[1]
  if (!table) return !READ_ONLY.test(text)
  return table === "agent_answers" || table === "agent_asks_aside" || !HELD_BY_TABLE.has(table)
}

/** The tables a device's Session publication is read from (`publication`). */
const PUBLICATION_READS = new Set(["journal_accounts", "fin_launches", "thread_parents", "threads", "journal_natives", "journals", "memberships", "locators", "sources", "native_claims", "session_reservations", "sessions", "executions"])

/** Whether a statement writes a table the Session publication is read from. */
export function writesPublication(text: string): boolean {
  return PUBLICATION_READS.has(TABLE_WRITE.exec(text)?.[1] ?? "")
}

/** What a statement of the store can change of what it holds in memory (`HELD_BY_TABLE`): everything, unless it reads or writes a table known not to. */
export function heldBy(text: string): "edges" | "threads" | "both" | "neither" {
  const table = TABLE_WRITE.exec(text)?.[1]
  if (table) return HELD_BY_TABLE.get(table) ?? "both"
  return READ_ONLY.test(text) ? "neither" : "both"
}

/** The tables of format 1, made when the store is created. */
export const SCHEMA = `
CREATE TABLE principals (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('person')), label TEXT, created_at INTEGER NOT NULL);
CREATE TABLE threads (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES principals(id),
  title TEXT, title_source TEXT CHECK (title_source IN ('user', 'frozen', 'auto')),
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  merged_into TEXT REFERENCES threads(id));
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL CHECK (origin IN ('imported', 'started', 'captured', 'fork', 'new')),
  parent_session TEXT REFERENCES sessions(id), created_at INTEGER NOT NULL, created_by TEXT NOT NULL,
  merged_into TEXT REFERENCES sessions(id));
CREATE TABLE memberships (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id), thread_id TEXT NOT NULL REFERENCES threads(id),
  position INTEGER NOT NULL, added_at INTEGER NOT NULL, added_by TEXT NOT NULL);
CREATE INDEX memberships_thread ON memberships(thread_id, position);
CREATE TABLE journals (
  conversation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
  created_at INTEGER NOT NULL, registered_at INTEGER NOT NULL);
CREATE INDEX journals_session ON journals(session_id);
CREATE TABLE sources (
  device_id TEXT NOT NULL, harness TEXT NOT NULL, key TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id), first_seen_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, harness, key));
CREATE INDEX sources_session ON sources(session_id);
CREATE TABLE locators (
  device_id TEXT NOT NULL, path TEXT NOT NULL, harness TEXT NOT NULL, native_id TEXT,
  session_id TEXT NOT NULL REFERENCES sessions(id), origin TEXT NOT NULL CHECK (origin IN ('journal', 'catalog')),
  PRIMARY KEY (device_id, path));
CREATE INDEX locators_session ON locators(session_id);
CREATE TABLE native_claims (
  device_id TEXT NOT NULL, harness TEXT NOT NULL, native_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id), PRIMARY KEY (device_id, harness, native_id));
CREATE INDEX native_claims_session ON native_claims(session_id);
CREATE TABLE operations (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, digest TEXT NOT NULL, actor TEXT NOT NULL,
  result TEXT NOT NULL, at INTEGER NOT NULL);
`

/**
 * Migration 2 (track A2): who may execute each Session, and every move of a
 * Thread between environments. Rows describe this store's view; a Session
 * minted by an older build has no row until the next open writes one.
 */
export const EXECUTION_TABLES = `
CREATE TABLE IF NOT EXISTS moves (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('device', 'cloud')), source_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('device', 'cloud')), target_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('leaving', 'cancelled', 'released', 'arrived', 'refused', 'reclaimed')),
  handoff TEXT, outcome TEXT, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS moves_thread ON moves(thread_id, phase);
CREATE TABLE IF NOT EXISTS executions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  owner_kind TEXT CHECK (owner_kind IN ('device', 'cloud')), owner_id TEXT,
  generation INTEGER NOT NULL CHECK (generation > 0),
  move_id TEXT REFERENCES moves(id), updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
  CHECK ((owner_kind IS NULL) = (owner_id IS NULL)));
CREATE INDEX IF NOT EXISTS executions_move ON executions(move_id);
CREATE TABLE IF NOT EXISTS store_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
`

/**
 * Every Session whose Thread changed, in commit order. Hosts share one store,
 * and a host that sees another's commit forgets only these Sessions'
 * placements instead of re-placing its whole catalog. Triggers write the log,
 * so a build that predates it logs its merges too once any newer build has
 * opened the store. A new Session's first membership isn't logged: nothing
 * can have cached it.
 */
export const PLACEMENT_LOG = `
CREATE TABLE IF NOT EXISTS placement_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS placement_member_moved AFTER UPDATE OF thread_id ON memberships
  WHEN OLD.thread_id IS NOT NEW.thread_id
  BEGIN INSERT INTO placement_changes (session_id) VALUES (NEW.session_id); END;
CREATE TRIGGER IF NOT EXISTS placement_member_left AFTER DELETE ON memberships
  BEGIN INSERT INTO placement_changes (session_id) VALUES (OLD.session_id); END;
CREATE TRIGGER IF NOT EXISTS placement_session_merged AFTER UPDATE OF merged_into ON sessions
  WHEN NEW.merged_into IS NOT NULL
  BEGIN INSERT INTO placement_changes (session_id) VALUES (NEW.id); END;
CREATE TRIGGER IF NOT EXISTS placement_thread_merged AFTER UPDATE OF merged_into ON threads
  WHEN NEW.merged_into IS NOT NULL
  BEGIN INSERT INTO placement_changes (session_id) SELECT session_id FROM memberships WHERE thread_id = NEW.id; END;
`

/** Log rows kept past a store open; a host further behind than this forgets everything once. */
export const PLACEMENT_LOG_KEEP = 10_000

/**
 * Worktrees Mako made for a Thread on a device. A Thread has at most one per
 * device; its Sessions run in `path` or a folder under it, and `project` is
 * the folder in the main checkout that the Thread was started from.
 */
export const WORKTREE_TABLE = `
CREATE TABLE IF NOT EXISTS thread_worktrees (
  path TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id), device_id TEXT NOT NULL,
  repo_root TEXT NOT NULL, project TEXT NOT NULL, branch TEXT NOT NULL, base TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS thread_worktrees_thread ON thread_worktrees(thread_id, device_id);
`

/**
 * For a Thread's checkout of a project folder holding several repositories,
 * whose `thread_worktrees` row is the folder mirroring the project: each
 * repository's worktree inside it. A table of its own, so the Thread keeps
 * one row there that older builds read as they always have.
 */
export const WORKTREE_REPOSITORY_TABLE = `
CREATE TABLE IF NOT EXISTS thread_worktree_repositories (
  path TEXT PRIMARY KEY, checkout TEXT NOT NULL, repo_root TEXT NOT NULL, base TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS thread_worktree_repositories_checkout ON thread_worktree_repositories(checkout);
`

/**
 * Worktrees retired from under Fins closed as finished, each as it stood (`RetiredWorktree`), until a message to its
 * Fin makes it again. A table of its own, which a build from before it never reads: such a build opens the Fin in its
 * project's folder, as it does any Fin whose worktree is gone.
 */
export const RETIRED_WORKTREE_TABLE = `
CREATE TABLE IF NOT EXISTS retired_worktrees (
  path TEXT PRIMARY KEY, thread_id TEXT NOT NULL, device_id TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL);
`

/**
 * Threads Mako started for a job of its own, such as setting up a project's
 * app. `purpose` is unchecked so a later build can add one; a build that
 * doesn't know a purpose leaves its Thread unmarked.
 */
export const PURPOSE_TABLE = `
CREATE TABLE IF NOT EXISTS thread_purposes (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), purpose TEXT NOT NULL, project TEXT NOT NULL, created_at INTEGER NOT NULL);
`

/**
 * What the person marks a Thread with (`contracts/thread-marks.ts`): its workflow status, when and by whom it was set,
 * the pull request that last set it Done (so a merge marks a Thread Done once), and Mark as unread. `status` is
 * unchecked so a later build can add one; a build that doesn't know a status shows none. Added without a number.
 */
export const MARK_TABLE = `
CREATE TABLE IF NOT EXISTS thread_tidy (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), record TEXT NOT NULL, pending INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS thread_marks (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), status TEXT, status_at INTEGER, status_by TEXT, merged_pull TEXT,
  unread_at INTEGER, updated_at INTEGER NOT NULL);
`

/**
 * GitHub issues linked to Threads (`contracts/thread-issues.ts`), by Thread and issue (`repository` lower-cased, as
 * `issueKey`): how each came to be linked, how GitHub last named it and whether it was open, when it last closed
 * (`closed_at`), and the closing that last marked its Thread Done (`done_for`), so a closing marks a Thread Done once.
 * `how` and `state` are unchecked so a later build can add one. Added without a number.
 */
export const ISSUE_TABLE = `
CREATE TABLE IF NOT EXISTS thread_issues (
  thread_id TEXT NOT NULL REFERENCES threads(id), repository TEXT NOT NULL, number INTEGER NOT NULL, name TEXT NOT NULL,
  title TEXT NOT NULL, url TEXT NOT NULL, how TEXT NOT NULL, state TEXT, closed_at INTEGER, done_for INTEGER,
  linked_at INTEGER NOT NULL, PRIMARY KEY (thread_id, repository, number));
CREATE INDEX IF NOT EXISTS thread_issues_issue ON thread_issues(repository, number);
`

/**
 * Deliberate Apexes (`contracts/apexes.ts`): each one's profile, kept whole as JSON a newer build may add to, by its
 * Thread. A Thread with no row is an Apex only by the Fins it leads. Added without a number. `fin_messages` counts the
 * messages one Fin sends a sibling, at most `SIBLING_SENDS_PER_HOUR` an hour to one, as `apex_messages` counts Threads'.
 */
export const APEX_TABLES = `
CREATE TABLE IF NOT EXISTS apexes (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), record TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fin_messages (
  request TEXT PRIMARY KEY, sender_thread TEXT NOT NULL, thread TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fin_messages_pair ON fin_messages(sender_thread, thread, at);
`

/**
 * What binds a public API run's tree (`@mako/protocol/device-runs`), by the Thread it binds: a run's own Thread started
 * here, or the Apex's Thread on another device of a Fin placed here from a bound tree. Every Thread under one is bound
 * by it (`FinCallers.apiRunOf`), so its Fins reach only the places its key allows. No reference to `threads`: a placed
 * Fin's Apex has no row here until its edge is written, and the binding comes first. The first binding said stands, so
 * nothing widens one. Added without a number.
 */
export const API_RUN_TABLE = `
CREATE TABLE IF NOT EXISTS thread_api_runs (
  thread_id TEXT PRIMARY KEY, record TEXT NOT NULL, created_at INTEGER NOT NULL);
`

/**
 * Migration 3, from builds that named Threads automatically. `title` with
 * `title_source` is the Thread's own name (a person's, or one Mako chose
 * and `frozen`); a title with no source came from a build that didn't say,
 * and counts as the user's. `original_title` is the name the Thread showed
 * before it was first renamed, and `title_revision` rises on every change.
 * A title Mako generated is `title` with source `auto` (`ThreadTitler`):
 * builds from before it was shown read it as no name, as they always have.
 * `auto_context` says how often a model was asked for it, `asked` after the
 * first request and `settled` once nothing more is asked (as is anything
 * else an older build left there); `auto_at` is when
 * it was written; `title_pending` is the conversation a host is asking
 * about now, `title_pending_by` that host and `title_pending_at` since
 * when, for `TITLE_LEASE_MS`, so two hosts don't ask about one Thread.
 * `auto_title` and `title_exchanges` held an older build's titles and the
 * exchanges it kept for them; this build neither reads nor writes
 * them, and keeps them for builds that share the store.
 */
export const TITLE_COLUMNS = [
  "original_title TEXT",
  "auto_title TEXT",
  "auto_context TEXT",
  "auto_at INTEGER",
  "title_revision INTEGER NOT NULL DEFAULT 0",
  "title_pending TEXT",
  "title_pending_at INTEGER",
  "title_pending_by TEXT",
]

/** `title_exchanges` as migration 3 made it, and every change of a Thread's name in commit order, for other hosts' windows. */
export const TITLE_TABLES = `
CREATE TABLE IF NOT EXISTS title_exchanges (
  session_id TEXT NOT NULL REFERENCES sessions(id), exchange TEXT NOT NULL, completed_at INTEGER NOT NULL,
  prompt TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY (session_id, exchange));
CREATE INDEX IF NOT EXISTS title_exchanges_recent ON title_exchanges(session_id, completed_at);
CREATE TABLE IF NOT EXISTS title_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS thread_title_changed AFTER UPDATE OF title, title_source, auto_title ON threads
  WHEN OLD.title IS NOT NEW.title OR OLD.title_source IS NOT NEW.title_source OR OLD.auto_title IS NOT NEW.auto_title
  BEGIN INSERT INTO title_changes (thread_id) VALUES (NEW.id); END;
`

/**
 * The values that keep one folder's running app from colliding with
 * another's on a device: its hostname and the first of its block of ports.
 * Each is held by one app per device, and an app keeps its values for its
 * folder's whole life unless the device runs out and it has gone unused
 * longest. `thread_environments`, keyed by Thread before apps were one per
 * folder, stays for hosts that still write it; its rows move here on open.
 */
export const ENVIRONMENT_TABLE = `
CREATE TABLE IF NOT EXISTS thread_environments (
  thread_id TEXT NOT NULL REFERENCES threads(id), device_id TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL,
  created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, PRIMARY KEY (thread_id, device_id));
CREATE UNIQUE INDEX IF NOT EXISTS thread_environments_host ON thread_environments(device_id, host);
CREATE UNIQUE INDEX IF NOT EXISTS thread_environments_port ON thread_environments(device_id, port);
CREATE TABLE IF NOT EXISTS app_environments (
  app TEXT NOT NULL, device_id TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL,
  created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, PRIMARY KEY (app, device_id));
CREATE UNIQUE INDEX IF NOT EXISTS app_environments_host ON app_environments(device_id, host);
CREATE UNIQUE INDEX IF NOT EXISTS app_environments_port ON app_environments(device_id, port);
INSERT OR IGNORE INTO app_environments (app, device_id, host, port, created_at, used_at) SELECT thread_id, device_id, host, port, created_at, used_at FROM thread_environments;
DELETE FROM thread_environments;
`

/**
 * Migration 6: who leads whom (`contracts/agents.ts`). One edge per child Thread, kept whole as JSON a newer build may
 * add to, with the columns it's found by; a child's reports, each written once by its id, with the request that
 * carries it to its parent named before that request is sent and marked once it was, so a host that stopped between
 * the two sends that same request again; and spawns that wait for room.
 */
export const EDGE_TABLES = `
CREATE TABLE IF NOT EXISTS thread_parents (
  child_thread TEXT PRIMARY KEY REFERENCES threads(id), parent_thread TEXT NOT NULL REFERENCES threads(id),
  name TEXT NOT NULL, op TEXT NOT NULL, run_harness TEXT, run_native_id TEXT,
  record TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS thread_parents_name ON thread_parents(parent_thread, name);
CREATE UNIQUE INDEX IF NOT EXISTS thread_parents_op ON thread_parents(op);
CREATE UNIQUE INDEX IF NOT EXISTS thread_parents_run ON thread_parents(run_harness, run_native_id) WHERE run_native_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS thread_reports (
  id TEXT PRIMARY KEY, child_thread TEXT NOT NULL REFERENCES threads(id), record TEXT NOT NULL, at INTEGER NOT NULL,
  wake_request TEXT, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS thread_reports_child ON thread_reports(child_thread, at);
CREATE INDEX IF NOT EXISTS thread_reports_order ON thread_reports(child_thread);
CREATE INDEX IF NOT EXISTS thread_reports_questions ON thread_reports(child_thread)
  WHERE json_extract(record, '$.question') IS NOT NULL OR json_extract(record, '$.supersedes') IS NOT NULL;
CREATE INDEX IF NOT EXISTS thread_reports_waiting ON thread_reports(at) WHERE delivered_at IS NULL;
CREATE TABLE IF NOT EXISTS agent_report_actions (
  report TEXT PRIMARY KEY REFERENCES thread_reports(id), parent_thread TEXT NOT NULL REFERENCES threads(id),
  child_thread TEXT NOT NULL REFERENCES threads(id), pending INTEGER NOT NULL, record TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS agent_report_actions_pending ON agent_report_actions(parent_thread, pending, child_thread);
CREATE INDEX IF NOT EXISTS agent_report_actions_owner ON agent_report_actions(json_extract(record, '$.owner'), pending);
CREATE TABLE IF NOT EXISTS agent_report_action_ops (
  op TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, record TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS agent_spawns (op TEXT PRIMARY KEY, tree TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_placings (op TEXT PRIMARY KEY, tree TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_cancels (op TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_notice_refusals (report TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fin_moves (child_thread TEXT PRIMARY KEY, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS limit_notices (root_thread TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (root_thread, id));
CREATE TABLE IF NOT EXISTS agent_answer_ops (op TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt TEXT);
CREATE TABLE IF NOT EXISTS agent_answers (
  ask TEXT PRIMARY KEY, child_thread TEXT NOT NULL, op TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS agent_answers_child ON agent_answers(child_thread, at);
CREATE INDEX IF NOT EXISTS agent_answers_op ON agent_answers(op);
CREATE TABLE IF NOT EXISTS agent_asks_aside (
  ask TEXT PRIMARY KEY, child_thread TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS agent_asks_aside_child ON agent_asks_aside(child_thread);
CREATE TABLE IF NOT EXISTS agent_pull_wakes (
  wait TEXT PRIMARY KEY, child_thread TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS agent_pull_wakes_waiting ON agent_pull_wakes(at) WHERE delivered_at IS NULL;
CREATE TABLE IF NOT EXISTS fin_pulls (pull TEXT PRIMARY KEY, child_thread TEXT NOT NULL, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wait_starts (
  id TEXT PRIMARY KEY, digest TEXT NOT NULL, dispatched INTEGER NOT NULL, jobs TEXT NOT NULL DEFAULT '[]', answer TEXT);
CREATE TABLE IF NOT EXISTS turn_waits (
  id TEXT PRIMARY KEY, conversation TEXT NOT NULL, state TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL,
  request TEXT, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS turn_waits_armed ON turn_waits(conversation) WHERE state = 'armed';
CREATE INDEX IF NOT EXISTS turn_waits_unsent ON turn_waits(at) WHERE state = 'fired' AND delivered_at IS NULL;
CREATE INDEX IF NOT EXISTS turn_waits_request ON turn_waits(request) WHERE request IS NOT NULL;
CREATE INDEX IF NOT EXISTS turn_waits_receipt ON turn_waits(('report:' || json_extract(record, '$.items[0].child') || ':' || json_extract(record, '$.items[0].clientKey')))
  WHERE state = 'armed' AND json_extract(record, '$.items[0].kind') = 'test-run';
CREATE INDEX IF NOT EXISTS turn_waits_deadline ON turn_waits(json_extract(record, '$.endsBy'))
  WHERE state = 'armed' AND json_extract(record, '$.endsBy') IS NOT NULL;
CREATE INDEX IF NOT EXISTS turn_waits_origin ON turn_waits(conversation, json_extract(record, '$.originRequest'))
  WHERE json_extract(record, '$.originRequest') IS NOT NULL;
CREATE TABLE IF NOT EXISTS apex_messages (
  request TEXT PRIMARY KEY, sender_thread TEXT NOT NULL, thread TEXT NOT NULL, steered TEXT, record TEXT NOT NULL,
  at INTEGER NOT NULL, heard_at INTEGER);
CREATE INDEX IF NOT EXISTS apex_messages_pair ON apex_messages(sender_thread, thread, at);
CREATE INDEX IF NOT EXISTS apex_messages_at ON apex_messages(at);
CREATE INDEX IF NOT EXISTS apex_messages_owed ON apex_messages(at) WHERE heard_at IS NULL;
CREATE INDEX IF NOT EXISTS apex_messages_steered ON apex_messages(steered) WHERE steered IS NOT NULL AND heard_at IS NULL;
CREATE TABLE IF NOT EXISTS apex_mail_out (
  id TEXT PRIMARY KEY, to_session TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL, next_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0, settled_at INTEGER);
CREATE INDEX IF NOT EXISTS apex_mail_out_due ON apex_mail_out(next_at) WHERE settled_at IS NULL;
`
