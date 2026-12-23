import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { CursorSdkClient } from "./client.js"
import type { CursorSdkProbeClient, CursorSdkSpawnOptions } from "./auth.js"
import type { SdkModelListItem } from "./wire.js"

interface CursorSdkModelsOptions {
  env: NodeJS.ProcessEnv
  cwd?: string
  signal?: AbortSignal
  /** Test hook: a client other than the real child. */
  client?(options: CursorSdkSpawnOptions): CursorSdkProbeClient
}

/**
 * The models Cursor's SDK offers this account, asked of a short-lived child.
 * Discovery has no session to piggyback on, so this is its own spawn; the
 * provider-owned cache shares successful lists with startup for an hour.
 * A display refresh asks natively again and concurrent loads share that request.
 */
export async function listCursorSdkModels(options: CursorSdkModelsOptions): Promise<SdkModelListItem[]> {
  options.signal?.throwIfAborted()
  const spawn: CursorSdkSpawnOptions = {
    owner: "cursor-sdk-models",
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    onEvent: () => undefined,
  }
  const client = options.client ? options.client(spawn) : new CursorSdkClient(spawn)
  let closing: Promise<void> | undefined
  const close = () => closing ??= client.close(2_000)
  const abort = () => { void close().catch(() => {}) }
  options.signal?.addEventListener("abort", abort, { once: true })
  if (options.signal?.aborted) abort()
  try {
    await client.hello()
    options.signal?.throwIfAborted()
    const models = (await client.request("models", undefined)).models
    options.signal?.throwIfAborted()
    return models
  } finally {
    options.signal?.removeEventListener("abort", abort)
    await close()
  }
}

/** How long an account's model list stands for a start. A display refresh always asks Cursor again. */
export const CURSOR_ACCOUNT_TTL_MS = 60 * 60_000
/** The SDK's own sign-in, which it reads when no key is in its environment, as on a cloud machine. */
export const CURSOR_SDK_AUTH_FILE = join(".cursor", "sdk", "auth.json")

/**
 * The credential an SDK child runs under, as a key: its `CURSOR_*` settings (a key, an endpoint: another account),
 * and without a key, the SDK's own sign-in file, which is then the credential. The rest of an environment differs
 * between a session and a display read of the same account, and once kept a start and the picker listing the same
 * models side by side, two SDK children at once on a cloud machine (2026-10-20). Undefined when neither says who:
 * the SDK may sign in some other way, so no answer is kept.
 */
async function cursorCredentialScope(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const settings = cursorSettings(env)
  const file = env.CURSOR_API_KEY ? null : await readFile(join(env.HOME ?? homedir(), CURSOR_SDK_AUTH_FILE), "utf8").catch(() => undefined)
  if (file === undefined) return undefined
  return createHash("sha256").update(JSON.stringify([settings, file])).digest("hex")
}

/** An environment's Cursor settings, by name: what, beside the SDK's own sign-in file, says which account a child is. */
export function cursorSettings(env: NodeJS.ProcessEnv): Array<[string, string]> {
  return Object.entries(env).flatMap(([name, value]): Array<[string, string]> => (name.startsWith("CURSOR_") && value !== undefined ? [[name, value]] : [])).sort(([a], [b]) => a.localeCompare(b))
}

/** One request to Cursor that callers share: it's cancelled only once every caller waiting on it has let it go. */
interface SharedLoad<T> {
  promise: Promise<T>
  controller: AbortController
  /** Callers waiting on it; one without a signal waits until it settles. */
  waiting: number
}

interface AccountEntry<T> {
  cached?: { value: T; expiresAt: number }
  pending?: SharedLoad<T>
}

/** Asks Cursor, or answers from what it said for this credential within the hour. */
interface CursorAccountCache<T> {
  /** `load` asks Cursor, under the signal of the request every caller then shares, not any one caller's. */
  (env: NodeJS.ProcessEnv, load: (signal: AbortSignal) => Promise<T>, refresh?: boolean, signal?: AbortSignal): Promise<T>
  /** Drops what this credential's answers were: Cursor refused it. */
  forget(env: NodeJS.ProcessEnv): Promise<void>
}

/**
 * `shared`'s answer for one caller. A caller whose `signal` aborts stops waiting at once, with its own reason, and the
 * others go on waiting; the request is cancelled when the last caller waiting lets it go. It was cancelled with the
 * first caller's, so a picker's read failed beside a start that was cancelled (2026-12-22).
 */
function waitFor<T>(shared: SharedLoad<T>, signal: AbortSignal | undefined): Promise<T> {
  shared.waiting++
  if (!signal) return shared.promise
  return new Promise<T>((resolve, reject) => {
    const leave = () => {
      if (--shared.waiting === 0) shared.controller.abort(signal.reason)
      reject(signal.reason)
    }
    signal.addEventListener("abort", leave, { once: true })
    const settled = () => signal.removeEventListener("abort", leave)
    shared.promise.then((value) => { settled(); resolve(value) }, (error: unknown) => { settled(); reject(error) })
  })
}

/**
 * What Cursor answers an account, shared by display, a start and the start run ahead, per credential scope. Concurrent
 * asks share one request; a refresh asks again; a failure is never kept, and a failed refresh keeps the last answer.
 */
function cursorAccountCache<T>(check: (value: T) => void, now: () => number): CursorAccountCache<T> {
  const entries = new Map<string, AccountEntry<T>>()
  const read = async (env: NodeJS.ProcessEnv, load: (signal: AbortSignal) => Promise<T>, refresh = false, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted()
    const key = await cursorCredentialScope(env)
    signal?.throwIfAborted()
    if (!key) {
      const value = await load(signal ?? new AbortController().signal)
      signal?.throwIfAborted()
      return value
    }
    for (const [key, entry] of entries)
      if (!entry.pending && (!entry.cached || entry.cached.expiresAt <= now())) entries.delete(key)
    let entry = entries.get(key)
    // Every caller let it go: a new one asks again rather than join a request being cancelled.
    if (entry?.pending?.controller.signal.aborted) entry.pending = undefined
    // A display refresh must not hold a launch behind another network call
    // while this exact credential scope still has a valid native result.
    if (!refresh && entry?.cached && entry.cached.expiresAt > now()) return structuredClone(entry.cached.value)
    if (!entry) {
      entry = {}
      if (entries.size >= 4) {
        const settled = [...entries].find(([, entry]) => !entry.pending)
        if (settled) entries.delete(settled[0])
      }
      if (entries.size < 4) entries.set(key, entry)
    }
    let shared = entry.pending
    if (!shared) {
      const current = entry
      const controller = new AbortController()
      const promise = Promise.resolve().then(() => { controller.signal.throwIfAborted(); return load(controller.signal) }).then(value => {
        controller.signal.throwIfAborted()
        check(value)
        return structuredClone(value)
      })
      const started: SharedLoad<T> = { promise, controller, waiting: 0 }
      shared = started
      current.pending = started
      void promise.then(value => {
        current.cached = { value, expiresAt: now() + CURSOR_ACCOUNT_TTL_MS }
        if (current.pending === started) current.pending = undefined
      }, () => {
        if (current.pending === started) current.pending = undefined
        if (!current.pending && (!current.cached || current.cached.expiresAt <= now()) && entries.get(key) === current) entries.delete(key)
      })
    }
    const value = await waitFor(shared, signal)
    signal?.throwIfAborted()
    return structuredClone(value)
  }
  return Object.assign(read, {
    async forget(env: NodeJS.ProcessEnv) {
      const key = await cursorCredentialScope(env)
      if (key) entries.delete(key)
    },
  })
}

/** The models Cursor offers each account. A start asks again before refusing a model the kept list lacks. */
export function createCursorModelCache(now: () => number = Date.now): CursorAccountCache<SdkModelListItem[]> {
  return cursorAccountCache((models) => {
    if (!models.length) throw new Error("Cursor's SDK listed no models for this account")
  }, now)
}
export type CursorModelCache = ReturnType<typeof createCursorModelCache>
