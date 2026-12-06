import { hostCommand } from "../../base/host-command.js"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { openCodeDatabasePaths } from "@mako/sessions"
export { openCodeDatabasePaths } from "@mako/sessions"
import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { resolveExecutable } from "../../base/executable.js"
import { pinnedExecutable } from "../pinned-builds.js"
import { OPENCODE_OLDEST, openCodeVersionProblem } from "./version.js"
import { openCodeSessionOpening, openCodeStoreHoldsSession } from "./resume.js"

export interface OpenCodeInstallation {
  command: string
  generation: "v2"
}

/** Candidate discovery is not evidence of the executable's generation. */
function executableCandidates(env: NodeJS.ProcessEnv): string[] {
  if (env.OPENCODE_BIN_PATH) return [env.OPENCODE_BIN_PATH]
  // In a host, Mako's own copy, and only it (`docs/pinned-harness-builds.md`).
  const pinned = pinnedExecutable("opencode", env)
  if (pinned !== undefined) return pinned ? [pinned] : []
  const installed = ["opencode2", "opencode"]
    .map((name) => resolveExecutable(name, env))
    .filter((path) => path !== null)
  return [
    env.OPENCODE2_BIN_PATH ?? join(homedir(), ".opencode", "bin", "opencode2"),
    join(homedir(), ".opencode", "bin", "opencode"),
    ...installed,
  ]
}

export function openCodeExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  return executableCandidates(env).find(command => existsSync(command)) ?? null
}

const run = hostCommand

/** A machine still starting its harnesses can take seconds to start one more process. */
const VERSION_TIMEOUT_MS = 8_000

interface ReadVersion {
  mtimeMs: number
  ctimeMs: number
  size: number
  version: Promise<string>
}

/** Each executable's reported version, read again once the file changes. A host keeps one for all its OpenCode runs. */
export class OpenCodeVersions {
  readonly #read = new Map<string, ReadVersion>()

  async of(command: string, env: NodeJS.ProcessEnv): Promise<string> {
    const { mtimeMs, ctimeMs, size } = await stat(command)
    const held = this.#read.get(command)
    if (held && held.mtimeMs === mtimeMs && held.ctimeMs === ctimeMs && held.size === size) return held.version
    const read: ReadVersion = {
      mtimeMs, ctimeMs, size,
      version: run(command, ["--version"], { env, timeout: VERSION_TIMEOUT_MS, maxBuffer: 4_096 }).then(({ stdout }) => stdout.trim()),
    }
    this.#read.set(command, read)
    read.version.catch(() => { if (this.#read.get(command) === read) this.#read.delete(command) })
    return read.version
  }
}

/** How `execFile` marks a process it killed for running past its timeout. */
const KilledSchema = z.lazy(() => z.object({ killed: z.literal(true) }))

function unreported(command: string, cause: unknown): string {
  const reason = KilledSchema.safeParse(cause).success
    ? `it didn't answer within ${VERSION_TIMEOUT_MS / 1_000} s`
    : cause instanceof Error ? cause.message : String(cause)
  return `OpenCode at ${command} did not report its version: ${reason}`
}

/**
 * The first installed OpenCode Mako supports. Execution checks the binary
 * itself; a wrapper's filename is not a version. One Mako can't run is
 * passed over for another, and named when none is left.
 */
export async function resolveOpenCodeInstallation(
  env: NodeJS.ProcessEnv = process.env,
  versions: OpenCodeVersions = new OpenCodeVersions()
): Promise<OpenCodeInstallation> {
  const candidates = executableCandidates(env)
  let refused: string | undefined
  for (const command of new Set(candidates)) {
    if (!existsSync(command)) continue
    let version: string
    try {
      version = await versions.of(command, env)
    } catch (error) {
      if (env.OPENCODE_BIN_PATH) throw new Error(unreported(command, error), { cause: error })
      refused ??= unreported(command, error)
      continue
    }
    const problem = openCodeVersionProblem(version)
    if (!problem) return { command, generation: "v2" }
    if (env.OPENCODE_BIN_PATH) throw new Error(problem)
    refused ??= problem
  }
  throw new Error(refused ?? `OpenCode is not installed. Install OpenCode ${OPENCODE_OLDEST} or newer, or configure OPENCODE_BIN_PATH.`)
}

/**
 * The one configured store path that holds this session's row. A session
 * with inputs still waiting is found too: where it lives is not whether it
 * can be loaded.
 */
export async function locateOpenCodeSession(stores: NativeStores, sessionId: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const paths = openCodeDatabasePaths(env).flatMap(database => [
    `${database}#${encodeURIComponent(sessionId)}`,
    `${database}#v2:${encodeURIComponent(sessionId)}`,
  ])
  const holds = await Promise.all(paths.map(path => openCodeStoreHoldsSession(stores, path, sessionId)))
  const matches = paths.filter((_, index) => holds[index])
  if (matches.length > 1)
    throw new Error("More than one OpenCode native store matches this session. Its exact source is required.")
  if (!matches.length) throw new Error("The OpenCode native session could not be resolved in the configured stores.")
  return matches[0]!
}

/** The session's store path, once its record can be loaded; anything else is refused. */
export async function verifyOpenCodeSession(
  stores: NativeStores,
  sessionId: string,
  nativePath?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  if (nativePath && !openCodeDatabasePaths(env).some(database => nativePath.startsWith(`${database}#`)))
    throw new Error("The saved OpenCode session belongs to a different native store configuration.")
  const path = nativePath ?? await locateOpenCodeSession(stores, sessionId, env)
  const opening = await openCodeSessionOpening(stores, path, sessionId)
  if (opening.kind === "unavailable") throw new Error(opening.reason)
  return path
}
