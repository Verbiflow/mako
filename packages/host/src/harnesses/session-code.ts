import type { ProviderLiveDriver } from "./live-driver.js"

/** What a live driver's session code answers, which a driver whose code loads at its first use hands on to it. */
type SessionCalls = "start" | "prompt" | "permission" | "cancel" | "close" | "setMode" | "stop" | "startExclusive" | "projectFilesUnread" | "renewBy" | "sessionCode"

/** A live driver as it is declared before its session code loads: every capability, its session calls left out. */
export type DeclaredLiveDriver = Omit<ProviderLiveDriver, SessionCalls>

/**
 * The driver its session code makes. The run ahead and the warm-up are the declared driver's, which loads it; a run
 * ahead that keeps what a session takes over (Cursor's child) is the session code's, which the declared one calls.
 */
export type LoadedLiveDriver = Omit<ProviderLiveDriver, "startPrefetch" | "hostWarmup" | "sessionCode"> & Partial<Pick<ProviderLiveDriver, "startPrefetch">>

/**
 * A harness's session code, loaded once at its first use: the driver that runs its sessions, its SDK, its parsers and
 * its decoder. What a session calls goes to it once loaded (`call`); what a session asks synchronously (`loaded`) has
 * an answer only once a session exists, which it does only after a start loaded the code. A load that fails is tried
 * again at the next call.
 */
export class SessionCode {
  readonly #load: () => Promise<LoadedLiveDriver>
  #loading: Promise<LoadedLiveDriver> | undefined
  #loaded: LoadedLiveDriver | undefined

  constructor(load: () => Promise<LoadedLiveDriver>) {
    this.#load = load
  }

  load(): Promise<LoadedLiveDriver> {
    // A load that failed is let go, so the next call loads again.
    this.#loading ??= this.#load().then((driver) => (this.#loaded = driver)).finally(() => {
      if (!this.#loaded) this.#loading = undefined
    })
    return this.#loading
  }

  /** The loaded driver, or none yet: what a session's synchronous calls read. */
  get loaded(): LoadedLiveDriver | undefined {
    return this.#loaded
  }

  /** A session call that loads the code first; `pick` finds it in the loaded driver, which must have it. */
  call<Args extends unknown[], Result>(name: string, pick: (driver: LoadedLiveDriver) => ((...args: Args) => Promise<Result>) | undefined): (...args: Args) => Promise<Result> {
    return async (...args) => {
      const driver = await this.load()
      const found = pick(driver)
      if (!found) throw new Error(`${driver.provider}'s session code has no ${name}`)
      return found(...args)
    }
  }
}

/**
 * A live driver whose session code loads at its first use: a host that runs one harness, as a cloud machine does,
 * reads that harness's code alone, and only once a session starts. `declared` is everything the host reads of the
 * harness without a session (its capabilities, as the contract, the descriptors and admission read them), with the
 * calls nested in a capability made through `code.call`; the loaded driver declares the same, which
 * `test-harness-definitions.ts` holds.
 */
export function loadedAtFirstUse(code: SessionCode, declared: DeclaredLiveDriver): ProviderLiveDriver {
  const piece = { name: "its session code", load: async () => void await code.load() }
  const prefetch = declared.startPrefetch
  return {
    ...declared,
    // A start's run ahead (a cloud machine's, as it boots) loads the session code beside its own first steps, and a
    // host warmed for a harness it ran before loads it once idle: either way a first message finds it loaded.
    startPrefetch: {
      ...prefetch,
      run: async (env, cwd, owner, stop) => (await Promise.all([prefetch.run(env, cwd, owner, stop), code.load().catch(() => undefined)]))[0],
    },
    hostWarmup: declared.hostWarmup
      ? { ...declared.hostWarmup, pieces: [piece, ...declared.hostWarmup.pieces] }
      : { via: "The code that runs its sessions, which a host loads at the harness's first start.", pieces: [piece] },
    start: code.call("start", (driver) => driver.start),
    prompt: code.call("prompt", (driver) => driver.prompt),
    permission: code.call("permission", (driver) => driver.permission),
    cancel: code.call("cancel", (driver) => driver.cancel),
    setMode: code.call("setMode", (driver) => driver.setMode),
    ...declared.nativeExclusion.kind === "atomic" && { startExclusive: code.call("startExclusive", (driver) => driver.startExclusive) },
    // A session exists only once a start loaded the code: before that there is none to close, stop or ask about.
    close: (id) => code.loaded?.close(id),
    stop: () => code.loaded?.stop?.(),
    projectFilesUnread: (conversationId) => code.loaded?.projectFilesUnread?.(conversationId) ?? false,
    renewBy: (id) => code.loaded?.renewBy?.(id),
    sessionCode: code,
  }
}
