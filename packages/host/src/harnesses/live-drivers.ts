import type { ToolDelivery } from "./tool-delivery.js"
import { unwatchedWork, type HostWork } from "../base/event-loop.js"
import type { AdmittedLiveDriver, ProviderLiveDriver } from "./live-driver.js"
import { validateLiveDriver } from "./live-driver.js"
import { withNativeExclusion } from "./native-exclusion.js"
import { withExecutionAdmission, type AccountAdmission } from "./execution-admission.js"
import { ProviderRegistry } from "./registry.js"
import type { RuntimeFloor } from "./runtime-floor.js"
import { runPrefetch, type PrefetchOutcome } from "./start-prefetch.js"
import { readingNone, type InstructionReach } from "../contracts/instruction-reach.js"
import { InstructionFiles } from "../workspaces/index.js"

/**
 * Every harness's live driver, each validated as it registers and handed out behind native exclusion and admission;
 * and each harness's start run ahead (`startPrefetch`), which a start of that harness stops where it still runs. A
 * start carries the project's instruction files its harness doesn't load itself (`projectFiles`).
 */
export class LiveDrivers {
  /** What each active binding was handed, for as long as its grant lives. */
  readonly toolDelivery = new Map<string, ToolDelivery>()
  private readonly drivers = new ProviderRegistry<AdmittedLiveDriver>()
  /** Each harness's run ahead still running, by what stops it. */
  private readonly ahead = new Map<string, AbortController>()
  private readonly admission: AccountAdmission
  private readonly work: HostWork
  private readonly floor: RuntimeFloor | undefined
  private readonly instructions = new InstructionFiles()
  /** Launches keep a download in use through the last close attempt. */
  private holdBuild?: (provider: string) => (() => void) | undefined
  private fetchesOwnCopy: (provider: string) => boolean = () => false

  constructor(admission: AccountAdmission, work: HostWork = unwatchedWork, floor?: RuntimeFloor) {
    this.admission = admission
    this.work = work
    this.floor = floor
  }

  register(driver: ProviderLiveDriver): () => void {
    validateLiveDriver(driver)
    const admitted = withExecutionAdmission(withNativeExclusion(driver), this.admission, this.work, this.floor, () => this.holdBuild?.(driver.provider))
    return this.drivers.register({
      ...admitted,
      start: async (cwd, options) => {
        this.ahead.get(driver.provider)?.abort(new Error("A start of the harness began"))
        const delivery = this.toolDelivery.get(options.conversationId)
        if (delivery) delivery.launch = { provider: driver.provider, cwd }
        const launch = { ...options, projectInstructions: options.projectInstructions ?? await this.projectFiles(driver.provider, cwd) }
        return admitted.start(cwd, delivery?.follow(launch, driver.layer) ?? launch)
      },
    })
  }

  /**
   * The project's instruction files around `cwd` that `provider` doesn't load itself, as its layer declares it reads
   * them; all of them for a conversation whose session opened without them (`projectFilesUnread`).
   */
  async projectFiles(provider: string, cwd: string, conversationId?: string): Promise<InstructionReach | undefined> {
    const driver = this.drivers.get(provider)
    const capability = driver?.layer.projectInstructions
    if (!capability) return undefined
    return this.instructions.reach(cwd, conversationId !== undefined && driver.projectFilesUnread?.(conversationId) ? readingNone(capability) : capability)
  }

  /**
   * What `provider`'s start runs first, run ahead in `cwd` (a cloud machine's, as it boots): its files read and its
   * first steps run, which its next start stops where they still run. Undefined for a harness without it.
   */
  async runAhead(provider: string, env: NodeJS.ProcessEnv, cwd: string): Promise<PrefetchOutcome | undefined> {
    const prefetch = this.get(provider)?.startPrefetch
    if (!prefetch) return undefined
    this.ahead.get(provider)?.abort(new Error("Run ahead again"))
    const stop = new AbortController()
    this.ahead.set(provider, stop)
    try {
      return await runPrefetch(prefetch, env, cwd, `prefetch:${provider}`, stop.signal)
    } finally {
      if (this.ahead.get(provider) === stop) this.ahead.delete(provider)
    }
  }

  /** Then, once its sign-in is installed: what its start asks its service first (`startPrefetch.signedIn`). */
  async signedInAhead(provider: string, env: NodeJS.ProcessEnv): Promise<{ ms: number } | undefined> {
    const signedIn = this.get(provider)?.startPrefetch?.signedIn
    if (!signedIn) return undefined
    const began = performance.now()
    await signedIn(env)
    return { ms: Math.round(performance.now() - began) }
  }

  /**
   * Binds what a start does where Mako runs its own copy of a harness: it fetches that copy first, or waits for a fetch
   * under way (`RuntimeUpdates.ready`), so a copy that isn't in place yet never stops a start.
   */
  fetchOwnCopies(fetches: (provider: string) => boolean, hold?: (provider: string) => (() => void) | undefined): void {
    this.holdBuild = hold
    this.fetchesOwnCopy = fetches
  }

  /**
   * Whether a new session of `provider` can start here: its driver runs now, or its start fetches Mako's copy of it
   * first. What a start, a handoff and the window's descriptors are judged by; `available` alone says whether the
   * harness runs this moment, which a warm-up or a reopen without a start reads.
   */
  startable(provider: string, appPath: string): boolean {
    const driver = this.drivers.get(provider)
    return driver !== undefined && (driver.available(appPath) || this.fetchesOwnCopy(provider))
  }

  get(provider: string): AdmittedLiveDriver | undefined {
    return this.drivers.get(provider)
  }

  list(): AdmittedLiveDriver[] {
    return this.drivers.list()
  }
}
