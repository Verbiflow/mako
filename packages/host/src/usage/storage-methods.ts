import { readFile } from "node:fs/promises"
import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import { hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { StorageBudgetSettings, StorageReport } from "../contracts/storage.js"
import type { DoneBuildsPass, DoneBuildsReport } from "../contracts/done-builds.js"
import type { MakoStorage } from "./storage.js"

const FreedSchema = z.lazy(() => z.object({
  version: z.literal(1),
  freed: z.array(z.object({ thread: z.string(), bytes: z.number().nonnegative(), at: z.number() })),
}).strict())

/**
 * Settings › Maintenance: what Mako keeps, measured again when asked, freeing what its collectors can, and each store's
 * folders by how expendable they are. A preview and a removal run behind the answer; the section reads the report until
 * `planning` and `reclaiming` are off.
 */
export function declareStorageMethods(methods: MethodTable, storage: MakoStorage, history?: string) {
  methods.handle("mako:storage", (measure: boolean): Promise<StorageReport> | StorageReport => (measure ? storage.measure() : storage.report()))
  methods.handle("mako:storage-free", (): Promise<StorageReport> => storage.free())
  methods.handle("mako:storage-plan", async (): Promise<StorageReport> => {
    await storage.budget()
    void storage.plan().catch((error) => hostWarn("storage", "a preview failed", { error: errorMessage({ error }) }))
    return storage.report()
  })
  methods.handle("mako:storage-reclaim", (consent: "now" | "approve", ids: string[]): StorageReport => {
    void storage.reclaim(consent, ids)
      .then(() => storage.measure())
      .catch((error) => hostWarn("storage", "a removal failed", { error: errorMessage({ error }) }))
    return storage.report()
  })
  methods.handle("mako:storage-budget-set", (settings: StorageBudgetSettings): Promise<StorageReport> => storage.configureBudget(settings))
  // Older desks can still ask for a bulk removal. Neither call identifies reviewed files.
  // Only read historical totals. An interrupted move may contain new writes, so never replay it.
  const report = async (): Promise<DoneBuildsReport> => {
    const totals = history && await readFile(history, "utf8")
      .then((text) => FreedSchema.parse(JSON.parse(text))).catch(() => undefined)
    return { at: null, freed: totals ? totals.freed : [], held: [], freeing: false }
  }
  methods.handle("mako:done-builds", report)
  methods.handle("mako:done-builds-free", async (): Promise<DoneBuildsPass> => ({ report: await report(), freedBytes: 0 }))
}
