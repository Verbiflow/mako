import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "./error-message.js"
import { beginLock } from "./file-lock.js"
import { exitWhenStopped } from "./worker-stop.js"

/**
 * The thread that takes and lets go of `FileLocks`' locks (`file-lock.ts`): each one an exclusive SQLite transaction
 * on a connection of its own, the same lock `withFileLock` takes. Locks are the process's, whichever of its threads
 * takes them, so another process and another connection here are kept out alike. Asked to `take`, it tries once and
 * says whether it took it; asked to `release`, it ends the transaction and closes the connection.
 */
const AskSchema = z.lazy(() => z.discriminatedUnion("op", [
  z.object({ op: z.literal("take"), id: z.number(), path: z.string() }),
  z.object({ op: z.literal("release"), id: z.number(), held: z.number() }),
]))
const SQLITE_BUSY = 5
const busy = (cause: unknown) => cause instanceof Error && "errcode" in cause && cause.errcode === SQLITE_BUSY

const started = z.object({ fileLocks: z.literal(true) }).safeParse(workerData)
// Imported anywhere but a lock thread, it does nothing.
if (parentPort && started.success) {
  const port = parentPort
  const held = new Map<number, DatabaseSync>()
  exitWhenStopped(() => {
    for (const db of held.values()) db.close()
  })
  port.on("message", (message) => {
    const ask = AskSchema.parse(message)
    if (ask.op === "release") {
      const db = held.get(ask.held)
      held.delete(ask.held)
      try {
        db?.exec("ROLLBACK")
      } finally {
        db?.close()
      }
      port.postMessage({ id: ask.id, released: true })
      return
    }
    let db: DatabaseSync | undefined
    try {
      mkdirSync(dirname(ask.path), { recursive: true })
      db = new DatabaseSync(ask.path, { timeout: 0 })
      beginLock(db, ask.path)
      held.set(ask.id, db)
      port.postMessage({ id: ask.id, taken: true })
    } catch (error) {
      db?.close()
      port.postMessage(busy(error) ? { id: ask.id, taken: false } : { id: ask.id, error: errorMessage({ error }) })
    }
  })
}
