import { parentPort, workerData } from "node:worker_threads"
import { recordsOverHttp } from "@mako/protocol/records-http"
import { errorMessage } from "../base/error-message.js"
import { runJournalBackupJob } from "./journal-backup.js"
import { JournalBackupJobSchema } from "./journal-backups.js"

// Reading a journal, hashing and compressing its rows, and writing a restored one are seconds of work on a large
// journal: here they hold no one's loop but this worker's.
const job = JournalBackupJobSchema.parse(workerData)
const flag = new Int32Array(job.cancellation)
const remote = recordsOverHttp({ id: job.link.id, base: job.link.base, authorization: () => job.link.authorization })
runJournalBackupJob(job, remote, () => Atomics.load(flag, 0) !== 0).then(
  (outcome) => parentPort?.postMessage(outcome),
  (error: Error) => parentPort?.postMessage({ error: errorMessage({ error }), ...(error.name === "JournalNotSettled" && { unsettled: true }) }),
)
