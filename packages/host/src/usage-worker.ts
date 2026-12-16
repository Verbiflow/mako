import { parentPort, workerData } from "node:worker_threads"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { exitWhenStopped } from "./base/worker-stop.js"
import { createHarnessHost, detachedHarnessContext, usageHarnesses } from "./harnesses/index.js"
import { UsageLedger, UsageReadSchema, UsageWorkerDataSchema, usageSummary, type UsageWorkerReply } from "./usage/index.js"

const port = parentPort
if (!port) throw new Error("Usage history requires a worker port")
const data = UsageWorkerDataSchema.parse(workerData)
const ledger = new UsageLedger(data.ledgerPath)
const harnesses = usageHarnesses(createHarnessHost(detachedHarnessContext(new NativeStores(data.strictStores))))
let pending = Promise.resolve()
port.on("message", raw => {
  const { prices, digestSince } = UsageReadSchema.parse(raw)
  pending = pending.then(async () => {
    let reply: UsageWorkerReply
    try {
      const summary = await usageSummary(harnesses, data.userRoot, data.homeRoot, data.conversationsRoot, {
        ledger,
        digestSince,
        env: data.env,
        now: data.now,
        helperRuns: data.helperRuns,
        ...prices && { prices },
      })
      reply = { type: "summary", summary }
    } catch (error) {
      reply = { type: "error", error: error instanceof Error ? error.message : String(error) }
    }
    port.postMessage(reply)
  })
})
port.on("close", () => ledger.close())
exitWhenStopped(() => ledger.close())
