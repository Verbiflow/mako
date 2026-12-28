import type { SnapshotBudgetReport, SnapshotBudgetSettings } from "@mako/host/contracts/snapshot-budget"
import type { ThreadScratchReport, ThreadScratchSettings } from "@mako/host/contracts/thread-scratch"
import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import type { CheckoutHead, CheckoutHeads, LinkedCheckout } from "@mako/host/contracts/checkout-heads"
import type { GitDiff } from "@mako/host/contracts/git-workspace-search"
import type { GitStatus, ThreadRef } from "@/lib/types"
import type { WorktreeRetentionSettings, WorktreeRetentionReport, ThreadWorktree, WorktreeBranch, WorktreeInventory, WorktreePull, WorktreeRemoval, WorktreeRestored, WorktreeReview, WorktreeStart, WorktreeStartPoint, WorktreeSummary, WorktreeUpdate } from "@mako/host/contracts/thread-worktrees"
import { getMako, hasBridge } from "@/lib/bridge"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { landedFor, removable, removedNote, type CheckoutDetail } from "@/lib/worktree-removal"
import { mapWorktreeFolders, type FolderMap } from "@/lib/thread-folders"
import { checkoutKey, checkoutSuffix, nearestCheckout, pathInside, projectEnd, projectFolderOf, worktreeIn } from "@mako/host/contracts/worktree-paths"
import { chatFoldersStore, chatGroupOf } from "@/state/chat-folders"
import { checkoutHeadsStore } from "@/state/checkout-heads"
import { confirmAction } from "@/state/confirm"
import { prefsStore } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"
import { threadsStore } from "@/state/thread-store"

/**
 * This device's Thread worktrees. A folder inside one stands for the same
 * folder of the project it was made from, so a Thread started in a worktree
 * files under its project in the rail, beside the Threads that didn't. A
 * chat's folder stands for the Chats folder the same way, until it's a
 * repository.
 */
interface WorktreesState {
  worktrees: readonly ThreadWorktree[]
  /**
   * Worktrees made outside Mako: an agent's own `git worktree add`, a
   * harness's worktree mode, the user's. The host names the ones every
   * listed session's folders are in; the checkout heads add any other folder
   * on screen, and the branch. Neither runs Git.
   */
  outside: readonly OutsideWorktree[]
  /**
   * Thread checkouts of a project folder holding several repositories, as the
   * host named them on listed sessions, removed ones too: a live conversation
   * left in one after its removal still files under the project.
   */
  mirrors: readonly LinkedCheckout[]
  /** New with every list and every change to the chats, so what groups by folder regroups. */
  folderMap: FolderMap
}

interface OutsideWorktree extends LinkedCheckout {
  /** Undefined while detached, or until its head has been read. */
  branch: string | undefined
}

/**
 * The worktree holding `path` (`worktreeAt` in the host's contract), for the lists this store keeps: each is indexed
 * once (`worktreeIn`), so the rail's rows asking it on every change don't each pass over every worktree.
 */
export const worktreeAt = worktreeIn

export type WorktreePlaces = Pick<WorktreesState, "worktrees" | "outside">

function checkoutAt(state: WorktreePlaces, path: string | undefined): Pick<ThreadWorktree, "path" | "repoRoot"> | undefined {
  return (worktreeAt(state.worktrees, path) ?? worktreeAt(state.outside, path))?.worktree
}

/**
 * Where a Session works now. A harness that moves a session between
 * checkouts of its repository records the new folder as `currentCwd`:
 * Claude's EnterWorktree and ExitWorktree, a Codex turn started in another
 * checkout. Its shell changing into a subfolder, around its own checkout or
 * into another repository records one too, and that doesn't move the
 * Session.
 */
export function workingFolder(state: WorktreePlaces, ref: { cwd?: string; currentCwd?: string }): string | undefined {
  const { cwd, currentCwd: moved } = ref
  if (!cwd || !moved) return cwd
  const from = checkoutAt(state, cwd)
  const to = checkoutAt(state, moved)
  if (to === from) return cwd
  if (to) return (from ? checkoutKey(from.repoRoot) === checkoutKey(to.repoRoot) : pathInside(to.repoRoot, cwd)) ? moved : cwd
  // Out of the worktree it started in, back into that project's own checkout.
  return from && pathInside(from.repoRoot, moved) ? moved : cwd
}

function outsideOf(heads: CheckoutHeads, refs: readonly ThreadRef[], worktrees: readonly ThreadWorktree[]): OutsideWorktree[] {
  const found = new Map<string, OutsideWorktree>()
  // Asked once per listed session's checkout on every change to the list: a set, not a pass over the worktrees each time.
  const made = new Set(worktrees.map((worktree) => checkoutKey(worktree.path)))
  const add = (linked: LinkedCheckout, head: CheckoutHead | null | undefined) => {
    const key = checkoutKey(linked.path)
    if (found.has(key) || made.has(key)) return
    found.set(key, { path: linked.path, repoRoot: linked.repoRoot, branch: head && head.kind !== "detached" ? head.name : undefined })
  }
  for (const head of Object.values(heads)) if (head?.linked) add(head.linked, head)
  for (const ref of refs) for (const linked of ref.worktrees ?? []) if (!linked.mirrors) add(linked, heads[linked.path])
  return [...found.values()]
}

function mirrorsOf(refs: readonly ThreadRef[]): LinkedCheckout[] {
  const found = new Map<string, LinkedCheckout>()
  for (const ref of refs) for (const linked of ref.worktrees ?? []) if (linked.mirrors) found.set(checkoutKey(linked.path), linked)
  return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

function stateOf(worktrees: readonly ThreadWorktree[]): WorktreesState {
  const chats = chatFoldersStore.get()
  const { threads } = threadsStore.get()
  const outside = outsideOf(checkoutHeadsStore.get().heads, threads, worktrees)
  const mirrors = mirrorsOf(threads)
  const mirrorsByPath = new Map(mirrors.map((mirror) => [checkoutKey(mirror.path), mirror]))
  // Everything it reads is fixed when it's made, so each path is worked out once: the rail asks for every row's folder
  // each time it groups them.
  const mapped = new Map<string, string | undefined>()
  /** What a folder in one of this window's places was made from: one worktree back, which may be another worktree. */
  const madeFrom = (path: string): string | undefined => {
    const made = worktreeAt(worktrees, path)
    if (made) return projectFolderOf(made, path)
    const found = worktreeAt(outside, path)
    if (found) return `${found.worktree.repoRoot}${found.inside}`
    const mirror = nearestCheckout(mirrorsByPath, path)
    return mirror && `${mirror.repoRoot}${checkoutSuffix(mirror.path, path)}`
  }
  return {
    worktrees,
    outside,
    mirrors,
    folderMap: (path) => {
      if (mapped.has(path)) return mapped.get(path)
      const from = madeFrom(path)
      // A Fin's worktree is made from its Apex's: the project is where that ends, across whichever list knows each.
      const folder = from === undefined ? chatGroupOf(path, chats) : projectEnd(path, from, madeFrom)
      mapped.set(path, folder)
      return folder
    },
  }
}

const placesKeys = new WeakMap<object, string>()

/** A state's places in one string, made once per state: the list changing asks for the held state's again each time. */
function placesKey(state: Pick<WorktreesState, "outside" | "mirrors">): string {
  let key = placesKeys.get(state)
  if (key === undefined) {
    key = [...state.outside.map((worktree) => `${worktree.path}\n${worktree.branch ?? ""}`), ...state.mirrors.map((mirror) => `${mirror.path}\n${mirror.repoRoot}`)].join("\n")
    placesKeys.set(state, key)
  }
  return key
}

export const worktreesStore = createStore<WorktreesState>(stateOf([]))
export const useWorktrees = createHook(worktreesStore)

/** Repository actions need the exact member. A lookup in a project mirror can fall back to a sibling. */
export function useRepositoryWorktree(root: string | undefined) {
  return useWorktrees(state => {
    if (!root) return
    const member = worktreeAt(state.worktrees, root)?.worktree
    return member && checkoutKey(member.path) === checkoutKey(root) ? member : undefined
  })
}

/** The worktree this device made at `thread`'s start, when `cwd` is in it. */
export function useStartedWorktree(thread: string | undefined, cwd: string | undefined): ThreadWorktree | undefined {
  return useWorktrees((state) => {
    const found = worktreeAt(state.worktrees, cwd)?.worktree
    return found?.start && thread !== undefined && found.thread === thread ? found : undefined
  })
}

mapWorktreeFolders(() => worktreesStore.get().folderMap)
chatFoldersStore.subscribe(() => worktreesStore.set(stateOf(worktreesStore.get().worktrees)))
function refreshOutside(): void {
  const current = worktreesStore.get()
  const next = stateOf(current.worktrees)
  if (placesKey(next) !== placesKey(current)) worktreesStore.set(next)
}
checkoutHeadsStore.subscribe(refreshOutside)

/**
 * All the list says of worktrees, which is all `stateOf` reads of it: each session's linked checkouts, in order. The
 * list changes with every session's activity, and making the state again each time (a set of every worktree, a map of
 * every linked checkout, the mirrors sorted) only to find its places unchanged was the list's cost on every change.
 */
function linkedKey(threads: readonly ThreadRef[]): string {
  let key = ""
  for (const ref of threads) for (const linked of ref.worktrees ?? []) key += `${linked.path}\n${linked.repoRoot}\n${linked.mirrors ? "m" : ""}\n`
  return key
}

let listed = threadsStore.get().threads
let linked = linkedKey(listed)
threadsStore.subscribe(() => {
  const { threads } = threadsStore.get()
  if (threads === listed) return
  listed = threads
  const key = linkedKey(threads)
  if (key === linked) return
  linked = key
  refreshOutside()
})

let reads = 0

export async function refreshWorktrees(): Promise<void> {
  if (!hasBridge()) return
  const mine = ++reads
  const { worktrees } = await getMako().worktrees()
  if (mine === reads) worktreesStore.set(stateOf(worktrees))
}

/** How each of Mako's worktrees' branches stands, by path, for the rail's marks. */
export const worktreeSummariesStore = createStore<{ byPath: Readonly<Record<string, WorktreeSummary>> }>({ byPath: {} })
export const useWorktreeSummaries = createHook(worktreeSummariesStore)

let summaryReads = 0
/** The ask that's out, and the one more that waits for it: whoever asks meanwhile shares that one. */
let summariesOut: Promise<void> | undefined
let summariesNext: Promise<void> | undefined
let focusWaits = false

/**
 * Asks the host for every summary. One ask is out at a time: a caller that arrives while it is gets the next one,
 * which starts when it lands, so what it reads is no older than its asking, and ten callers at once make two asks.
 */
export function refreshWorktreeSummaries(why?: "focus"): Promise<void> {
  if (!hasBridge()) return Promise.resolve()
  if (!summariesOut) {
    const focus = why === "focus" || focusWaits
    focusWaits = false
    summariesOut = readWorktreeSummaries(focus).finally(() => {
      summariesOut = undefined
    })
    return summariesOut
  }
  // The ask behind the one that's out says the window came to the front, if any who wait for it did.
  if (why === "focus") focusWaits = true
  summariesNext ??= summariesOut.catch(() => {}).then(() => {
    summariesNext = undefined
    return refreshWorktreeSummaries()
  })
  return summariesNext
}

async function readWorktreeSummaries(focus: boolean): Promise<void> {
  const mine = ++summaryReads
  const answer = await (focus ? getMako().worktreeSummaries("focus") : getMako().worktreeSummaries())
  if (mine !== summaryReads) return
  // A host from before it answers the list alone, read to its end.
  applyWorktreeSummaries(Array.isArray(answer) ? answer : answer.summaries)
  worktreeSummariesReading.set({ byPath: Array.isArray(answer) ? {} : Object.fromEntries(answer.reading.map((path) => [path, true as const])) })
}

/**
 * The worktrees whose summary the host is still reading: those it has none for yet, and those it holds from before it
 * started and hasn't looked at since. The answer comes at once with what's held, so the rail has its marks while a
 * pass runs; each of these follows as a `worktree-summary-changes` event.
 */
export const worktreeSummariesReading = createStore<{ byPath: Readonly<Record<string, true>> }>({ byPath: {} })

/**
 * The host's word on the summaries that changed, each as it was read (`worktree-summary-changes`). Only those paths
 * get a new object, so only the rows that show them draw again: nothing is compared or copied for the others' sake
 * beyond the one record, and an event that changes nothing held sets nothing.
 */
export function applyWorktreeSummaryChanges(changes: { changed: readonly WorktreeSummary[]; removed: readonly string[] }): void {
  const held = worktreeSummariesStore.get().byPath
  let byPath: Record<string, WorktreeSummary> | undefined
  for (const summary of changes.changed) {
    const before = held[summary.path]
    if (before !== undefined && JSON.stringify(before) === JSON.stringify(summary)) continue
    byPath ??= { ...held }
    byPath[summary.path] = summary
  }
  for (const path of changes.removed) {
    if (!(path in held)) continue
    byPath ??= { ...held }
    delete byPath[path]
  }
  if (byPath) worktreeSummariesStore.set({ byPath })
  const reading = worktreeSummariesReading.get().byPath
  const read = [...changes.changed.map((summary) => summary.path), ...changes.removed].filter((path) => reading[path])
  if (read.length) worktreeSummariesReading.set({ byPath: Object.fromEntries(Object.keys(reading).filter((path) => !read.includes(path)).map((path) => [path, true as const])) })
}

/**
 * The host's word on every worktree's summary: an answer, or the `worktree-summaries` event of a host that says the
 * whole list on each change. Each comes whole and new, so a summary that says what the held one does stays the held
 * object: one worktree's change draws that worktree's row again, not every row with a worktree.
 */
export function applyWorktreeSummaries(summaries: readonly WorktreeSummary[]): void {
  summaryReads++
  const held = worktreeSummariesStore.get().byPath
  let moved = summaries.length !== Object.keys(held).length
  const byPath: Record<string, WorktreeSummary> = {}
  for (const summary of summaries) {
    const before = held[summary.path]
    const same = before !== undefined && JSON.stringify(before) === JSON.stringify(summary)
    byPath[summary.path] = same ? before : summary
    if (!same) moved = true
  }
  if (moved) worktreeSummariesStore.set({ byPath })
}

/**
 * Asks for the summaries when the rail shows and when the worktrees change: the host answers at once with what it
 * holds and says each change after that itself (`worktree-summary-changes`), read on each worktree's own events, so no
 * window polls or waits on a pass. Coming back to the window asks too, saying so: the host then reads the worktrees
 * on screen that nothing watches the files of, each at most once a minute, where a focus used to read every
 * worktree's Git. An edit made in an editor meanwhile is on the row when the person looks.
 */
export function useKeepWorktreeSummaries(): void {
  useEffect(() => {
    const refresh = () => void refreshWorktreeSummaries().catch(() => {})
    const focused = () => void refreshWorktreeSummaries("focus").catch(() => {})
    refresh()
    window.addEventListener("focus", focused)
    let listed = worktreesStore.get().worktrees
    const stop = worktreesStore.subscribe(() => {
      const { worktrees } = worktreesStore.get()
      if (worktrees === listed) return
      listed = worktrees
      refresh()
    })
    return () => {
      window.removeEventListener("focus", focused)
      stop()
    }
  }, [])
}

/** After a status change, the branch review waits this long before reading again: an agent's edits come in bursts. */
const REVIEW_SETTLE_MS = 400

interface ReviewedHead {
  branch?: string
  head?: string
  review: WorktreeReview
}

const reviewStore = createStore<{ byPath: Readonly<Record<string, ReviewedHead>> }>({ byPath: {} })
const useReviewStore = createHook(reviewStore)
/** The status each worktree's last read was asked for, so every panel watching it shares one read. */
const reviewReads = new Map<string, { status: GitStatus | null | undefined; timer: ReturnType<typeof setTimeout> }>()

function readReviewFor(path: string, status: GitStatus | null | undefined, again: boolean): void {
  const last = reviewReads.get(path)
  if (last && last.status === status && !again) return
  if (last) clearTimeout(last.timer)
  const timer = setTimeout(() => {
    void getMako().worktreeReview(path).then(
      (review) => {
        if (reviewReads.get(path)?.timer !== timer) return
        const next = { branch: status?.branch, head: status?.head, review }
        reviewStore.set((current) => ({ byPath: { ...current.byPath, [path]: next } }))
      },
      () => {}
    )
  }, reviewStore.get().byPath[path] ? REVIEW_SETTLE_MS : 0)
  reviewReads.set(path, { status, timer })
}

/**
 * The worktree at `path`'s work since it branched, read again once `status`
 * (the Git status the Changes watcher already keeps) settles, or on `reread`.
 * Panels that show it share one read and one copy.
 */
export function useWorktreeReview(path: string | undefined, status: GitStatus | null | undefined) {
  const review = useReviewStore(state => {
    const held = path ? state.byPath[path] : undefined
    return held && held.branch === status?.branch && held.head === status?.head ? held.review : undefined
  })
  useEffect(() => {
    if (path && hasBridge()) readReviewFor(path, status, false)
  }, [path, status])
  const reread = useCallback(() => {
    if (path && hasBridge()) readReviewFor(path, status, true)
  }, [path, status])
  return { review, reread } satisfies { review: WorktreeReview | undefined; reread: () => void }
}

export function readWorktreeReview(path: string): Promise<WorktreeReview> {
  return getMako().worktreeReview(path)
}

export function readWorktreeReviewDiffs(path: string): Promise<{ diffs: GitDiff[]; truncated: number }> {
  return getMako().worktreeReviewDiffs(path)
}

/** Merge the worktree's branch into the main checkout's branch, once asked; once it's in, removing the worktree is one click. */
export async function mergeWorktree(worktree: ThreadWorktree, review: Pick<WorktreeReview, "commits" | "into">, onConfirmed?: () => void): Promise<boolean> {
  const into = review.into ?? "the project's branch"
  const confirmed = await confirmAction({
    title: `Merge into ${into}?`,
    body: `${review.commits === 1 ? "Its commit goes" : `Its ${review.commits} commits go`} into ${into} in the main checkout now.`,
    confirm: `Merge into ${into}`,
    icon: "merge",
    subjects: [
      { kind: "branch", name: worktree.branch, detail: review.commits === 1 ? "1 commit" : `${review.commits} commits` },
      ...(review.into ? [{ kind: "branch" as const, name: review.into, detail: "Receives them" }] : []),
    ],
  })
  if (!confirmed) return false
  onConfirmed?.()
  try {
    const { branch, into } = await getMako().mergeWorktree(worktree.path)
    toast(`Merged into ${into}`, {
      description: `${branch} is in the main checkout now, so its worktree can go.`,
      duration: ACTION_TOAST_MS,
      action: { label: "Remove worktree", onClick: () => void removeWorktree(worktree) },
    })
    return true
  } catch (error) {
    toast.error("The branch wasn't merged", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}

/** Merge what new Threads start from into the worktree's branch; a conflict is left for the Changes panel. Undefined when it failed. */
export async function updateFromMain(worktree: ThreadWorktree): Promise<WorktreeUpdate | undefined> {
  try {
    const update = await getMako().worktreeUpdate(worktree.path)
    if (update.kind === "updated")
      toast(`Updated from ${update.from}`, { description: `${update.commits === 1 ? "Its 1 commit is" : `Its ${update.commits} commits are`} on ${worktree.branch} now.`, duration: ACTION_TOAST_MS })
    if (update.kind === "current") toast(`${worktree.branch} already has everything in ${update.from}`)
    void refreshWorktreeSummaries().catch(() => {})
    return update
  } catch (error) {
    toast.error(`${worktree.branch} wasn't updated`, { description: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

/** A project asks for spares at most this often; the host keeps them for a day after. */
const WANT_EVERY_MS = 10 * 60_000
const wanted = new Map<string, number>()

/** The project in `cwd` is about to start a Thread in a worktree: have the host keep checkouts of it ready. */
export function wantSpareWorktrees(cwd: string): void {
  const now = Date.now()
  if (!hasBridge() || now - (wanted.get(cwd) ?? 0) < WANT_EVERY_MS) return
  wanted.set(cwd, now)
  void getMako().wantWorktree(cwd).catch(() => wanted.delete(cwd))
}

/** A project asks the host to fetch its upstream at most this often; the host holds a fetch for as long. */
const START_FETCH_EVERY_MS = 60_000
const startFetched = new Map<string, number>()

/**
 * Where the next Thread's branch in `cwd`'s project starts, read while
 * `active` and again whenever `asked` changes. The refs as they are come
 * back first; the answer after the upstream's fetch follows, at most once a
 * minute, so the send finds them current without waiting on the network.
 */
export function useWorktreeStart(cwd: string, active: boolean, asked: string): WorktreeStartPoint | null | undefined {
  const [shown, setShown] = useState<{ cwd: string; point: WorktreeStartPoint | null }>()
  useEffect(() => {
    if (!active || !cwd || !hasBridge()) return
    let current = true
    let fetched = false
    const mako = getMako()
    void mako.worktreeStartPoint(cwd, false).then((point) => {
      if (current && !fetched) setShown({ cwd, point })
    }, () => {})
    const now = Date.now()
    if (now - (startFetched.get(cwd) ?? 0) >= START_FETCH_EVERY_MS) {
      startFetched.set(cwd, now)
      void mako.worktreeStartPoint(cwd, true).then((point) => {
        fetched = true
        if (current) setShown({ cwd, point })
      }, () => startFetched.delete(cwd))
    }
    return () => {
      current = false
    }
  }, [cwd, active, asked])
  return shown?.cwd === cwd ? shown.point : undefined
}

/** What the person chose for the next Thread's worktree in a project folder, until that Thread starts. */
export interface WorktreeStartChoice {
  start: WorktreeStart
  /** The branch, or `#812` and its title, as the composer names it. */
  label: string
  title?: string
}

export const worktreeStartChoices = createStore<{ byFolder: Readonly<Record<string, WorktreeStartChoice>> }>({ byFolder: {} })
export const useWorktreeStartChoices = createHook(worktreeStartChoices)

export function chooseWorktreeStart(cwd: string, choice: WorktreeStartChoice | null): void {
  const rest = Object.fromEntries(Object.entries(worktreeStartChoices.get().byFolder).filter(([folder]) => folder !== cwd))
  worktreeStartChoices.set({ byFolder: choice ? { ...rest, [cwd]: choice } : rest })
}

export function readWorktreeBranches(cwd: string): Promise<WorktreeBranch[]> {
  return hasBridge() ? getMako().worktreeBranches(cwd) : Promise.resolve([])
}

export function readWorktreePulls(cwd: string): Promise<WorktreePull[] | null> {
  return hasBridge() ? getMako().worktreePulls(cwd) : Promise.resolve(null)
}

type RemovableWorktree = Pick<ThreadWorktree, "path" | "branch">

/** Worktrees whose removal waits out its toast's Undo: gone from view, still on disk. */
export const leavingWorktrees = createStore<{ byPath: Readonly<Record<string, true>> }>({ byPath: {} })
export const useLeavingWorktrees = createHook(leavingWorktrees)

function setLeaving(paths: readonly string[], leaving: boolean): void {
  const rest = Object.fromEntries(Object.entries(leavingWorktrees.get().byPath).filter(([path]) => !paths.includes(path)))
  leavingWorktrees.set({ byPath: leaving ? { ...rest, ...Object.fromEntries(paths.map((path) => [path, true as const])) } : rest })
}

/**
 * Take the worktrees out of view now and remove them once the toast's Undo
 * has passed. Nothing is removed before then, so Undo puts them back exactly
 * and quitting first keeps them. `undo` also runs on Undo.
 */
function removeAfterUndo(going: readonly RemovableWorktree[], title: string, description: string, undo?: () => void): void {
  const paths = going.map((worktree) => worktree.path)
  setLeaving(paths, true)
  const timer = window.setTimeout(() => void removeNow(), ACTION_TOAST_MS)
  toast(title, {
    description,
    duration: ACTION_TOAST_MS,
    action: {
      label: "Undo",
      onClick: () => {
        window.clearTimeout(timer)
        setLeaving(paths, false)
        undo?.()
      },
    },
  })
  async function removeNow() {
    const failed: string[] = []
    for (const worktree of going) {
      try {
        const { worktrees } = await getMako().removeWorktree(worktree.path)
        reads += 1
        worktreesStore.set(stateOf(worktrees))
      } catch (error) {
        failed.push(going.length === 1 ? error instanceof Error ? error.message : String(error) : `${worktree.branch}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    setLeaving(paths, false)
    void refreshWorktreeSummaries().catch(() => {})
    if (failed.length) toast.error(failed.length === 1 ? "A worktree wasn't removed after all" : `${failed.length} worktrees weren't removed after all`, { description: failed.join("\n") })
  }
}

/** Remove a worktree, with Undo instead of a question; one that would lose work stays and says why. Its branch keeps whatever was committed there. */
export async function removeWorktree(worktree: RemovableWorktree): Promise<void> {
  if (leavingWorktrees.get().byPath[worktree.path]) return
  let removal: WorktreeRemoval
  try {
    removal = await getMako().worktreeRemoval(worktree.path)
  } catch (error) {
    toast.error("The worktree wasn't removed", { description: error instanceof Error ? error.message : String(error) })
    return
  }
  if (removal.held) {
    toast("The worktree stays", { description: removal.held })
    return
  }
  removeAfterUndo([worktree], "Worktree removed", removedNote(worktree.branch, removal.landing, worktreeSummariesStore.get().byPath[worktree.path]))
}

/** Every worktree with what decides whether it can go, and the spares kept for new Threads. */
export async function readWorktreeInventory(): Promise<WorktreeInventory> {
  if (!hasBridge()) return { worktrees: [], spares: { count: 0, bytes: null } }
  return getMako().worktreeInventory()
}

/** Counts the host's word that sizes an inventory asked for are measured (`worktree-sizes`): whoever shows one reads it again. */
const worktreeSizesMeasured = createStore<{ rounds: number }>({ rounds: 0 })
export const useWorktreeSizesMeasured = createHook(worktreeSizesMeasured)

export function worktreeSizesWereMeasured(): void {
  worktreeSizesMeasured.set({ rounds: worktreeSizesMeasured.get().rounds + 1 })
}

/** One of its worktrees: removing any removes the checkout whole. */
function removalOf(checkout: CheckoutDetail): RemovableWorktree {
  return { path: checkout.worktrees[0]!.path, branch: checkout.branch }
}

/** Remove a checkout, every repository's worktree in it; one that would lose work stays and says why. */
export function removeCheckout(checkout: CheckoutDetail): Promise<void> {
  return removeWorktree(removalOf(checkout))
}

/** Remove every checkout whose work landed or never started, as one toast with one Undo; their branches stay. */
export function removeLandedWorktrees(checkouts: readonly CheckoutDetail[]): void {
  const landed = checkouts.filter((checkout) => removable(checkout) && !leavingWorktrees.get().byPath[removalOf(checkout).path])
  const [only] = landed
  if (!only) return
  const going = landed.map(removalOf)
  if (going.length === 1) removeAfterUndo(going, "Worktree removed", removedNote(only.branch, only.landing, worktreeSummariesStore.get().byPath[going[0]!.path]))
  else removeAfterUndo(going, `${going.length} worktrees removed`, "Their branches are kept, with every commit made there")
}

/**
 * A Thread was put away with nothing running in it. With the tidy-up on and
 * its work landed and committed, its worktree goes too, under the archive
 * toast's Undo, which brings back both; otherwise the toast offers the removal.
 */
export async function archivedWithWorktree(worktree: ThreadWorktree, restore: () => void): Promise<void> {
  const offer = () => toast("Thread archived", {
    description: `Its worktree on ${worktree.branch} is still on disk. Removing it keeps the branch.`,
    duration: ACTION_TOAST_MS,
    action: { label: "Remove worktree", onClick: () => void removeWorktree(worktree) },
  })
  if (!prefsStore.get().removeLandedOnArchive || !hasBridge()) return void offer()
  const removal = await getMako().worktreeRemoval(worktree.path).catch(() => null)
  const summary = worktreeSummariesStore.get().byPath[worktree.path]
  if (!removal || removal.held || !landedFor(removal.landing, summary)) return void offer()
  removeAfterUndo([worktree], "Thread archived", `Its worktree goes too. ${removedNote(worktree.branch, removal.landing, summary)}`, restore)
}

// Each save writes the whole policy before a potentially slow preview. Queue edits on its result,
// including across Settings remounts, so changing days cannot undo a pending Keep choice.
let savingRetention: Promise<WorktreeRetentionReport> | undefined
export const readWorktreeRetention = (): Promise<WorktreeRetentionReport> => savingRetention ?? getMako().worktreeRetention()

export type RetentionEdit = (settings: WorktreeRetentionSettings) => WorktreeRetentionSettings

export function saveWorktreeRetention(current: WorktreeRetentionReport, edit: RetentionEdit): Promise<WorktreeRetentionReport> {
  const base = savingRetention ?? Promise.resolve(current)
  const next = base.then(report => getMako().setWorktreeRetention(edit(report.settings)))
  savingRetention = next
  return next.finally(() => {
    if (savingRetention === next) savingRetention = undefined
  })
}
/** A retired worktree made again now, as its Thread's next message would; null when it was already back. */
export const bringBackWorktree = (path: string): Promise<WorktreeRestored | null> => getMako().bringBackWorktree(path)

/** Read-only preview; settings opt in separately. */
export const readThreadScratch = (): Promise<ThreadScratchReport> => getMako().threadScratch()
export const saveThreadScratch = (settings: ThreadScratchSettings): Promise<ThreadScratchReport> => getMako().setThreadScratch(settings)

export const readSnapshotBudget = (): Promise<SnapshotBudgetReport> => getMako().snapshotBudget()
export const saveSnapshotBudget = (settings: SnapshotBudgetSettings): Promise<SnapshotBudgetReport> => getMako().setSnapshotBudget(settings)
