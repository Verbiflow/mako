import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { exitWhenStopped } from "../base/worker-stop.js"
import { listJournal } from "./live-journal.js"

/**
 * A lister of saved journals (`listJournalsAhead`): each journal it's given is opened, its summary read and closed,
 * as the host's own thread did (`listJournal`), and posted back as it's read; then `done`. It runs as the host
 * starts, before the host opens any journal of its own.
 */
const DataSchema = z.lazy(() => z.object({ root: z.string(), ids: z.array(z.string()) }))

exitWhenStopped()
const asked = DataSchema.safeParse(workerData)
// Imported anywhere but a lister's thread, it does nothing.
if (parentPort && asked.success) {
  for (const id of asked.data.ids) parentPort.postMessage({ id, listed: listJournal(asked.data.root, id) })
  parentPort.postMessage({ done: true })
}
