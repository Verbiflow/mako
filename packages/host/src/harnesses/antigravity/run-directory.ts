import type { Stats } from "node:fs"
import { lstat, mkdir, readdir, readlink, rename, symlink, unlink } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { AGY_RUNS, isAgyRunOf } from "@mako/sessions"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { hostCommand, hostProbe } from "../../base/host-command.js"
import { hostLog, hostWarn } from "../../base/host-log.js"
import { hostStopping } from "../../base/host-stopping.js"
import { errorMessage } from "../../base/error-message.js"
import { onWindows } from "../../base/platform.js"
import { parseTable, parseWindowsTable, PS_ARGS, WINDOWS_TABLE_SCRIPT } from "../../base/process-table.js"
import { windowsPowerShell } from "../../base/system-tools.js"
import { AGY_SHARED_ENTRIES } from "./account-directory.js"

/**
 * What a folder Mako runs a launch in keeps of its own; every other entry links its account's folder. agy 1.5.22
 * resumes, as each of its processes starts (`initialize` alone does it), every conversation its folder's summaries
 * (`conversation_summaries.db`, read once at start into `InterruptedConversationIDs`) say was running or still had
 * background work, and nothing else decides it: no lock, no live check, no flag, no setting. So a second agy on a
 * folder while the first runs a turn calls the model for that conversation unasked and writes into it. Each folder's
 * summaries are its own; a process only ever writes a conversation as running in the folder it runs it in, and every
 * other folder's watcher writes it idle (agy 1.5.22 against a scripted Gemini endpoint, 2026-12-05,
 * `scripts/prove-antigravity-concurrent-turns.ts`). `jetbox_summaries_proto.pb` holds the same summaries, and
 * `jetski_state.pbtxt` agy's state of the folder; `log` is the folder's own so a launch's logs are read where it runs.
 */
const OWN = new Set(["conversation_summaries.db", "conversation_summaries.db-wal", "conversation_summaries.db-shm", "jetbox_summaries_proto.pb", "jetski_state.pbtxt", "log"])
/** The folder of an account's launches that run no turn (a start's warm-up, the model catalog): none is ever running there. */
const IDLE = "idle"
/** How long a folder handed to a launch counts as taken without its agy seen running, for a launch that never spawned. */
const CLAIM_MS = 10 * 60_000
/** The folders handed to each host's launches (`hostStopping`), by name, until their agy exits (`release`). */
const claimsOf = new WeakMap<object, Map<string, { at: number }>>()
const NO_HOST = Object.freeze({})
const Interrupted = z.lazy(() => z.array(z.object({ conversation_id: z.string() })))
const Columns = z.lazy(() => z.array(z.object({ name: z.string() })))

function hostClaims(): Map<string, { at: number }> {
  const scope = hostStopping() ?? NO_HOST
  const held = claimsOf.get(scope) ?? new Map<string, { at: number }>()
  claimsOf.set(scope, held)
  return held
}

/** The app data dirs live agy processes run in, by `--app-data-dir`, any home's; undefined when the table can't be read. */
export type RunningAgyDirectories = () => Promise<ReadonlySet<string> | undefined>

export interface AgyRunDirectory {
  /** The app data dir to launch with: the account's own folder, or one of Mako's beside it. */
  directory: string
  /** Its agy exited: the folder is free again. */
  release(): void
}

/**
 * The app data dir an agy launch of `account` (its folder's name under `gemini`) runs in: the account's own folder
 * while no agy runs there, else a folder of Mako's beside it (`mako-antigravity-runs/<account>/<n>`) that none runs in,
 * every entry but its summaries, state and logs linked to the account's. A launch reopening `resume` takes a free folder
 * that says it was running (agy then resumes it there, as when its agy died, and only there); any other takes a free
 * folder that says nothing of the kind, so a conversation whose agy died is resumed by its own next launch and never in
 * another's; with none, a new folder. Each holds the conversations, sign-in and settings of its account, so a
 * conversation opens with `session/load` in any of them. A launch that runs no turn (`runsNoTurn`: a start's warm-up,
 * the model catalog) runs in a folder of its own where none ever runs, so it resumes nothing.
 */
export async function claimAgyRunDirectory(input: { gemini: string; account: string; resume?: string; runsNoTurn?: boolean; running?: RunningAgyDirectories }): Promise<AgyRunDirectory> {
  const { gemini, account } = input
  if (input.runsNoTurn) {
    const directory = `${AGY_RUNS}/${account}/${IDLE}`
    await prepareAgyRunDirectory(gemini, account, directory)
    return { directory, release() {} }
  }
  const claims = hostClaims()
  const slots = join(gemini, AGY_RUNS, account)
  const made = (await readdir(slots).catch((): string[] => [])).map((name) => `${AGY_RUNS}/${account}/${name}`)
    .filter((name) => isAgyRunOf(account, name) && !name.endsWith(`/${IDLE}`))
  const running = await (input.running ?? runningAgyDirectories)()
  // From here to the claim nothing waits, so two launches never take one folder.
  const now = Date.now()
  for (const [name, claim] of claims) if (now - claim.at > CLAIM_MS && !running?.has(name)) claims.delete(name)
  const candidates = [account, ...new Set([...made, ...[...claims.keys()].filter((name) => isAgyRunOf(account, name))])]
    .sort((a, b) => slotOf(a) - slotOf(b))
  const free = candidates.filter((name) => !running?.has(name) && !claims.has(name) && (name === account || made.includes(name)))
  const interrupted = new Map(free.map((name) => [name, interruptedIn(join(gemini, name, "conversation_summaries.db"))]))
  const resumes = input.resume
  const chosen = (resumes ? free.find((name) => interrupted.get(name)!.includes(resumes)) : undefined)
    ?? free.find((name) => interrupted.get(name)!.every((id) => id === resumes))
    ?? `${AGY_RUNS}/${account}/${Math.max(0, ...candidates.map(slotOf)) + 1}`
  const claim = { at: now }
  claims.set(chosen, claim)
  const release = () => { if (claims.get(chosen) === claim) claims.delete(chosen) }
  if (chosen !== account) {
    const others = interrupted.get(account)?.filter((id) => id !== resumes)
    hostLog("antigravity", "a launch runs beside its account's folder, which another agy runs in or holds a conversation's unfinished turn", {
      account, directory: chosen, ...others?.length && { unfinished: others.length },
    })
    try {
      await prepareAgyRunDirectory(gemini, account, chosen)
    } catch (error) {
      release()
      throw error
    }
  }
  return { directory: chosen, release }
}

/** A folder's place among an account's: its own first, then Mako's by number. */
function slotOf(name: string): number {
  return Number(name.split("/").at(-1)) || 0
}

/** The conversations a folder's summaries say were running, or still had background work, as agy reads them at start. */
function interruptedIn(summaries: string): string[] {
  let opened: ReturnType<typeof openReadOnly> | undefined
  try {
    opened = openReadOnly(summaries, { timeout: 150 })
    const columns = new Set(Columns.parse(opened.database.prepare("PRAGMA table_info(conversation_summaries)").all()).map(({ name }) => name))
    const busy = columns.has("not_fully_idle") ? " OR not_fully_idle" : ""
    return Interrupted.parse(opened.database.prepare(`SELECT conversation_id FROM conversation_summaries WHERE status NOT IN ('', 'CASCADE_RUN_STATUS_IDLE')${busy}`).all())
      .map((row) => row.conversation_id)
  } catch {
    // None yet, or one agy is making: nothing to resume.
    return []
  } finally {
    opened?.database.close()
  }
}

/**
 * Makes `directory` a folder of `account`'s launches: each of the account's entries but `OWN` linked, so its
 * conversations, sign-in, settings, hooks and plugins are the account's. A sign-in agy refreshed there replaced its
 * link with a file (it writes a new one over it); the newer of that and the account's own goes back to the account.
 */
export async function prepareAgyRunDirectory(gemini: string, account: string, directory: string): Promise<void> {
  const own = join(gemini, account)
  const run = join(gemini, directory)
  for (const entry of AGY_SHARED_ENTRIES) await mkdir(join(own, entry), { recursive: true })
  await mkdir(run, { recursive: true })
  for (const name of await readdir(own)) {
    if (OWN.has(name)) continue
    const target = join(own, name)
    const at = join(run, name)
    let found: Stats | null = null
    try {
      found = await lstat(at)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    }
    if (found?.isSymbolicLink()) {
      if (await readlink(at) === target) continue
      await unlink(at)
    } else if (found?.isFile() && (await lstat(target)).isFile()) {
      if (found.mtimeMs > (await lstat(target)).mtimeMs) {
        try {
          await rename(at, target)
        } catch (error) {
          hostWarn("antigravity", "a file agy rewrote in a launch's folder wasn't kept", { name, error: errorMessage({ error }) })
        }
      }
      await unlink(at).catch(() => {})
    } else if (found) {
      // agy made it there before the account had one: it stays that folder's.
      continue
    }
    try {
      await symlink(target, at)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
  }
}

/** The `--app-data-dir` of each agy process running, from the process table: Mako's, another host's, any home's. */
export async function runningAgyDirectories(): Promise<ReadonlySet<string> | undefined> {
  try {
    const rows = onWindows()
      ? parseWindowsTable((await hostCommand(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TABLE_SCRIPT], { maxBuffer: 32 * 1024 * 1024, timeout: 30_000, windowsHide: true })).stdout)
      : parseTable((await hostProbe("ps", [...PS_ARGS], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 32 * 1024 * 1024, timeout: 5_000 })).stdout)
    const directories = new Set<string>()
    for (const { command } of rows) {
      if (!/\sacp(?:\s|$)/.test(command)) continue
      const named = /(?:^|\s)--app[-_]data[-_]dir(?:=|\s+)("[^"]+"|\S+)/.exec(command)?.[1]
      if (named) directories.add(named.replace(/^"|"$/g, ""))
    }
    return directories
  } catch (error) {
    hostWarn("antigravity", "the running agy processes couldn't be read; a launch counts only this host's", { error: errorMessage({ error }) })
    return undefined
  }
}
