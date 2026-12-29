import { createHash, randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { diskFiles } from "../base/physical-files.js"
import { relativeInFolder } from "../base/real-folders.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout } from "../contracts/thread-worktrees.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import { family } from "./done-checkout.js"
import { Protection } from "./done-retirement.js"
import { fixtureIdentity, INDEX_NOTE, INDEX_PREFIX, IndexOwner, indexSample } from "./index-fixture.js"
import { recoveryFolder } from "./retirement-tree.js"
import { ConversationIdSchema, ReceiptSchema } from "./worktree-receipts.js"
import type { ThreadScratch } from "./thread-scratch.js"

const { lstat, opendir, readFile, realpath, rename, rmdir } = diskFiles
type Deps = Parameters<typeof family>[0] & {
  worktrees: { root: string }
  scratch: ThreadScratch
  settled(): Promise<void>
  using(path: string, thread: ThreadId): Promise<boolean>
  openFiles(path: string): Promise<string[]>
  changed(thread: ThreadId): void
}

async function exists(path: string) {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return false
  })
}

/** A move can be between its intent and its new checkout, before the store shows a worktree. */
async function moves(root: string, conversations: readonly string[]) {
  const folder = join(root, "receipts")
  const records = []
  let remaining = 1024 * 1024
  for (const key of conversations) {
    const file = join(folder, ConversationIdSchema.parse(key) + ".json")
    if (!await exists(file)) continue
    const info = await lstat(file)
    remaining -= info.size
    if (!info.isFile() || remaining < 0 || info.nlink !== 1 || await realpath(file) !== file)
      throw new Protection("A move receipt could not be verified.")
    const text = await readFile(file, "utf8")
    const receipt = ReceiptSchema.parse(JSON.parse(text))
    if (receipt.conversation !== key || receipt.state !== "ready" || receipt.moving || receipt.unmoved !== undefined ||
      receipt.moved || receipt.untold?.length) throw new Protection("A related checkout move needs review.")
    records.push(createHash("sha256").update(text).digest("hex"))
  }
  return records
}

async function names(path: string) {
  const result: string[] = []
  for await (const entry of await opendir(path)) {
    if (result.length >= 128) throw new Protection("Too many scratch files to verify together.")
    if (entry.name === ".keep") throw new Protection("A .keep file protects this scratch.")
    if (recoveryFolder(entry.name)) throw new Protection("An earlier cleanup needs review.")
    result.push(entry.name)
  }
  return result.sort()
}

const MAX_BYTES = 128 * 1024 * 1024
const changed = "The benchmark fixture changed or contains other files."

async function verify(path: string, thread: ThreadId, generation: string, before: number, budget: { left: number }) {
  const folder = await lstat(path, { bigint: true }), root = await lstat(dirname(path), { bigint: true })
  if (!folder.isDirectory() || folder.birthtimeNs <= 0n || folder.dev !== root.dev || await realpath(path) !== path)
    throw new Protection(changed)
  const entries = await names(path)
  const file = async (name: string) => {
    const info = await lstat(join(path, name), { bigint: true })
    if (!info.isFile() || info.dev !== root.dev || info.nlink !== 1n || info.birthtimeNs <= 0n ||
      info.ctimeMs > before || info.uid !== root.uid) throw new Protection(changed)
    return info
  }
  const note = await file(INDEX_NOTE)
  if (note.size > 1024n || !entries.includes("index")) throw new Protection(changed)
  const text = await readFile(join(path, INDEX_NOTE), "utf8")
  const owner = IndexOwner.parse(JSON.parse(text))
  if (owner.thread !== thread || owner.generation !== generation || owner.root !== fixtureIdentity(root) ||
    owner.folder !== fixtureIdentity(folder) || JSON.stringify(owner) !== text) throw new Protection(changed)
  try {
    process.kill(owner.pid, 0)
    throw new Protection("The fixture creator is still running.")
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
  budget.left -= owner.bytes * (entries.length - 1)
  if (budget.left < 0) throw new Protection("Too much scratch to verify together.")
  const expected = indexSample(generation, owner.bytes)
  const files = []
  let allocated = 0
  for (const name of entries) {
    if (name !== INDEX_NOTE && !/^(index|(plain|kept)-\d{1,6})$/.test(name)) throw new Protection(changed)
    const info = await file(name)
    if (name !== INDEX_NOTE && (Number(info.size) !== owner.bytes || !(await readFile(join(path, name))).equals(expected)))
      throw new Protection(changed)
    allocated += Number(info.blocks) * 512
    files.push({ name, identity: fixtureIdentity(info), ctime: String(info.ctimeNs) })
  }
  return { files, allocated, text, folder: owner.folder }
}

/** Done verifies only registered synthetic inputs. Nothing authorizes a recursive removal of a scratch root. */
export async function inspectDoneScratch(deps: Deps, thread: ThreadId, mark?: ThreadMarkEntry) {
  const { scratch } = deps
  const before = mark?.statusAt ?? Infinity
  const policy = await scratch.settings()
  if (mark && policy.mode !== "remove") throw new Protection("Automatic scratch removal is off.")
  const checkRoot = async (id: ThreadId) => {
    const path = scratch.path(id)
    if (await exists(join(dirname(path), ".keep")) || await exists(join(path, ".keep")))
      throw new Protection("A .keep file protects this Thread.")
    for (const row of deps.store.worktrees()) {
      if (row.thread === id && await exists(join(worktreeCheckout(row), ".keep"))) throw new Protection("A .keep file protects this Thread.")
    }
    if (!await exists(path)) return
    const record = await scratch.doneRoot(id)
    if (!record) throw new Protection("Legacy or unregistered scratch stays on this device.")
    if (record.usedAt > before) throw new Protection("Scratch was used after Done.")
    return record
  }
  const parentRecord = await checkRoot(thread)
  family(deps, thread, 32)
  await deps.settled()
  const activity = family(deps, thread, 32)
  if (activity[0]?.id !== thread || activity.some(state => state.at === undefined || state.at > before ||
    (state.edge && (state.edge.closedAt ?? Infinity) > before))) throw new Protection("A related Thread is active or changed after Done.")
  const conversations = activity.flatMap(state => state.sessions.flat())
  if (conversations.length > 128) throw new Protection("Too many conversations to verify together.")
  const receipts = await moves(deps.worktrees.root, conversations)
  const current = () => {
    if (!isDeepStrictEqual(family(deps, thread, 32), activity)) throw new Protection("Scratch ownership changed.")
  }
  const guard = async (id: ThreadId, path: string, target: string) => {
    const settings = await scratch.settings()
    if (!isDeepStrictEqual(policy, settings) || activity.some(state => settings.kept.includes(state.id)))
      throw new Protection("Your scratch retention settings keep these files.")
    if ((await deps.openFiles(target)).some(file => relativeInFolder(path, file) !== undefined) || await deps.using(path, id))
      throw new Protection("A process or conversation has scratch open.")
  }
  const budget = { left: MAX_BYTES }
  const plans: Array<{
    id: ThreadId
    path: string
    root: string
    generation: string
    record: Awaited<ReturnType<ThreadScratch["doneRoot"]>>
    evidence: Awaited<ReturnType<typeof verify>>
  }> = []
  let allocatedBytes = 0
  for (const { id } of activity) {
    const root = scratch.path(id), record = await checkRoot(id)
    if (!record) continue
    for (const name of await names(root)) {
      if (!name.startsWith(INDEX_PREFIX)) continue
      if (plans.length >= 8) throw new Protection("Too many fixtures to verify together.")
      const path = join(root, name), generation = name.slice(INDEX_PREFIX.length)
      const evidence = await verify(path, id, generation, before, budget)
      await guard(id, root, path)
      current()
      allocatedBytes += evidence.allocated
      plans.push({ id, path, root, generation, record, evidence })
    }
  }
  if (!plans.length) throw new Protection("No verified temporary fixtures. Legacy files and other outputs stay.")
  const generation = createHash("sha256").update(JSON.stringify({ activity, plans, policy, parentRecord, receipts })).digest("hex")
  return {
    generation, automatic: policy.mode === "remove",
    path: plans[0]!.root, allocatedBytes: Number.isSafeInteger(allocatedBytes) && allocatedBytes > 0 ? allocatedBytes : null,
    async retire(check: () => void) {
      let moved = false
      try {
        for (const { id, path, root, generation, record, evidence } of plans) {
          await scratch.withDoneLocks(id, async () => {
            const hold = join(root, ".scratch-retiring-" + randomUUID())
            const unchanged = async (at: string) => {
              if (!isDeepStrictEqual(receipts, await moves(deps.worktrees.root, conversations))) throw new Protection(changed)
              const directory = await lstat(at, { bigint: true })
              if (!directory.isDirectory() || fixtureIdentity(directory) !== evidence.folder || await realpath(at) !== at)
                throw new Protection(changed)
              if (id !== thread && !isDeepStrictEqual(parentRecord, await checkRoot(thread))) throw new Protection(changed)
              if (!isDeepStrictEqual(record, await checkRoot(id)) || await exists(at === path ? hold : path) ||
                await exists(join(at, ".keep"))) throw new Protection(changed)
            }
            const confirm = async (at: string) => {
              if (!isDeepStrictEqual(evidence, await verify(at, id, generation, before, { left: MAX_BYTES })))
                throw new Protection(changed)
              await guard(id, root, at)
              await unchanged(at)
              current()
              check()
            }
            await confirm(path)
            moved = true
            await rename(path, hold)
            deps.changed(id)
            await confirm(hold)
            for (const file of evidence.files) {
              await unchanged(hold)
              const target = join(hold, file.name)
              const now = await lstat(target, { bigint: true })
              if (fixtureIdentity(now) !== file.identity || String(now.ctimeNs) !== file.ctime || await realpath(target) !== target)
                throw new Protection(changed)
              current()
              check()
              await diskFiles.unlink(target)
            }
            await unchanged(hold)
            current()
            check()
            await rmdir(hold)
          })
        }
      } catch (cause) {
        if (moved) throw new Error("Scratch removal was interrupted.", { cause })
        throw cause
      }
    },
  }
}
