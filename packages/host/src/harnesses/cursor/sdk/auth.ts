import { HostStoppingError, untilStopped } from "../../../base/host-stopping.js"
import { hostLog, hostWarn } from "../../../base/host-log.js"
import { errorMessage } from "../../../base/error-message.js"
import { readCursorCliApiKey } from "./cli-keychain.js"
import { CursorSdkClient, CursorSdkError } from "./client.js"
import {
  CursorCredentialStore,
  CursorCredentialStoreError,
  parseCursorApiKey,
  type CursorCredentialMethod,
  type StoredCursorCredential,
} from "./credentials.js"
import type { SdkEvent } from "./wire.js"
import type { ExecutionCredential } from "../../../contracts/execution-context.js"

/** What a sign-in or probe needs from a child: a handshake, requests, and a close. */
export type CursorSdkProbeClient = Pick<CursorSdkClient, "hello" | "request" | "close">

export interface CursorSdkSpawnOptions {
  owner: string
  cwd: string
  env: NodeJS.ProcessEnv
  onEvent(event: SdkEvent): void
}

/** How long a verified answer stands before the next question re-asks Cursor. */
export const CURSOR_SDK_AUTH_TTL_MS = 10 * 60_000
/** A rejected or failed probe is re-asked sooner: the user may be fixing it. */
export const CURSOR_SDK_AUTH_RETRY_MS = 30_000
/**
 * How long Cursor's refusal of a key stands while the same key is all there is. A refused key doesn't come back by
 * itself: fixing it saves another, which the check after `CURSOR_SDK_AUTH_RETRY_MS` sees without asking Cursor. An open
 * window asks every minute, and each question to Cursor is a process: 150 in 2.5 hours on one Mac (2026-12-21).
 */
export const CURSOR_SDK_AUTH_REFUSED_MS = 60 * 60_000

/**
 * Where the key the SDK runs under comes from, in the order they are tried.
 * `account` is the key of an account added in Mako and selected for new
 * sessions; `env` the host's own `CURSOR_API_KEY`; `mako` the key Mako minted
 * or was given, encrypted; `cli` the key `cursor-agent login` left in the
 * keychain; `sdk` the SDK's own `~/.cursor/sdk/auth.json`, which the SDK
 * reads itself and so decides only when nobody else holds a key.
 */
type CursorKeySource = "account" | "env" | "mako" | "cli" | "sdk"
/** Marks a launch environment whose `CURSOR_API_KEY` is a selected account's, naming it. */
export const CURSOR_ACCOUNT_ENV = "MAKO_CURSOR_ACCOUNT"

type CursorSdkAuthState =
  | {
      status: "signed-in"
      source: CursorKeySource
      method?: CursorCredentialMethod
      email?: string
      keyName?: string
      /** ISO time the key lapses, when known. */
      expiresAt?: string
    }
  | {
      status: "signed-out"
      /**
       * Why a key that exists does not work — Cursor rejected it, or Mako's
       * copy cannot be opened — so the row can say so instead of "not signed in".
       */
      problem?: { source: CursorKeySource; message: string }
    }

export interface CursorSdkAuthSnapshot {
  state: CursorSdkAuthState
  checkedAt: number
}

interface CursorSdkAuthOptions {
  /** The host environment a child inherits; `CURSOR_API_KEY` there is the first source. */
  env(): Promise<NodeJS.ProcessEnv>
  /** Opens the sign-in page the SDK mints; the user finishes there. */
  openUrl(url: string): Promise<void>
  credentials: CursorCredentialStore
  /** Test hook: the CLI keychain read. */
  cliKey?(): Promise<string | null>
  /** Test hook: a client factory other than spawning the real child. */
  client?(options: CursorSdkSpawnOptions): CursorSdkProbeClient
  now?(): number
}

/** A resolved key and where it came from; `sdk` resolves to no key because the SDK reads its own. */
interface ResolvedKey {
  source: CursorKeySource
  apiKey?: string
  credential?: StoredCursorCredential
}

/**
 * Whether, and as whom, the SDK can run. One object per host: the driver
 * asks it for a child's environment (fast — no network, at most one keychain
 * read), Settings asks for the verified state, and both hear when the answer
 * changes. Verification is a short-lived child answering `me` with the
 * candidate key in its environment, so the key is judged by Cursor, not by
 * its shape.
 */
export class CursorSdkAuth {
  private snapshot: CursorSdkAuthSnapshot | null = null
  private inflight: Promise<CursorSdkAuthSnapshot> | null = null
  /** The key Cursor last refused when asked, and when. */
  private refused: { apiKey: string; at: number } | undefined
  /** The children its checks started and haven't closed: `stop` ends them. */
  private readonly probes = new Set<CursorSdkProbeClient>()
  private readonly stopping = new AbortController()
  private stopped: Promise<void> | undefined
  private readonly listeners = new Set<(snapshot: CursorSdkAuthSnapshot) => void>()
  private readonly options: CursorSdkAuthOptions

  constructor(options: CursorSdkAuthOptions) {
    this.options = options
  }

  /** The last answer, or null when nothing has been asked yet. */
  get current(): CursorSdkAuthSnapshot | null {
    return this.snapshot
  }

  get signedIn(): boolean {
    return this.snapshot?.state.status === "signed-in"
  }

  /**
   * The host is stopping: a check under way ends now, its child gone and its
   * request failed, and none starts. The host waits for the calls it's
   * answering as it stops, and Cursor's `authStatus` waits up to a minute for
   * a child that never answers.
   */
  stop(): Promise<void> {
    if (this.stopped) return this.stopped
    this.stopping.abort(new HostStoppingError())
    this.stopped = Promise.all([...this.probes].map((client) => client.close(0))).then(() => {})
    return this.stopped
  }

  onChange(listener: (snapshot: CursorSdkAuthSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * The environment an SDK child runs with: the host's, plus the resolved key
   * as `CURSOR_API_KEY` when Mako or the CLI holds one. No network here — a
   * thread's first prompt must not wait on a verification round trip.
   */
  async childEnv(): Promise<NodeJS.ProcessEnv> {
    return (await this.childLaunch()).env
  }

  /** Environment and public source facts from the same resolution, not cached Settings state. */
  async childLaunch(baseEnv?: NodeJS.ProcessEnv): Promise<{ env: NodeJS.ProcessEnv; credential: ExecutionCredential }> {
    const env = baseEnv ?? await this.options.env()
    const resolved = await this.resolve(env)
    return {
      env: resolved.apiKey ? { ...env, CURSOR_API_KEY: resolved.apiKey } : env,
      credential: {
        kind: "configured", source: resolved.source,
        revision: resolved.credential?.revision
          ? { kind: "reported", value: resolved.credential.revision, via: "encrypted credential record" }
          : { kind: "unavailable", reason: "This credential source has no verified revision record." },
      },
    }
  }

  /**
   * The remembered answer while it is fresh; otherwise a new verification. `on`: a child already running under
   * `apiKey` (none: the SDK's own file), which answers it instead of a child spawned for it when that's the key the
   * verification resolves; a session starting asks on its own, rather than loading the SDK in a third process beside
   * it (0.03–0.57 s of a start on a 2-vCPU copy, 2026-10-21).
   */
  async status(force = false, on?: { client: CursorSdkProbeClient; apiKey: string | undefined }): Promise<CursorSdkAuthSnapshot> {
    this.stopping.signal.throwIfAborted()
    const now = this.now()
    if (!force && this.snapshot) {
      const ttl = this.snapshot.state.status === "signed-in" ? CURSOR_SDK_AUTH_TTL_MS : CURSOR_SDK_AUTH_RETRY_MS
      if (now - this.snapshot.checkedAt < ttl) return this.snapshot
    }
    if (this.inflight) return this.inflight
    this.inflight = untilStopped(this.probe(force, on), this.stopping.signal).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  /**
   * Signs in through the browser. The SDK mints a named, expiring key and
   * hands it back without persisting it; Mako verifies nothing further —
   * the mint is the proof — and stores it encrypted.
   */
  async signInWithBrowser(signal?: AbortSignal): Promise<CursorSdkAuthSnapshot> {
    const credential = await this.mintBrowserKey((url) => void this.options.openUrl(url), signal)
    this.stopping.signal.throwIfAborted()
    await this.options.credentials.save(credential)
    hostLog("cursor-sdk", "signed in through the browser", { email: credential.email ?? "" })
    return this.record(this.stateOf("mako", credential))
  }

  /**
   * The browser sign-in alone: Cursor mints a named, expiring key for whoever
   * signs in on the page `page` is told about, and it is handed back unsaved.
   * Accounts added in Mako each keep their own.
   */
  async mintBrowserKey(page: (url: string) => void, signal?: AbortSignal): Promise<StoredCursorCredential> {
    if (signal?.aborted) throw new Error("Cursor sign-in was cancelled")
    const env = await this.options.env()
    const client = await this.spawn(env, (event) => {
      if (event.event === "login-url") page(event.url)
    })
    const stop = signal ? AbortSignal.any([signal, this.stopping.signal]) : this.stopping.signal
    try {
      await untilStopped(client.hello(), stop)
      const result = await untilStopped(client.request("login", undefined), stop)
      return {
        version: 1,
        apiKey: result.apiKey,
        method: "browser",
        email: result.email,
        keyName: "Mako",
        expiresAt: new Date(result.apiKeyExpiresAtMs).toISOString(),
        savedAt: new Date(this.now()).toISOString(),
      }
    } catch (error) {
      this.stopping.signal.throwIfAborted()
      if (signal?.aborted) throw new Error("Cursor sign-in was cancelled", { cause: error })
      throw error
    } finally {
      await this.release(client)
    }
  }

  /**
   * Signs in with a key from the dashboard. Cursor is asked who the key
   * belongs to before anything is saved, so a mistyped key is refused with
   * Cursor's own reason and the previous key, if any, stays in place.
   */
  async signInWithKey(value: string): Promise<CursorSdkAuthSnapshot> {
    const apiKey = parseCursorApiKey(value)
    const env = await this.options.env()
    const identity = await this.verify({ ...env, CURSOR_API_KEY: apiKey })
    const credential: StoredCursorCredential = {
      version: 1,
      apiKey,
      method: "pasted",
      email: identity.email,
      keyName: identity.apiKeyName,
      savedAt: new Date(this.now()).toISOString(),
    }
    this.stopping.signal.throwIfAborted()
    await this.options.credentials.save(credential)
    hostLog("cursor-sdk", "signed in with a pasted key", { email: identity.email ?? "", keyName: identity.apiKeyName })
    return this.record(this.stateOf("mako", credential))
  }

  /**
   * Forgets Mako's key and the SDK's own file. The host's `CURSOR_API_KEY`
   * and the CLI's keychain key are not Mako's to remove; if either remains,
   * the next status says so and the row shows which is in use.
   */
  async signOut(): Promise<CursorSdkAuthSnapshot> {
    this.stopping.signal.throwIfAborted()
    await this.options.credentials.clear()
    const env = await this.options.env()
    const client = await this.spawn(env, () => undefined)
    try {
      await untilStopped(client.hello(), this.stopping.signal)
      await untilStopped(client.request("logout", undefined), this.stopping.signal)
    } catch (error) {
      this.stopping.signal.throwIfAborted()
      hostWarn("cursor-sdk", "the SDK's own sign-out failed", { error: errorMessage({ error }) })
    } finally {
      await this.release(client)
    }
    hostLog("cursor-sdk", "signed out")
    return this.status(true)
  }

  /**
   * A live session's word that Cursor refused its key. The state flips to
   * signed-out with the reason at once, every window hears it, and the next
   * status re-verifies rather than trusting the remembered answer.
   */
  reportRejected(message: string): void {
    const source = this.snapshot?.state.status === "signed-in" ? this.snapshot.state.source : "mako"
    hostWarn("cursor-sdk", "Cursor rejected the key a session ran under", { source, error: message })
    this.record({ status: "signed-out", problem: { source, message: rejectionText(source) } })
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private async resolve(env: NodeJS.ProcessEnv): Promise<ResolvedKey> {
    if (env[CURSOR_ACCOUNT_ENV] && env.CURSOR_API_KEY) return { source: "account", apiKey: env.CURSOR_API_KEY }
    if (env.CURSOR_API_KEY) return { source: "env", apiKey: env.CURSOR_API_KEY }
    try {
      const credential = await this.options.credentials.load()
      if (credential) return { source: "mako", apiKey: credential.apiKey, credential }
    } catch (error) {
      // A saved selection that cannot be opened must not silently become
      // the CLI/SDK account. An explicit environment override was handled above.
      hostWarn("cursor-sdk", "saved credential unavailable", { error: errorMessage({ error }) })
      throw error
    }
    const cli = await (this.options.cliKey ?? readCursorCliApiKey)()
    if (cli) return { source: "cli", apiKey: cli }
    return { source: "sdk" }
  }

  private async spawn(env: NodeJS.ProcessEnv, onEvent: (event: SdkEvent) => void): Promise<CursorSdkProbeClient> {
    if (this.stopping.signal.aborted) throw new HostStoppingError()
    const spawn = { owner: "cursor-sdk-auth", cwd: process.cwd(), env, onEvent }
    const client = this.options.client ? this.options.client(spawn) : new CursorSdkClient(spawn)
    this.probes.add(client)
    return client
  }

  /** A check's own child, closed and let go. */
  private async release(client: CursorSdkProbeClient): Promise<void> {
    try {
      await client.close(this.stopping.signal.aborted ? 0 : 2_000)
    } finally {
      this.probes.delete(client)
    }
  }

  /** Who a key belongs to, by Cursor's answer; throws the SDK's own error when it is refused. */
  private async verify(env: NodeJS.ProcessEnv, on?: CursorSdkProbeClient): Promise<{ email?: string; apiKeyName: string }> {
    this.stopping.signal.throwIfAborted()
    if (on) return untilStopped(on.request("me", undefined), this.stopping.signal)
    const client = await this.spawn(env, () => undefined)
    try {
      await untilStopped(client.hello(), this.stopping.signal)
      return await untilStopped(client.request("me", undefined), this.stopping.signal)
    } finally {
      await this.release(client)
    }
  }

  private stateOf(source: CursorKeySource, credential?: StoredCursorCredential, identity?: { email?: string; apiKeyName?: string }): CursorSdkAuthState {
    const state: CursorSdkAuthState = { status: "signed-in", source }
    if (credential?.method) state.method = credential.method
    const email = identity?.email ?? credential?.email
    if (email) state.email = email
    const keyName = identity?.apiKeyName ?? credential?.keyName
    if (keyName) state.keyName = keyName
    if (credential?.expiresAt) state.expiresAt = credential.expiresAt
    return state
  }

  private async probe(force: boolean, on?: { client: CursorSdkProbeClient; apiKey: string | undefined }): Promise<CursorSdkAuthSnapshot> {
    const env = await this.options.env()
    let resolved: ResolvedKey
    try {
      resolved = await this.resolve(env)
    } catch (error) {
      if (!(error instanceof CursorCredentialStoreError)) throw error
      return this.record({ status: "signed-out", problem: { source: "mako", message: error.message } })
    }
    this.stopping.signal.throwIfAborted()
    // A running child answers only for the key it runs under.
    const running = on && on.apiKey === resolved.apiKey ? on.client : undefined
    const { refused } = this
    if (!force && !running && refused && refused.apiKey === resolved.apiKey && this.now() - refused.at < CURSOR_SDK_AUTH_REFUSED_MS)
      return this.record({ status: "signed-out", problem: { source: resolved.source, message: rejectionText(resolved.source) } })
    try {
      if (resolved.apiKey) {
        const identity = await this.verify({ ...env, CURSOR_API_KEY: resolved.apiKey }, running)
        return this.record(this.stateOf(resolved.source, resolved.credential, identity))
      }
      // No key of Mako's, the host's or the CLI's: the SDK's own file decides.
      const client = running ?? await this.spawn(env, () => undefined)
      try {
        if (!running) await untilStopped(client.hello(), this.stopping.signal)
        const status = await untilStopped(client.request("authStatus", undefined), this.stopping.signal)
        if (status.status === "logged-in") {
          const state: CursorSdkAuthState = { status: "signed-in", source: "sdk" }
          if (status.email) state.email = status.email
          if (status.apiKeyExpiresAtMs) state.expiresAt = new Date(status.apiKeyExpiresAtMs).toISOString()
          return this.record(state)
        }
      } finally {
        if (!running) await this.release(client)
      }
      return this.record({ status: "signed-out" })
    } catch (error) {
      this.stopping.signal.throwIfAborted()
      if (error instanceof CursorSdkError && error.kind === "authentication") {
        hostWarn("cursor-sdk", "Cursor rejected the key", { source: resolved.source, error: error.message })
        if (resolved.apiKey) this.refused = { apiKey: resolved.apiKey, at: this.now() }
        return this.record({
          status: "signed-out",
          problem: { source: resolved.source, message: rejectionText(resolved.source) },
        })
      }
      // A failed probe is not "signed out": the last verified answer stands
      // and the log names the failure; a fresh host reports it as unchecked.
      hostWarn("cursor-sdk", "auth probe failed", { source: resolved.source, error: errorMessage({ error }) })
      if (this.snapshot) {
        // Backdated so the next `status` re-asks after the retry window, not the full TTL.
        this.snapshot = { state: this.snapshot.state, checkedAt: this.now() - CURSOR_SDK_AUTH_TTL_MS + CURSOR_SDK_AUTH_RETRY_MS }
        return this.snapshot
      }
      // With no answer to keep, it reads as unchecked in the row's words (the log has why) and is asked again after the
      // retry window, as a kept answer is.
      const unreached = this.record({ status: "signed-out", problem: { source: resolved.source, message: CURSOR_UNREACHED } })
      this.snapshot = { state: unreached.state, checkedAt: unreached.checkedAt - CURSOR_SDK_AUTH_TTL_MS + CURSOR_SDK_AUTH_RETRY_MS }
      return this.snapshot
    }
  }

  private record(state: CursorSdkAuthState): CursorSdkAuthSnapshot {
    this.stopping.signal.throwIfAborted()
    const snapshot = { state, checkedAt: this.now() }
    const changed = JSON.stringify(this.snapshot?.state) !== JSON.stringify(state)
    this.snapshot = snapshot
    if (state.status === "signed-in") this.refused = undefined
    if (changed) for (const listener of this.listeners) listener(snapshot)
    return snapshot
  }
}

/** The refusal, said in terms of where the key came from and what fixes it. */
/**
 * Why a key stopped working and what fixes it, by where it came from. Cursor's own words ("401 Unauthorized: …") go to
 * the host's log with each rejection, never into the row.
 */
export function rejectionText(source: CursorKeySource): string {
  switch (source) {
    case "account":
      return "Cursor rejected the selected account's key. It may have expired or been revoked; sign in again in Settings → Agents."
    case "env":
      return "Cursor rejected the CURSOR_API_KEY in Mako's environment. Fix or unset it, then restart Mako."
    case "mako":
      return "Cursor rejected the saved key. It may have expired or been revoked; sign in again."
    case "cli":
      return "Cursor rejected the key cursor-agent is signed in with. Run cursor-agent login again, or sign in here."
    case "sdk":
      return "Cursor rejected the SDK's own stored login. Sign in again."
  }
}

/** A first check of the key that couldn't reach Cursor: not proof it's signed out, so it's asked again soon. */
export const CURSOR_UNREACHED = "Mako couldn't reach Cursor to check the key. It checks again in a moment."
