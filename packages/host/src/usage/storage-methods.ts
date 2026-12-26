import type { MethodTable } from "../base/methods.js"
import { hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { StorageBudgetSettings, StorageReport } from "../contracts/storage.js"
import type { DoneBuildsPass, DoneBuildsReport } from "../contracts/done-builds.js"
import type { MakoStorage } from "./storage.js"

/** Done Threads' build output as the methods reach it (`DoneBuildOutput`). */
interface DoneBuilds {
  report(): Promise<DoneBuildsReport>
  run(trigger: "person"): Promise<DoneBuildsPass>
}

/**
 * Settings › Maintenance: what Mako keeps, measured again when asked, freeing what its collectors can, and each store's
 * folders by how expendable they are. A preview and a removal run behind the answer; the section reads the report until
 * `planning` and `reclaiming` are off.
 */
export function declareStorageMethods(methods: MethodTable, storage: MakoStorage, doneBuilds?: () => DoneBuilds | null | undefined) {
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
  // What Done Threads' build output came to, for the rail's "N done" line and Settings › Maintenance; and the person's
  // Remove of what's still held, which the low-disk warning offers too. A Thread at work keeps its own either way.
  methods.handle("mako:done-builds", async (): Promise<DoneBuildsReport> => {
    const builds = doneBuilds?.()
    return builds ? builds.report() : { at: null, freed: [], held: [], freeing: false }
  })
  methods.handle("mako:done-builds-free", async (): Promise<DoneBuildsPass> => {
    const builds = doneBuilds?.()
    if (!builds) throw new Error("This Mako keeps no Thread worktrees, so there's no build output to remove.")
    const pass = await builds.run("person")
    void storage.measure().catch((error) => hostWarn("storage", "a measurement failed", { error: errorMessage({ error }) }))
    return pass
  })
}
