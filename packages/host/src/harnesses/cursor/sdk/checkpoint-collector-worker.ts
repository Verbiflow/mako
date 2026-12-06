import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { collectCursorCheckpoints, compactCursorSdkIndex, readCursorAgent, retireCursorSdkAgent } from "@mako/sessions/cursor-sdk-collect"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

/** What the collector asks of one worker (`CursorCheckpointCollector`): each reads or writes the SDK's stores for seconds. */
const TaskSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sweep"),
    stateRoot: z.string(),
    directory: z.string(),
    quietMs: z.number(),
    stamp: z.object({ size: z.number(), mtimeMs: z.number(), rule: z.number().optional(), dormant: z.boolean().optional() }).optional(),
  }),
  z.object({ kind: z.literal("read"), stateRoot: z.string(), agentId: z.string() }),
  z.object({ kind: z.literal("retire"), stateRoot: z.string(), agentId: z.string(), stamp: z.string(), quietMs: z.number() }),
  z.object({ kind: z.literal("index"), stateRoot: z.string(), quietMs: z.number() }),
]))

const task = TaskSchema.parse(workerData)
// A strict host (the fixture desk) writes no store, so it runs no collector.
const stores = new NativeStores(false)
switch (task.kind) {
  case "sweep": {
    const { stateRoot, directory, quietMs, stamp } = task
    const [sweep] = collectCursorCheckpoints({ stateRoot, stores, directories: [directory], quietMs, ...stamp && { stamps: new Map([[directory, stamp]]) } })
    parentPort?.postMessage(sweep ?? null)
    break
  }
  case "read":
    parentPort?.postMessage(readCursorAgent({ stateRoot: task.stateRoot, stores, agentId: task.agentId }))
    break
  case "retire":
    parentPort?.postMessage(retireCursorSdkAgent({ stateRoot: task.stateRoot, stores, agentId: task.agentId, stamp: task.stamp, quietMs: task.quietMs }))
    break
  case "index":
    parentPort?.postMessage(compactCursorSdkIndex({ stateRoot: task.stateRoot, stores, quietMs: task.quietMs }))
    break
}
