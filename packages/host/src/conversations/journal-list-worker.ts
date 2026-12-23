import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { exitWhenStopped } from "../base/worker-stop.js"
import { journalStamp } from "./journal-files.js"
import { listJournal } from "./live-journal.js"

/**
 * A lister of saved journals (`listJournalsAhead`): each journal it's given is opened, its summary read and closed,
 * as the host's own thread did (`listJournal`), and posted back as it's read with its files' stamp; then `done`. It runs as the host
 * starts, before the host opens any journal of its own.
 */
const DataSchema = z.lazy(() => z.object({ root: z.string(), ids: z.array(z.string()) }))

exitWhenStopped()
const asked = DataSchema.safeParse(workerData)
// Imported anywhere but a lister's thread, it does nothing.
if (parentPort && asked.success) {
  // Each journal's stamp is taken once its listing has closed it, since a close may checkpoint its log into it.
  for (const id of asked.data.ids) {
    const listed = listJournal(asked.data.root, id)
    parentPort.postMessage({ id, listed, stamp: journalStamp(asked.data.root, id) })
  }
  parentPort.postMessage({ done: true })
}
