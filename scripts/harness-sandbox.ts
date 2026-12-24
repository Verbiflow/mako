import "./lib/harness-launch-guard.mjs"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, realpath } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { ACCOUNT_VARIABLE, withoutAccounts } from "./lib/account-variables.mjs"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { HARNESS_FOLDERS, PROFILE_VARIABLES, inside, profileEnv } from "./lib/sealed-profile.ts"

/**
 * A harness run sealed off from the person's own: a throwaway home and
 * project, no credentials or endpoints from this shell, temporary files
 * beside the home. Shared by the scripts that run real harness CLIs against
 * a local stand-in for their model.
 */

export const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

/** Credentials, endpoints and homes a harness would otherwise take from this shell (`ACCOUNT_VARIABLE`), and Mako's own. */
const fromThisShell = (name: string) => ACCOUNT_VARIABLE.test(name) || name.startsWith("MAKO_")
/** Every folder a sealed run must name inside its sandbox. */
const SEALED = [...PROFILE_VARIABLES, "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"] as const

/**
 * A sealed home's own variables: its profile (`profileEnv`) and the XDG folders under it. Claude's config folder is
 * left to default: Claude Code finds the home through Node, which reads `USERPROFILE`, and a `CLAUDE_CONFIG_DIR`
 * would move its state file away from `~/.claude.json`, where a run's setup writes it as the person's would be.
 * Makes the folders a harness requires to exist.
 */
export async function sealedHomeEnv(home: string): Promise<NodeJS.ProcessEnv> {
  const env = {
    ...profileEnv(home),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
  }
  for (const folder of [env.APPDATA, env.LOCALAPPDATA, env.CODEX_HOME, env.GROK_HOME]) await mkdir(folder, { recursive: true })
  return env
}

export interface Sandbox {
  root: string
  home: string
  project: string
  env: NodeJS.ProcessEnv
  /** Replaces the sandbox's paths, plain or URL-encoded, ids and today's date, so descriptions that name a session's folder or the month hash the same every run. */
  scrub: (text: string) => string
}

/** Runs `work` in a sandbox named `<prefix>-<harness>-…`, removed afterwards. */
export async function sandboxed<T>(prefix: string, harness: string, work: (sandbox: Sandbox) => Promise<T>): Promise<T> {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${prefix}-${harness}-`)))
  const home = join(root, "home")
  const project = join(root, "project")
  await mkdir(join(project, ".git"), { recursive: true })
  // Codex sets up nothing in a home that sits inside TMPDIR, so temporary files get a sibling folder.
  await mkdir(join(root, "tmp"))
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(withoutAccounts(process.env)).filter(([name]) => !name.startsWith("MAKO_")))
  Object.assign(env, await sealedHomeEnv(home), { TMPDIR: join(root, "tmp") })
  assertSealed(env, root, `${prefix} ${harness}`)
  const unprivate = root.replace(/^\/private/, "")
  try {
    const paths = [root, unprivate].flatMap((path) => [path, encodeURIComponent(path)])
    const scrub = (text: string) => paths.reduce((scrubbed, path) => scrubbed.replaceAll(path, "<sandbox>"), text)
      .replace(UUID, "<id>")
      .replaceAll(new Date().toISOString().slice(0, 10), "<today>")
      .replaceAll(new Date().toLocaleString("en-US", { month: "long", year: "numeric" }), "<this month>")
    return await work({ root, home, project, env, scrub })
  } finally {
    // A harness can still be writing there, as Codex clones its plugins in the background.
    await removeScratch(root)
  }
}

/**
 * Refuses an environment a harness could reach the person's own Mako or
 * homes from: a variable naming their Mako session, Thread or host (a
 * harness run with `MAKO_SESSION_ID` from a Thread's shell is linked to that
 * Thread as a Fin of it), a home, profile or harness folder outside the
 * sandbox, or one of `SEALED` unset, which on Windows means the person's own.
 */
export function assertSealed(env: NodeJS.ProcessEnv, root: string, what: string): void {
  const required: ReadonlySet<string> = new Set(SEALED)
  const folders: ReadonlySet<string> = new Set([...SEALED, ...HARNESS_FOLDERS])
  const inherited = Object.keys(env).filter((name) => fromThisShell(name) && !folders.has(name))
  if (inherited.length) throw new Error(`${what}: refused, its environment still holds ${inherited.sort().join(", ")} from this shell`)
  for (const name of folders) {
    const value = env[name]
    if (value === undefined && !required.has(name)) continue
    if (!value || !inside(value, root)) throw new Error(`${what}: refused, its ${name} (${value ?? "unset"}) is outside its sandbox (${root})`)
  }
}

/** Sessions named after a sandbox in the person's own stores, which a harness that ignored the sandbox would leave. */
export async function strayStores(prefix: string): Promise<string[]> {
  const stray: string[] = []
  for (const store of [join(homedir(), ".claude", "projects"), join(homedir(), ".grok", "sessions")]) {
    if (!existsSync(store)) continue
    for (const entry of await readdir(store)) if (entry.includes(`${prefix}-`)) stray.push(join(store, entry))
  }
  return stray
}

export const RpcMessage = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
}).loose()
export type RpcMessage = z.infer<typeof RpcMessage>

interface RpcOutgoing {
  id?: number | string
  method?: string
  params?: JsonObject
  result?: JsonObject
  error?: { code: number; message: string }
}

export interface RpcPeerOptions {
  jsonrpc: boolean
  timeoutMs: number
  /** What the refusal of an unanswered request says. */
  refusal: string
  /** Every message the child sends that names a method, requests included. */
  received: (message: RpcMessage) => void
  /** The result for a request the child makes; undefined refuses it. */
  answer?: (message: RpcMessage) => JsonObject | undefined
}

/** One line-delimited JSON-RPC peer over a child's stdio. */
export function rpcPeer(child: ChildProcessWithoutNullStreams, options: RpcPeerOptions) {
  let stderr = ""
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2_000) })
  const failure = (what: string) => new Error(`${what}${stderr.trim() ? `; its stderr ends: ${stderr.trim().slice(-600)}` : ""}`)
  const replies = new Map<number | string, { method: string; resolve: (message: RpcMessage) => void; reject: (error: Error) => void }>()
  const send = (message: RpcOutgoing) => child.stdin.write(`${JSON.stringify(options.jsonrpc ? { jsonrpc: "2.0", ...message } : message)}\n`)
  const lines = createInterface({ input: child.stdout })
  lines.on("line", (line) => {
    let json: unknown
    try { json = JSON.parse(line) } catch { return }
    const message = RpcMessage.parse(json)
    if (message.method) options.received(message)
    if (message.method && message.id !== undefined) {
      const result = options.answer?.(message)
      send(result ? { id: message.id, result } : { id: message.id, error: { code: -32601, message: options.refusal } })
    } else if (!message.method && message.id !== undefined) {
      const reply = replies.get(message.id)
      replies.delete(message.id)
      if (message.error !== undefined) reply?.reject(new Error(JSON.stringify(message.error).slice(0, 300)))
      else reply?.resolve(message)
    }
  })
  child.once("exit", (code, signal) => {
    for (const reply of replies.values()) reply.reject(failure(`it exited (${signal ?? code}) before answering`))
    replies.clear()
  })
  let next = 0
  return {
    /** At the current line, even when the answer and the next notification arrive in the same read. */
    pending(method: string): boolean {
      for (const reply of replies.values()) if (reply.method === method) return true
      return false
    },
    /** The answer's `result`. */
    call: (method: string, params: JsonObject) => new Promise<RpcMessage["result"]>((resolve, reject) => {
      const id = ++next
      const timer = setTimeout(() => { replies.delete(id); reject(failure(`no answer to ${method} within ${options.timeoutMs / 1000}s`)) }, options.timeoutMs)
      replies.set(id, { method, resolve: (message) => { clearTimeout(timer); resolve(message.result) }, reject: (error) => { clearTimeout(timer); reject(error) } })
      send({ id, method, params })
    }),
    notify: (method: string, params?: JsonObject) => send(params ? { method, params } : { method }),
    close: () => lines.close(),
  }
}

export async function stop(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((resolve) => child.once("exit", resolve))
  child.kill("SIGTERM")
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000)
  await exited
  clearTimeout(timer)
}
