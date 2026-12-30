import { mkdirSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { cuBinding, cuPress, type CuGrant } from "./cu-lease.js"
import type { DriverBroker } from "./driver-broker.js"

type Fixture = Omit<CuGrant, "input"> & {
  /** Under the lock, prove no previous worker can still act, including after a host crash. */
  quiescent: (this: void) => boolean
}
const approvalId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const approvalSchema = z.lazy(() => z.strictObject({ id: approvalId, action: cuPress }))
const unresolved = z.lazy(() => z.strictObject({
  id: approvalId, binding: z.string(), label: z.string(), expected: z.string(),
}).optional())

function refuse(): never {
  throw new Error("Synthetic CU ownership unavailable")
}

// Provision once, outside session startup. Never silently replace missing history.
export function provisionCuStore(root: string) {
  if (!isAbsolute(root)) refuse()
  mkdirSync(root, { mode: 0o700 })
  const db = new DatabaseSync(join(root, "approvals.db"))
  try {
    db.exec(`
      PRAGMA synchronous = EXTRA;
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY, target TEXT NOT NULL, binding TEXT NOT NULL,
        label TEXT NOT NULL, expected TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('reserved','unknown','verified','observed'))
      ) STRICT;
      CREATE UNIQUE INDEX unresolved ON approvals(target) WHERE state = 'unknown';
    `)
  } finally {
    db.close()
  }
}

// SQLite releases the writer lock on process death. Keep the durable journal separate
// so committing a transition never opens a gap in ownership.
function acquire(root: string, fixture: Fixture) {
  const { scope, active, quiescent, launchPinnedWorker } = fixture
  if (!isAbsolute(root) || scope !== "synthetic") refuse()
  const target = Object.freeze(cuBinding.parse(fixture.target))
  const { pid, windowId, title, birthTicks, lifetime } = target
  const key = pid + "-" + windowId
  const binding = JSON.stringify([title, String(birthTicks), String(lifetime)])
  const lock = new DatabaseSync(join(root, key + ".db"))
  let ledger: DatabaseSync | undefined
  function release() {
    try {
      ledger?.close()
    } finally {
      lock.close()
    }
  }
  try {
    lock.exec("BEGIN IMMEDIATE")
    if (quiescent() !== true) refuse()
    const url = pathToFileURL(join(root, "approvals.db"))
    url.searchParams.set("mode", "rw")
    const db = new DatabaseSync(url.href)
    ledger = db
    db.exec("PRAGMA synchronous = EXTRA; PRAGMA fullfsync = ON")
    const pending = unresolved.parse(db.prepare("SELECT id,binding,label,expected FROM approvals WHERE target=? AND state='unknown'").get(key))
    const grant: CuGrant = {
      scope, target, launchPinnedWorker,
      active: (task, window, action) => lock.isTransaction && active(task, window, action) === true && lock.isTransaction,
    }
    function advance(id: string, to: "unknown" | "verified" | "observed") {
      const from = to === "unknown" ? "reserved" : "unknown"
      const result = db.prepare("UPDATE approvals SET state=? WHERE id=? AND target=? AND binding=? AND state=?")
        .run(to, id, key, binding, from)
      if (result.changes !== 1 || db.isTransaction) refuse()
      return true
    }
    return { grant, pending, key, binding, db, advance, release }
  } catch (error) {
    release()
    throw error
  }
}

/** The host supplies a private local root and one stable ID per approval across every task and restart. */
export function grantSyntheticCu(broker: DriverBroker, root: string, task: string, fixture: Fixture, approval?: z.infer<typeof approvalSchema>) {
  const owner = acquire(root, fixture)
  try {
    const { grant, pending, db, key, binding, advance } = owner
    if (pending) refuse()
    if (approval) {
      const { id, action } = approvalSchema.parse(approval)
      // Burn the ID even on revoke before the first observation. An interrupted reservation
      // cannot have reached RUN, but the same ID must never mint a second lease.
      db.prepare("INSERT INTO approvals VALUES (?,?,?,?,?,'reserved')").run(id, key, binding, action.label, action.after)
      grant.input = {
        action,
        consume: () => advance(id, "unknown"),
        verified: () => { advance(id, "verified") },
      }
    }
    const lease = broker.grantCu(task, grant)
    lease.onClose(owner.release)
    return lease
  } catch (error) {
    owner.release()
    throw error
  }
}

const observation = z.lazy(() => z.object({
  elements: z.array(z.object({ role: z.string(), label: z.string(), value: z.string().optional() })),
}))

/** A dedicated read-only task can establish the current state, never the cause of that state. */
export async function reconcileSyntheticCu(broker: DriverBroker, root: string, task: string, fixture: Fixture, signal: AbortSignal) {
  const owner = acquire(root, fixture)
  try {
    const { grant, pending, binding, advance } = owner
    if (!pending || pending.binding !== binding) refuse()
    const lease = broker.grantCu(task, grant)
    let stopped = false
    lease.onClose(() => { stopped = true })
    const leaseStopped = () => stopped || signal.aborted
    try {
      const { pid, windowId } = grant.target
      const result = await lease.claim(task).callTool("get_window_state", { pid, window_id: windowId }, { signal })
      const rows = observation.parse(result.structuredContent).elements
      const matches = rows.filter(row => row.role === "label" && row.label === pending.label)
      if (matches.length !== 1 || matches[0]?.value !== pending.expected ||
          leaseStopped() || grant.active(task, grant.target) !== true || leaseStopped()) refuse()
      advance(pending.id, "observed")
    } finally {
      broker.revoke(task)
    }
  } finally {
    owner.release()
  }
}
