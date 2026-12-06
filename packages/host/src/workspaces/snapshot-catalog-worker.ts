import { DatabaseSync } from "node:sqlite"
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { exitWhenStopped } from "../base/worker-stop.js"
import { catalogGeneration, readGeneration } from "./snapshot-catalog.js"

/**
 * The checkpoint catalog's writer (`SnapshotCatalogWriter`): its own connection to `snapshots.sqlite`, as durable as the
 * host's (`synchronous=FULL`), committing each write it's given in turn, in one transaction, and answering with the
 * catalog's generation before and after it.
 */
const DataSchema = z.lazy(() => z.object({ path: z.string() }))
const WriteSchema = z.lazy(() => z.object({ id: z.number(), statements: z.array(z.object({ sql: z.string(), values: z.array(z.union([z.string(), z.number(), z.null()])) })) }))

const asked = DataSchema.safeParse(workerData)
// Imported anywhere but a writer's thread, it does nothing.
if (parentPort && asked.success) {
  const port = parentPort
  const opened = new DatabaseSync(asked.data.path)
  exitWhenStopped(() => opened.close())
  // The wait first, so even the first statement waits out another connection's lock rather than failing on it.
  opened.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL")
  catalogGeneration(opened)
  port.on("message", (message) => {
    const write = WriteSchema.parse(message)
    try {
      opened.exec("BEGIN IMMEDIATE")
      const before = readGeneration(opened)
      for (const { sql, values } of write.statements) opened.prepare(sql).run(...values)
      const after = readGeneration(opened)
      opened.exec("COMMIT")
      port.postMessage({ id: write.id, before, after })
    } catch (error) {
      if (opened.isTransaction) opened.exec("ROLLBACK")
      port.postMessage({ id: write.id, error: errorMessage({ error }) })
    }
  })
}
