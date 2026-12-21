import { mkdir, readdir, readFile, readlink, rename, stat, unlink } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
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
import { publishFile } from "../../base/published-files.js"
import { entryAt, linkDirectory, linkFile } from "../../base/links.js"
import { accountRuns, versionOf, keepRefresh, preparing, privateDirectory, SIGN_IN_FILE } from "./links.js"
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
const LinkedFiles = z.lazy(() => z.record(z.string(), z.string()))
const Columns = z.lazy(() => z.array(z.object({ name: z.string() })))

function hostClaims(): Map<string, { at: number }> {
  const scope = hostStopping() ?? NO_HOST
  const held = claimsOf.get(scope) ?? new Map<string, { at: number }>()
  claimsOf.set(scope, held)
  return held
}

/** The app data dirs live agy processes run in, by `--app-data-dir`, any home's; undefined when the table can't be read. */
type RunningAgyDirectories = () => Promise<ReadonlySet<string> | undefined>

interface AgyRunDirectory {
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
  const processes = await (input.running ?? runningAgyDirectories)()
  const running = onWindows() && processes ? new Set([...processes].map((name) => name.replaceAll("\\", "/").toLowerCase())) : processes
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
 * link with a file. On Windows remember which file was linked so replacing the account's file
 * won't bring an older sign-in back when the launch folder is reused.
 */
export async function prepareAgyRunDirectory(gemini: string, account: string, directory: string): Promise<void> {
  if (!isAgyRunOf(account, directory)) throw new Error("Invalid Antigravity run directory.")
  await preparing(gemini, account, async () => {
    const own = join(gemini, account)
    const run = join(await accountRuns(gemini, account), basename(directory))
    await privateDirectory(own)
    for (const entry of AGY_SHARED_ENTRIES) await mkdir(join(own, entry), { recursive: true })
    await privateDirectory(run)
    const record = join(dirname(run), `.${basename(run)}.links`)
    const saved = onWindows() && await entryAt(record) ? await readFile(record, "utf8") : undefined
    const previous = saved === undefined ? {} : LinkedFiles.parse(JSON.parse(saved))
    const linked: Record<string, string> = {}
    const names = new Set(await readdir(own))
    for (const name of names) {
      if (OWN.has(name)) continue
      const target = join(own, name)
      const at = join(run, name)
      // Follow the account's own junctions when deciding which kind of link to create.
      if (onWindows() && (await stat(target)).isDirectory()) {
        const found = await entryAt(at)
        if (!found || found.isSymbolicLink()) await linkDirectory(target, at)
        continue
      }
      if (onWindows()) linked[name] = await linkWindowsFile(target, at, previous[name])
      else await linkPosixFile(target, at)
    }
    if (onWindows()) {
      // A hard link would otherwise keep a removed sign-in usable after sign-out.
      for (const name of await readdir(run)) {
        if (!names.has(name) && (name === SIGN_IN_FILE || Object.hasOwn(previous, name))) await unlink(join(run, name))
      }
      const updated = JSON.stringify(linked)
      if (saved !== updated) await publishFile(record, updated, { mode: 0o600, foreignFolder: true })
    }
  })
}

async function linkWindowsFile(target: string, at: string, previous: string | undefined): Promise<string> {
  const source = await entryAt(target)
  if (!source?.isFile()) throw new Error("Antigravity's account entry isn't a regular file.")
  const found = await entryAt(at)
  if (found?.isFile() && found.dev === source.dev && found.ino === source.ino) return versionOf(found)
  if (found) {
    // An old hard link may have outlived a new login. Never copy it over the account.
    await keepRefresh(target, at, previous)
    if (await entryAt(at)) await unlink(at)
  }
  await linkFile(target, at)
  const linked = await entryAt(at)
  if (!linked?.isFile()) throw new Error("Antigravity's linked file is missing.")
  return versionOf(linked)
}

async function linkPosixFile(target: string, at: string): Promise<void> {
  const found = await entryAt(at)
  if (found?.isSymbolicLink()) {
    if (await readlink(at) === resolve(target)) return
    await unlink(at)
  } else if (found?.isFile()) {
    const source = await entryAt(target)
    if (!source?.isFile()) return
    if (found.mtimeNs > source.mtimeNs) await rename(at, target)
    else await unlink(at)
  } else if (found) return
  try { await linkFile(target, at) }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST" && await readlink(at) === resolve(target))) throw error
  }
}

/** The `--app-data-dir` of each agy process running, from the process table: Mako's, another host's, any home's. */
async function runningAgyDirectories(): Promise<ReadonlySet<string> | undefined> {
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
