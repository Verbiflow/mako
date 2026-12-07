import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { exitWhenStopped } from "../base/worker-stop.js"
import { READER_DATA, readRetirement } from "./journal-retirements.js"

/**
 * The reader of journals' retirement states (`JournalRetirements`): it lives while reads come, and each batch it's
 * sent is read a journal at a time (opened read-only, read as `storedRetirementState` reads it, closed), each posted
 * back as it's read, then `done`.
 */
const DataSchema = z.lazy(() => z.object({ [READER_DATA]: z.literal(true) }))
const AskSchema = z.lazy(() => z.object({ batch: z.number(), paths: z.array(z.string()) }))

exitWhenStopped()
const port = parentPort
// Imported anywhere but a reader's thread, it does nothing.
if (port && DataSchema.safeParse(workerData).success) {
  port.on("message", (message) => {
    const asked = AskSchema.safeParse(message)
    if (!asked.success) return
    const { batch, paths } = asked.data
    for (const path of paths) port.postMessage({ batch, ...readRetirement(path) })
    port.postMessage({ batch, done: true })
  })
}
