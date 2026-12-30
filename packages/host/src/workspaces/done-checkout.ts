import { createHash } from "node:crypto"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { diskFiles } from "../base/physical-files.js"
import { strictlyInside, relativeInFolder } from "../base/real-folders.js"
import { closedFinished } from "../contracts/agents.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import type { ThreadStore } from "../threads/index.js"
import { Protection } from "./done-retirement.js"
import type { WorktreeRetention } from "./worktree-retention.js"
import type { ThreadWorktreeService } from "./thread-worktrees.js"
import { threadDataAncestorsClosed } from "./thread-scratch.js"
import { coldHolding, retirementPending } from "./cold-removal.js"
import { ConversationIdSchema, membersOf, ReceiptSchema } from "./worktree-receipts.js"

const { lstat, mkdir, readFile, readdir, realpath, rmdir } = diskFiles

interface Deps {
  root: string
  store: Pick<ThreadStore, "worktrees" | "execution" | "thread" | "threadConversations" | "edges" | "hasPendingTurnWait" | "journalPlacement" | "queuedSpawns" | "pendingActionThreads">
  worktrees: Pick<ThreadWorktreeService, "root" | "verifyDone" | "remove">
  retention: Pick<WorktreeRetention, "settings" | "reviewCheckout">
  finished(thread: ThreadId): number | undefined
  archived?(conversation: string): boolean | undefined
  settled(): Promise<void>
  using(path: string, thread: ThreadId): Promise<boolean>
  openFiles(path: string): Promise<string[]>
  changed?(thread: ThreadId): void
  allocated(path: string): Promise<number | null>
  kept?(thread: ThreadId): Promise<boolean>
}

const inside = (folder: string, file: string) => relativeInFolder(folder, file) !== undefined

async function present(file: string): Promise<boolean> {
  return lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false
    throw error
  })
}

/** Ownership includes every current move receipt. A missing or malformed read cannot mean no live move. */
async function receipts(deps: Deps, path: string, rows: ThreadWorktree[]) {
  const folder = join(deps.worktrees.root, "receipts")
  const found: string[] = []
  if (!await present(folder)) return found
  if (await realpath(folder) !== folder) throw new Protection("Checkout receipts use a link.")
  for (const name of await readdir(folder)) {
    if (!name.endsWith(".json")) continue
    const id = ConversationIdSchema.parse(name.slice(0, -5))
    const file = join(folder, name)
    const info = await lstat(file)
    if (!info.isFile() || info.size > 1024 * 1024) throw new Protection("Mako couldn’t verify its checkout receipts.")
    const text = await readFile(file, "utf8")
    const receipt = ReceiptSchema.parse(JSON.parse(text))
    if (receipt.conversation !== id) throw new Protection("A checkout receipt has changed owners.")
    const members = membersOf(receipt)
    if (![receipt.path, receipt.cwd, receipt.source, receipt.repoRoot, ...members.flatMap(m => [m.path, m.repoRoot])].some(file => inside(path, file))) continue
    if (receipt.state !== "ready" || receipt.moving || receipt.unmoved || receipt.moved || receipt.untold?.length ||
      deps.store.journalPlacement(id)?.thread !== rows[0]?.thread || inside(path, receipt.source) ||
      !members.every(member => rows.some(row => row.path === member.path && row.repoRoot === member.repoRoot)))
      throw new Protection("A move or another conversation still depends on the checkout.")
    found.push(text)
  }
  return found.sort()
}

export function family(deps: Pick<Deps, "store" | "finished" | "archived">, thread: ThreadId, limit = Infinity) {
  const { store } = deps
  const edges = store.edges()
  const seen = new Set<string>()
  let root = thread
  while (edges.of(root)) {
    if (seen.size >= limit) throw new Protection("Too many related Threads to verify together.")
    const parent = edges.of(root)!
    if (seen.has(root) || parent.remote || parent.placed) throw new Protection("A related Thread has an unknown owner.")
    seen.add(root)
    root = parent.parent
  }
  seen.clear()
  const actions = store.pendingActionThreads()
  const pending = [root]
  const states = []
  while (pending.length) {
    const id = pending.pop()!
    const edge = edges.of(id)
    if (actions.has(id)) throw new Protection("A related Thread has a pending follow-up.")
    const related = store.thread(id)
    if (seen.has(id) || related?.id !== id || edge?.placed || edge?.remote)
      throw new Protection("A related Fin moved or is missing. Check its owner.")
    if (id !== thread && id !== root && !closedFinished(edge))
      throw new Protection(edge?.closedAt === undefined
        ? "A related Fin is open. Review its work before closing it."
        : "A related Fin wasn’t marked finished when it closed. Check its work before continuing.")
    seen.add(id)
    const owners = related.sessions.map(session => store.execution(session))
    if (!owners.length || owners.some(owner => owner?.state !== "here"))
      throw new Protection("This copy stays until its owner can confirm removal.")
    const at = deps.finished(id)
    const sessions = store.threadConversations([id]).get(id)
    if (!sessions?.length || sessions.some(ids => !ids.length || ids.some(key => store.hasPendingTurnWait(key))))
      throw new Protection("A related conversation is waiting or unavailable.")
    states.push({ id, at, sessions, owners, edge })
    for (const child of edges.children(id)) {
      if (seen.size + pending.length >= limit) throw new Protection("Too many related Threads to verify together.")
      pending.push(child.child)
    }
  }
  if (!seen.has(thread) || (edges.of(thread) && !threadDataAncestorsClosed(store, deps.archived, thread)))
    throw new Protection("An ancestor still has this Fin open.")
  if (store.queuedSpawns().some(spawn => seen.has(spawn.tree)))
    throw new Protection("A related Fin is waiting to start.")
  return states
}

/** Only the local restore record can name the hold. A missing or redirected folder proves nothing. */
export async function checkoutRecovery(store: Pick<ThreadStore, "retiredWorktrees">, root: string, thread: ThreadId) {
  const records = store.retiredWorktrees().filter(row => row.thread === thread)
  const [record] = records
  if (!record || records.length !== 1 || !strictlyInside(root, record.path)) return
  const hold = coldHolding(record.path)
  if (!strictlyInside(root, hold) || await realpath(hold) !== hold || !(await lstat(hold)).isDirectory()) return
  const entries = await readdir(hold, { withFileTypes: true })
  const count = record.repositories?.length ?? 1
  if (!entries.some(entry => entry.isDirectory() && /^(0|[1-9]\d*)$/.test(entry.name) && Number(entry.name) < count)) return
  return hold
}

export async function inspectDone(deps: Deps, thread: ThreadId, mark?: ThreadMarkEntry, review?: "preview" | "confirm") {
  const { store, worktrees } = deps
  if (review && !closedFinished(store.edges().of(thread))) throw new Protection("Only a Fin closed as finished can be reviewed here.")
  const members = () => store.worktrees().filter(row => row.thread === thread)
  const rows = members()
  const first = rows[0]
  if (!first) throw new Protection("No managed checkout here.")
  const path = worktreeCheckout(first)
  if (!strictlyInside(worktrees.root, path) || await realpath(path) !== path || rows.some(row =>
    worktreeCheckout(row) !== path || !inside(path, row.path) || inside(path, row.repoRoot) || row.start?.adopted))
    throw new Protection("The checkout isn’t exclusively managed by this Thread.")
  if (await retirementPending(path)) throw new Protection("An earlier move needs recovery.")
  const identity = await lstat(path, { bigint: true })
  if (!identity.isDirectory() || identity.birthtimeNs <= 0n || identity.dev !== (await lstat(deps.root, { bigint: true })).dev)
    throw new Protection("The checkout’s disk or identity changed.")
  const policy = async () => {
    const settings = await deps.retention.settings()
    if (await deps.kept?.(thread) || await present(join(path, ".keep")) || await present(join(deps.root, "thread-data", thread, ".keep")) ||
      await present(join(deps.root, "thread-data", thread, "scratch", ".keep"))) throw new Protection("A .keep file protects this Thread.")
    if (settings.finishedFins === false || settings.kept.some(kept => inside(kept, path) || inside(path, kept)) ||
      (settings.mode !== "checkout" && await present(join(deps.root, "worktree-retention.json"))))
      throw new Protection("Your retention settings keep this checkout.")
    return settings
  }
  const settings = await policy()
  family(deps, thread)
  await deps.settled()
  const activity = family(deps, thread)
  if (activity.some(state => state.at === undefined)) throw new Protection("A related Thread is active or its last turn is unconfirmed.")
  if (review && !closedFinished(activity.find(state => state.id === thread)?.edge)) throw new Protection("The Fin reopened.")
  const approvedAt = mark?.statusAt
  if (mark?.by === "person" && approvedAt != null &&
    (rows.some(row => row.createdAt > approvedAt) || activity.some(state => (state.at ?? Infinity) > approvedAt)))
    throw new Protection("The Thread changed after Done.")
  const ownership = await receipts(deps, path, rows)
  const current = () => {
    if (!isDeepStrictEqual(members(), rows) || !isDeepStrictEqual(family(deps, thread), activity) ||
      store.worktrees().some(row => row.thread !== thread && (inside(path, row.path) || inside(worktreeCheckout(row), path))))
      throw new Protection("The checkout, its owners or their activity changed.")
  }
  const guard = async (location: string, check: () => void) => {
    if ((await deps.openFiles(location)).some(file => inside(location, file) || inside(path, file)) ||
      await deps.using(path, thread) || (location !== path && await deps.using(location, thread)))
      throw new Protection("An app, process or conversation has the checkout open.")
    const latest = await policy()
    if (review && !isDeepStrictEqual(settings, latest)) throw new Protection("Your retention settings changed.")
    if (!isDeepStrictEqual(await receipts(deps, path, rows), ownership))
      throw new Protection("The checkout’s move receipts changed.")
    if (location !== path && await present(path)) throw new Protection("The original checkout path is back in use.")
    current()
    check()
  }
  await guard(path, () => {})
  if (review) {
    const verdict = await deps.retention.reviewCheckout(path, review === "confirm")
    if (verdict.class === "keep") {
      // Maintenance can also return raw Git errors. Only forward known, path-free explanations.
      if (/^The (Thread finished|checkout changed) within [0-9]+ days\.$/.test(verdict.reason) ||
        verdict.reason === "Ignored private files or folders keep this checkout." ||
        verdict.reason === "Files outside the repositories keep this project checkout.")
        throw new Protection(verdict.reason)
      throw new Protection("Check for local changes and read access, close apps using this checkout and refresh the preview.")
    }
  }
  const heads = await worktrees.verifyDone(path, rows)
  const allocatedBytes = await deps.allocated(path).catch(() => null)
  if (review) current()
  const proof = review && createHash("sha256").update(JSON.stringify([
    path, identity.dev.toString(), identity.ino.toString(), identity.birthtimeNs.toString(),
    rows, ownership, activity, [...heads], mark, settings, allocatedBytes,
  ])).digest("hex")
  return {
    path, allocatedBytes, proof,
    async retire(check: () => void) {
      const lock = join(deps.root, "worktree-retention.json.lock")
      await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Protection("Another retirement holds this checkout.") })
      const claim = await lstat(lock)
      try {
        const inspected = await lstat(path, { bigint: true })
        if (inspected.dev !== identity.dev || inspected.ino !== identity.ino || inspected.birthtimeNs !== identity.birthtimeNs ||
          await realpath(path) !== path) throw new Protection("The checkout changed during review.")
        await guard(path, check)
        try {
          await worktrees.remove(first.path, "finished", undefined, hold => guard(hold, check), {
            heads,
            check: () => { current(); check() },
          })
        } finally {
          // Even an interrupted move can change which roots a new measurement must walk.
          deps.changed?.(thread)
        }
      } finally {
        const now = await lstat(lock)
        if (now.dev === claim.dev && now.ino === claim.ino) await rmdir(lock)
      }
    },
  }
}
