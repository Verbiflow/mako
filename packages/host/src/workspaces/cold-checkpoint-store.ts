import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { cloneFile } from "@mako/lazy/clone-file"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { MoveCheckpointSchema, type MoveCheckpoint } from "@mako/protocol/moves"
import { localWords } from "@mako/protocol/computer-words"
import { hostLog } from "../base/host-log.js"
import type { ColdAccount } from "./cold-worktrees.js"
import { REBUILDABLE } from "./worktree-rebuildable.js"
import type { ColdCapture } from "./cold-worktree-checkpoint.js"
import type { RetiredWorktree, SavedWorktree } from "../contracts/thread-worktrees.js"

/** The account as cold checkpoints reach it, with the read a restore needs. */
export type ColdAccountReader = ColdAccount & { read(sha256: string, file: string): Promise<void> }

/** Past this, the local store takes no more checkpoints and checkouts stay where they are. */
const LOCAL_CHECKPOINTS_MAX_BYTES = 20 * 1024 ** 3
/** A checkpoint no retired worktree names any more (it came back, or its Thread went) is kept this long, then deleted. */
const UNNAMED_KEPT_MS = 7 * 86_400_000

const AboutSchema = z.lazy(() => z.object({
  checkpoint: MoveCheckpointSchema,
  at: z.number(),
  leftOut: z.object({ entries: z.array(z.object({ path: z.string(), why: z.enum(REBUILDABLE) })), count: z.number().int().nonnegative() }).optional(),
}))
type HeldCheckpoint = z.infer<typeof AboutSchema>

const SHA = /^[0-9a-f]{64}$/

/** A checkpoint's record; one a crash cut short reads as nothing, never as a throw. */
function aboutOf(text: string): HeldCheckpoint | undefined {
  try {
    const parsed = AboutSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function digest(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256")
  let bytes = 0
  await pipeline(createReadStream(file), async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) {
      hash.update(chunk)
      bytes += chunk.length
    }
  })
  return { sha256: hash.digest("hex"), bytes }
}

/**
 * Cold Threads' checkpoints on this device (docs/storage.md): each repository's Git bundle, named by its SHA-256, in
 * `folder`, and sent to the account as well when this device is on the cloud plan. A checkpoint counts as held only
 * once it's read back from this disk and hashes to its name: that, not the copy's success, lets a checkout go. A
 * bundle is Git's own compressed pack of the repository's commits, its index and its files as commits, so it costs
 * about what the uncommitted work does compressed; installs and build output are never in it.
 *
 * The local copy is what makes retirement work without the cloud plan, and what a restore reads first: reading the
 * account is the fallback when this disk lost it.
 */
export class ColdCheckpoints implements ColdAccount {
  readonly #folder: string
  readonly #account: () => ColdAccountReader | undefined
  readonly #maxBytes: number
  readonly #now: () => number

  constructor(folder: string, account: () => ColdAccountReader | undefined, options: { maxBytes?: number; now?: () => number } = {}) {
    this.#folder = folder
    this.#account = account
    this.#maxBytes = options.maxBytes ?? LOCAL_CHECKPOINTS_MAX_BYTES
    this.#now = options.now ?? Date.now
  }

  #bundle(sha256: string): string {
    if (!SHA.test(sha256)) throw new Error("A checkpoint is named by its SHA-256.")
    return join(this.#folder, `${sha256}.bundle`)
  }

  async unavailable(): Promise<string | undefined> {
    const { bytes } = await this.totals()
    return bytes >= this.#maxBytes ? localWords("Saved worktrees fill their space on this Mac. Bring one back or delete its Thread to make room.") : undefined
  }

  /** Copies the bundle in under a temporary name and renames it whole; the account gets it too when it can take it. */
  async send(checkpoint: MoveCheckpoint, file: string, leftOut?: ColdCapture["leftOut"]): Promise<void> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    const at = this.#bundle(checkpoint.sha256)
    const part = join(this.#folder, `.${randomUUID()}.part`)
    try {
      await cloneFile(file, part)
      await rename(part, at)
    } finally {
      await rm(part, { force: true })
    }
    const about: HeldCheckpoint = { checkpoint, at: this.#now(), ...leftOut && { leftOut } }
    await writeFile(join(this.#folder, `${checkpoint.sha256}.json`), JSON.stringify(about), { mode: 0o600 })
    const account = this.#account()
    if (account && !await account.unavailable().catch(() => "unknown")) {
      // The account's copy is a second one. Its failure leaves the local copy, which alone authorizes removal.
      await account.send(checkpoint, file).catch((error: Error) => hostLog("storage", "a cold checkpoint stayed only on this Mac", { error: error.message }))
    }
  }

  /** Its size once read back from this disk and hashed to its name; null when it isn't here whole. */
  async heldBytes(sha256: string): Promise<number | null> {
    const read = await digest(this.#bundle(sha256)).catch(() => undefined)
    return read?.sha256 === sha256 ? read.bytes : null
  }

  /** Into `file`: this disk's copy when it reads back whole, else the account's, checked the same way. */
  async read(sha256: string, file: string): Promise<void> {
    if (await this.heldBytes(sha256) !== null) {
      await cloneFile(this.#bundle(sha256), file)
      if ((await digest(file)).sha256 === sha256) return
    }
    const account = this.#account()
    if (!account) throw new Error(localWords("The saved worktree isn't on this Mac, and this Mac isn't connected to the Mako cloud."))
    await account.read(sha256, file)
    if ((await digest(file)).sha256 !== sha256) throw new Error("The saved worktree read back different from what was kept.")
  }

  /** What's held: each checkpoint's record, newest first. */
  async held(): Promise<HeldCheckpoint[]> {
    const names = await readdir(this.#folder).catch((): string[] => [])
    const found: HeldCheckpoint[] = []
    for (const name of names) {
      if (!name.endsWith(".json") || !SHA.test(name.slice(0, -5))) continue
      const text = await readFile(join(this.#folder, name), "utf8").catch(() => "")
      const about = aboutOf(text)
      if (about) found.push(about)
    }
    return found.sort((a, b) => b.at - a.at)
  }

  async totals(): Promise<{ count: number; bytes: number }> {
    let count = 0, bytes = 0
    for (const name of await readdir(this.#folder).catch((): string[] => [])) {
      if (!name.endsWith(".bundle")) continue
      const info = await stat(join(this.#folder, name)).catch(() => undefined)
      if (!info) continue
      count++
      bytes += info.size
    }
    return { count, bytes }
  }

  /** Deletes checkpoints no retired worktree names, once they've been unnamed a week; how many went. */
  async sweep(named: ReadonlySet<string>): Promise<number> {
    let went = 0
    for (const about of await this.held()) {
      const { sha256 } = about.checkpoint
      if (named.has(sha256) || this.#now() - about.at < UNNAMED_KEPT_MS) continue
      await rm(this.#bundle(sha256), { force: true })
      await rm(join(this.#folder, `${sha256}.json`), { force: true })
      went++
    }
    return went
  }
}

/** Retired worktrees as Settings lists them, newest first, with what this Mac holds of each. */
export async function savedWorktrees(rows: readonly RetiredWorktree[], store: ColdCheckpoints, title: (thread: RetiredWorktree["thread"]) => string | undefined): Promise<SavedWorktree[]> {
  const held = new Map((await store.held()).map((about) => [about.checkpoint.sha256, about]))
  return rows.map((row) => {
    const members = row.repositories ?? [row]
    const checkpoints = members.flatMap((member) => member.checkpoint ? [member.checkpoint] : [])
    const name = title(row.thread)
    const branch = members[0]?.branch ?? row.recorded
    return {
      path: row.path, thread: row.thread, at: row.at, ...(name && { title: name }), ...(branch && { branch }),
      checkpointBytes: checkpoints.reduce((sum, checkpoint) => sum + checkpoint.bytes, 0),
      leftOut: checkpoints.flatMap((checkpoint) => held.get(checkpoint.sha256)?.leftOut?.entries ?? []).slice(0, 50),
      leftOutCount: checkpoints.reduce((sum, checkpoint) => sum + (held.get(checkpoint.sha256)?.leftOut?.count ?? 0), 0),
      restorable: checkpoints.every((checkpoint) => held.has(checkpoint.sha256)),
    }
  }).sort((a, b) => b.at - a.at)
}

/** Retired worktrees on record, and how many can come back from this Mac alone: each checkpoint they name is held here. */
export async function retiredCounts(rows: readonly RetiredWorktree[], store: ColdCheckpoints): Promise<{ retired: number; restorable: number }> {
  const held = new Set((await store.held()).map((about) => about.checkpoint.sha256))
  const restorable = rows.filter((row) => (row.repositories ?? [row]).every((member) => !member.checkpoint || held.has(member.checkpoint.sha256))).length
  return { retired: rows.length, restorable }
}
