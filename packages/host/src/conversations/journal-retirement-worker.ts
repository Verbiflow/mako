import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { exitWhenStopped } from "../base/worker-stop.js"
import { readRetirement } from "./journal-retirements.js"

/**
 * A reader of journals' retirement states (`JournalRetirements`): each journal it's given is opened read-only, read as
 * `storedRetirementState` reads it and closed, and posted back as it's read; then `done`.
 */
const DataSchema = z.lazy(() => z.object({ paths: z.array(z.string()) }))

exitWhenStopped()
const asked = DataSchema.safeParse(workerData)
// Imported anywhere but a reader's thread, it does nothing.
if (parentPort && asked.success) {
  for (const path of asked.data.paths) parentPort.postMessage(readRetirement(path))
  parentPort.postMessage({ done: true })
}
