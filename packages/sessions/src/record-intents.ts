import { randomUUID } from "node:crypto"
import { readdirSync, readlinkSync } from "node:fs"
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { onLinux, onMac } from "./platform.js"
import { probeLock, processStart, takeLock, type HeldLock } from "./record-locks.js"

/**
 * Who is writing chunks no version names yet.
 *
 * A capture appends chunks to the packs and indexes them, committing as it
 * goes (`RecordStore.slice`), and names them only once the version that
 * holds them is written. A capture cut short (killed, crashed, failed)
 * leaves chunks that nothing names. So the first chunk a capture stores
 * registers an **intent** in the same transaction (`intents`), and every
 * chunk it stores carries that intent (`chunks.intent`). The capture's last
 * transaction deletes the intent with the stamp; a capture that fails marks
 * it `ended`; one whose process died leaves it open.
 *
 * An intent belongs to an **owner**, one open store in one process: its id,
 * pid, start (Linux), the namespace those mean something in (`scope`), and a
 * kernel-held lock (`record-locks.ts`) taken with its first intent and held
 * until the store closes. The repack (`record-repack.ts`) drops an intent's
 * unnamed chunks only once its capture failed or its owner is provably gone.
 */

/** Where owners' locks are named from (on macOS, the lock files). */
export const OWNERS = "owners"
/**
 * An open intent whose owner can't be asked from here (another container's
 * namespace, no lock and a pid that can't be told apart) is taken as
 * abandoned after this long: no capture runs for a week.
 */
const STALE_INTENT_MS = 7 * 24 * 60 * 60_000

export function ownerLockPath(folder: string, owner: string): string {
  return join(folder, OWNERS, `${owner}.lock`)
}

/**
 * Where a pid and an abstract socket name mean one thing: on Linux the
 * machine's name and this process's pid and network namespaces, so an owner
 * in another container sharing the store is never judged by this one's
 * processes; empty elsewhere, where the lock file is the machine's own.
 */
export function processScope(): string {
  if (!onLinux()) return ""
  try {
    return `${hostname()} ${readlinkSync("/proc/self/ns/pid")} ${readlinkSync("/proc/self/ns/net")}`
  } catch {
    // No /proc: the name alone, and the stale rule for what it can't tell apart.
    return hostname()
  }
}

/** One open store's identity as the owner of its captures' intents. */
export class IntentOwner {
  readonly id = randomUUID()
  readonly pid = process.pid
  readonly start = processStart(process.pid)
  readonly scope = processScope()
  private lock: Promise<HeldLock | null> | null = null

  constructor(private readonly folder: string) {}

  /**
   * Takes this owner's lock once, before its first intent commits, and keeps
   * it while the store is open. False where the kernel can't hold one (no
   * abstract socket): the intent says so, and its pid is all that answers.
   */
  async locked(): Promise<boolean> {
    this.lock ??= ownerLock(this.folder, this.id).then(named(this.folder, this.id)).catch(() => null)
    return (await this.lock) !== null
  }

  /** Lets go of the lock, once the store has ended its intents. */
  async release(): Promise<void> {
    const held = await this.lock
    this.lock = null
    if (!held) return
    await held.release()
    if (onMac() || onLinux()) await rm(ownerLockPath(this.folder, this.id), { force: true })
  }
}

/**
 * Where an owner's lock is made and taken on macOS before it has its name (`ownerLock`): named for its process, so a
 * file a crash left there is known by its process being gone (`RecordRepack`'s `clearOwnerLocks`), and never probed.
 */
export function takingPath(folder: string, owner: string, pid = process.pid): string {
  return join(folder, OWNERS, `${owner}.${pid}${TAKING}`)
}

/** The ending of a lock file an owner is still taking (`takingPath`). */
export const TAKING = ".taking"

/**
 * This owner's lock at `ownerLockPath`. On macOS the open that makes the lock file takes its lock (`O_EXLOCK`), but
 * the file is there an instant before it's locked, and a probe opening it then (`probeLock`, which takes what it asks
 * about) would hold it as the owner tries, and the owner, which takes its lock once, would hold none for the store's
 * life. So the file is made and locked under a name no probe asks about (`takingPath`), and given its own once held:
 * a lock goes with its file. Elsewhere nothing can probe a lock before it's held: on Linux a probe only connects, and
 * on Windows the open that makes the file holds it with no sharing.
 */
async function ownerLock(folder: string, owner: string): Promise<HeldLock | null> {
  const path = ownerLockPath(folder, owner)
  if (!onMac()) return takeLock(path)
  const taking = takingPath(folder, owner)
  const lock = await takeLock(taking)
  if (!lock) return null
  try {
    await rename(taking, path)
    return lock
  } catch (error) {
    await lock.release()
    await rm(taking, { force: true })
    throw error
  }
}

/**
 * On Linux a lock is a socket, with no file to find it by: a file of the lock's name says an owner holds one, so
 * `heldByAnother` finds it as it does a lock file elsewhere. Made once the lock is held, gone when it's let go. A lock
 * whose file can't be made is let go of at once: held unseen, it would say to a sweep from outside that nothing holds
 * the store, and its owner's intents are judged by its pid instead, as where no lock can be taken.
 */
function named(folder: string, owner: string): (lock: HeldLock | null) => Promise<HeldLock | null> {
  return async (lock) => {
    if (!lock || !onLinux()) return lock
    try {
      await mkdir(join(folder, OWNERS), { recursive: true })
      await writeFile(ownerLockPath(folder, owner), "")
      return lock
    } catch (error) {
      await lock.release()
      throw error
    }
  }
}

/** An owner's lock another open store holds (`held`), or one the kernel can't be asked about (`unknown`). */
export interface OwnerLock {
  readonly path: string
  readonly standing: "held" | "unknown"
}

/**
 * The owners' locks of the store in `folder` but owner `except`'s, as a sweep from outside a running host sees them
 * (`records supersede`). A host that captured or pushed, in this process or another, holds its lock until it closes
 * (`IntentOwner.locked`), and its pushes keep what they carry only in its own memory (`RecordStoreCore.pushing`), so a
 * sweep while one holds the store would drop a version one carries.
 *
 * `held` asks the kernel about each lock, which may take a turn of the loop (a socket on Linux), so the store's own
 * turn can't wait for it. A host that locks, pins and captures after it answered and before the sweep's next turn
 * began would go unseen, and a host's capture holding the write lock makes that wait as long as its transaction. So
 * the sweep's turn also asks `named`, in its transaction, with no kernel to ask: every owner's lock file exists before
 * its first pin, and a capture superseding a pinned version commits before the turn's transaction can begin, so a
 * lock named since `held` answered is seen there.
 */
export class OwnersWatch {
  readonly #owners: string
  readonly #except: string
  /** Each lock's name `held` read and judged free, as of its last answer. */
  #judged = new Set<string>()

  constructor(folder: string, except: string) {
    this.#owners = join(folder, OWNERS)
    this.#except = `${except}.lock`
  }

  /**
   * The first lock another open store may hold now: `held`, or `unknown` when the kernel can't be asked about it (a
   * file this account can't open, or no local sockets here). A lock file its owner left is free, and stays: taking it
   * again makes the same file, so removing it could part a holder from its name.
   */
  async held(): Promise<OwnerLock | null> {
    const names = this.#locks(await readdir(this.#owners).catch(() => []))
    this.#judged = new Set(names)
    for (const name of names) {
      const path = join(this.#owners, name)
      const standing = await probeLock(path)
      if (standing !== "free") return { path, standing }
    }
    return null
  }

  /** A lock named since `held` last answered, read at once: the path of the first, or null. */
  named(): string | null {
    let names: string[]
    try {
      names = readdirSync(this.#owners)
    } catch {
      return null
    }
    const named = this.#locks(names).find((name) => !this.#judged.has(name))
    return named === undefined ? null : join(this.#owners, named)
  }

  #locks(names: string[]): string[] {
    return names.filter((name) => name.endsWith(".lock") && name !== this.#except)
  }
}

/** The first lock of the store in `folder` but owner `except`'s that another open store may hold now (`OwnersWatch`). */
export function heldByAnother(folder: string, except: string): Promise<OwnerLock | null> {
  return new OwnersWatch(folder, except).held()
}

export const IntentRowSchema = z.lazy(() => z.object({
  id: z.number(),
  owner: z.string(),
  scope: z.string(),
  pid: z.number(),
  start: z.number().nullable(),
  locked: z.number(),
  session: z.string(),
  began: z.number(),
  ended: z.number().nullable(),
}))
export type IntentRow = z.infer<typeof IntentRowSchema>

/**
 * What an intent's capture is now. `failed` and `gone` let the repack drop
 * what it stored and no version names; `running` and `unknown` keep it.
 */
export interface IntentStanding {
  state: "running" | "failed" | "gone" | "unknown"
  reason: string
}

export const droppable = (standing: IntentStanding | undefined): boolean => standing?.state === "failed" || standing?.state === "gone"

/** Whether no process has `pid`. EPERM means another user's process has it: alive. */
export function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH"
  }
}

/**
 * Whether `pid` is the process that took the intent: alive and, where the
 * platform says when it started (Linux), started then. Null when only its
 * being alive is known.
 */
function sameProcess(pid: number, start: number | null): boolean | null {
  if (processGone(pid)) return false
  const now = start === null ? null : processStart(pid)
  if (start === null || now === null) return null
  return now === start
}

/**
 * The intent's capture as this process can prove it: failed, its owner gone
 * (the owner's lock free and its pid not the same process), running (the
 * lock held, or the pid still the same process), or unknown (another
 * namespace, or nothing to ask). Proof only: what can't be proven is kept,
 * until `STALE_INTENT_MS`.
 */
export async function intentStanding(folder: string, intent: IntentRow, now = Date.now()): Promise<IntentStanding> {
  if (intent.ended !== null) return { state: "failed", reason: `its capture failed at ${new Date(intent.ended).toISOString()} and named none of these` }
  const stale = now - intent.began >= STALE_INTENT_MS
  if (intent.scope !== processScope())
    return stale
      ? { state: "gone", reason: `taken in another namespace or machine (${intent.scope || "no scope"}) over a week ago; no capture runs that long` }
      : { state: "unknown", reason: `taken in another namespace or machine (${intent.scope || "no scope"}), whose processes this one can't see` }
  const same = sameProcess(intent.pid, intent.start)
  const lock = intent.locked ? await probeLock(ownerLockPath(folder, intent.owner)) : "unknown"
  if (lock === "held") return { state: "running", reason: `pid ${intent.pid} holds its owner's lock` }
  if (lock === "free") {
    if (same === true) return { state: "running", reason: `its owner's lock is free, but pid ${intent.pid} is still the process that took it` }
    // Where only being alive is known (macOS), the lock is the proof: the kernel let go of it with the process, and a pid can be reused.
    return { state: "gone", reason: same === false ? `its owner's lock is free and pid ${intent.pid} has exited` : `its owner's lock is free: pid ${intent.pid} ended, or closed the store` }
  }
  if (same === false) return { state: "gone", reason: `pid ${intent.pid} ${intent.start === null ? "has exited" : "has exited, or is another process now"}${intent.locked ? "" : " (it held no lock)"}` }
  if (stale) return { state: "gone", reason: `begun over a week ago, and pid ${intent.pid} can't be told from another process; no capture runs that long` }
  return { state: same === true ? "running" : "unknown", reason: intent.locked ? `its owner's lock can't be asked here; pid ${intent.pid} still runs` : `it held no lock; pid ${intent.pid} still runs` }
}
