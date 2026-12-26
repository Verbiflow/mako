import { looksLikePersonalRuns } from "@mako/host/contracts/chat-folders"
import { isHomePath } from "@mako/host/contracts/synced-project"
import { workspaceName } from "@/lib/format"
import type { ThreadRef } from "@/lib/types"
import { projectFolder, projectPathKey, worktreePathKey } from "@mako/host/contracts/worktree-paths"
import { drivePath } from "@mako/protocol/local-folder"
import { nativeStartedAt, workedAt } from "@mako/host/contracts/worked-at"
import type { CloudProject } from "@mako/host/contracts/cloud-history"
import type { ProjectIdentity } from "@mako/host/contracts/project-identity"
import type { RailSortBy } from "@/state/prefs"
import type { AcpPresence, SessionOwner } from "@/state/acp-presence"

export interface ThreadFolderActivity {
  running?: boolean
  needsInput?: boolean
  failed?: boolean
  unread?: boolean
  active?: boolean
  /** Its file changed within the last minute; the writer may be outside Mako. */
  observed?: boolean
}

export type ProjectRow = ThreadRef | AcpPresence

export interface RailTime {
  at: number
  source: "Last message" | "Fin started" | "Listed activity" | "File updated" | "Started"
}

export type RailTimes = ReadonlyMap<string, RailTime>

export function projectRowKey(row: ProjectRow): string {
  return "path" in row ? row.path : row.key
}

export interface ThreadFolder {
  key: string
  name: string
  cwd: string | null
  /** Listed only by other devices. Its folder is not a local checkout. */
  remote?: string
  /** The `CloudProject` whose Cloud copies it offers: a project the rail has no folder of this device's for. */
  cloud?: string
  rows: ProjectRow[]
  current: boolean
  pinned: boolean
  /** Position among pinned folders; -1 when not pinned. */
  pinRank: number
  latest: string
  order: string
  /** The most demanding status inside — for the folder's chip and warmth, never its place. */
  priority: number
  running: number
  needsInput: number
  failed: number
  unread: number
  active: number
}

/** What a heading made for Cloud copies alone says beside its name. */
export const CLOUD_COPIES = "Cloud copies"

/**
 * The rail with the projects that have only Cloud copies of this device's older Threads (`CloudProject`): one another
 * device's rows head already offers them there; each other gets a heading of its own, after the rest, since its newest
 * copy is older than anything listed. Never folded into a heading of another project, never dropped.
 */
export function withCloudProjects(folders: readonly ThreadFolder[], projects: readonly CloudProject[], identities: ReadonlyMap<string, ProjectIdentity>): ThreadFolder[] {
  if (!projects.length) return [...folders]
  const byProject = new Map(projects.flatMap((project) => project.project ? [[project.project, project.id] as const] : []))
  const offered = new Set<string>()
  const shown = folders.map((folder) => {
    const identity = folder.remote && folder.cwd ? identities.get(folder.cwd) : undefined
    const cloud = identity && byProject.get(identity)
    if (!cloud) return folder
    offered.add(cloud)
    return { ...folder, cloud }
  })
  for (const project of projects) {
    if (offered.has(project.id)) continue
    const at = new Date(project.activity).toISOString()
    shown.push({
      key: `cloud:${project.id}`, name: project.name, cwd: null, remote: CLOUD_COPIES, cloud: project.id, rows: [],
      current: false, pinned: false, pinRank: -1, latest: at, order: at, priority: 0, running: 0, needsInput: 0, failed: 0, unread: 0, active: 0,
    })
  }
  return shown
}

/** Whether something in the folder is working, waiting on you, or unread. */
function folderIsBusy(folder: ThreadFolder): boolean {
  return (
    folder.running > 0 ||
    folder.needsInput > 0 ||
    folder.failed > 0 ||
    folder.unread > 0 ||
    folder.active > 0
  )
}

/**
 * Keep the normal project order stable while ensuring a project selected by
 * another surface is not hidden behind pagination. A project already in the
 * first page stays exactly where it was; an off-page current project is added
 * at its natural relative position. So is a folder with a thread that is
 * working, waiting on you, or finished unread: a run you started must not
 * scroll out of sight because the folder ranks low.
 */
export function visibleThreadFolders(
  folders: ThreadFolder[],
  limit: number
): ThreadFolder[] {
  const visible = new Set(folders.slice(0, limit).map((folder) => folder.key))
  for (const folder of folders)
    if (folder.current || folderIsBusy(folder)) visible.add(folder.key)
  return folders.filter((folder) => visible.has(folder.key))
}

/** Folders quiet longer than this start out collapsed, and wait behind "N more folders". */
const COLD_MS = 7 * 24 * 3600_000

/** The time a folder's newest row must be older than for the folder to be cold, written as the rows' times are, so they compare as text. */
export function coldBefore(now: number): string {
  return new Date(now - COLD_MS).toISOString()
}

/** A cold folder: nothing in it moved since `before` (`coldBefore`), it isn't the window's, and nothing in it has a status to show. */
export function folderIsCold(folder: ThreadFolder, before: string): boolean {
  return !folder.current && !folder.priority && folder.latest !== "" && folder.latest < before
}

/** What says a folder has nothing to list, beyond what the folder holds itself. */
interface FolderRest {
  now: number
  /** Whether no row of the folder would be drawn: its Threads all pinned or folded as Done, and no conversation in it. */
  rowless(folder: ThreadFolder): boolean
  /** Whether the person keeps this folder listed themselves: one they placed by hand, or just added. */
  kept(key: string): boolean
}

/**
 * Projects' folders in two, each in the order given: those listed, and those that wait behind "N more folders"
 * because they would draw a header and nothing under it, cold (`folderIsCold`) or without a row. The window's own
 * folder, a pinned one, one holding a Thread that is working, waiting on you or unread, and one the person keeps
 * (`FolderRest.kept`) are listed whatever they hold. Without `rest` every folder is listed: a search or a filter
 * shows what it found.
 *
 * A folder waits as cold only when the person last worked there (`order`, its place in the list) that long ago too.
 * A window has that from its first paint (`savedFolderRanks`), while `latest` is read from rows that land in steps:
 * by `latest` alone a project left the list until its newer rows came, and every project under it moved twice.
 */
export function listedThreadFolders(folders: readonly ThreadFolder[], rest: FolderRest | undefined) {
  const listed: ThreadFolder[] = []
  const resting: ThreadFolder[] = []
  const before = rest ? coldBefore(rest.now) : ""
  for (const folder of folders) {
    const stays =
      !rest || folder.current || folder.pinned || folderIsBusy(folder) || rest.kept(folder.key) ||
      !((folderIsCold(folder, before) && folder.order < before) || rest.rowless(folder))
    ;(stays ? listed : resting).push(folder)
  }
  return { listed, resting }
}

function normalizedPath(path: string | undefined): string {
  return worktreePathKey(path ?? "").replace(/\/+$/, "")
}

/** The project folder a Thread worktree's folder stands for, when it is one. */
export type FolderMap = ((path: string) => string | undefined) & {
  /** Verified display aliases by conversation. Never rewrite the workspace the row runs in. */
  linked?: ReadonlyMap<string, string>
  /**
   * Folder keys whose project is the same as another's (`project-names.ts`, by its identity on every device), to the
   * one the rail lists it as: a clone or worktree this device didn't map, another device's folder, a repository inside
   * a project folder of several. Display only, as `linked` is.
   */
  same?: ReadonlyMap<string, string>
  /**
   * Heading folder key → what the heading says instead of its folder's name (`project-names.ts`): a recorded project
   * folder's name, or the identity's name for a project with no folder of this device's.
   */
  names?: ReadonlyMap<string, string>
}

const NO_FOLDERS: FolderMap = () => undefined

/** The current map, for callers without their own; `state/worktrees` says where to read it. */
let currentFolderMap: () => FolderMap = () => NO_FOLDERS

/** `current` reads the map as it stands: a map is one object while its worktrees are, which is what its answers are kept by. */
export function mapWorktreeFolders(current: () => FolderMap): void {
  currentFolderMap = current
}

/** Each map's answers, by path and by row: a map never changes its mind (`state/worktrees` makes a new one instead). */
const folderPaths = new WeakMap<FolderMap, Map<string, string>>()
const folderKeys = new WeakMap<FolderMap, WeakMap<object, string>>()

function folderPath(path: string | undefined, folderMap: FolderMap = currentFolderMap()): string {
  if (!path) return ""
  let held = folderPaths.get(folderMap)
  if (!held) {
    held = new Map()
    folderPaths.set(folderMap, held)
  }
  let folder = held.get(path)
  if (folder === undefined) {
    const filed = filedUnder(path, folderMap)
    folder = folderMap.same?.get(filed) ?? filed
    held.set(path, folder)
  }
  return folder
}

function filedUnder(path: string, folderMap: FolderMap): string {
  const normalized = projectPathKey(folderMap(path) ?? path).replace(/\/+$/, "")
  if (!normalized) return ""
  if (/^\/(?:private\/)?tmp(?:\/|$)/.test(normalized)) return ""
  if (/^\/(?:private\/)?var\/folders(?:\/|$)/.test(normalized)) return ""
  if (/^[a-z]:\/users\/[^/]+\/appdata\/local\/temp(?:\/|$)/.test(normalized)) return ""
  return normalized
}

export function threadBelongsToWorkspace(
  ref: Pick<ThreadRef, "cwd" | "workspace" | "worktrees">,
  workspace: string | undefined
): boolean {
  const root = normalizedPath(workspace)
  if (!root) return true
  return [ref.cwd, ref.workspace, projectFolder(ref.worktrees, ref.workspace ?? ref.cwd)].some((candidate) => {
    const path = normalizedPath(candidate)
    return path === root || path.startsWith(`${root}/`)
  })
}

/** The other computer owns the path. A listing can supply just a Thread, without any folder. */
export function remoteProjectName(row: AcpPresence): string | undefined {
  const path = threadFolderKey(row)
  return path ? (isHomePath(path) ? "Home" : workspaceName(row.workspace ?? row.cwd)) : undefined
}

/** A session in a linked worktree files under the project it belongs to, as its host found. */
export function threadFolderKey(ref: Pick<ThreadRef, "cwd" | "workspace" | "worktrees"> & Pick<AcpPresence, "elsewhere"> & { key?: string }, folderMap: FolderMap = currentFolderMap()): string {
  // A row is one object while it stands, and the rail asks for every row's folder each time it groups them.
  let held = folderKeys.get(folderMap)
  if (!held) {
    held = new WeakMap()
    folderKeys.set(folderMap, held)
  }
  let key = held.get(ref)
  if (key === undefined) {
    // A heading's folder only: a Windows harness can report its folder in the extended spelling (`\\?\C:\…`), which
    // finds no worktree Mako recorded in the plain one, and filed the row under the worktree's own folder name.
    const reported = ref.workspace ?? ref.cwd
    const folder = reported && drivePath(reported)
    // Another computer owns this path. The local checkout at the same spelling may belong to a different project.
    const linked = ref.elsewhere && ref.key ? folderMap.linked?.get(ref.key) : undefined
    const filed = linked ?? (ref.elsewhere && folder ? filedUnder(folder, NO_FOLDERS) : folderPath(projectFolder(ref.worktrees, folder) ?? folder, folderMap))
    key = folderMap.same?.get(filed) ?? filed
    held.set(ref, key)
  }
  return key
}

/**
 * Whether a thread belongs in the Recent list. A session that ran in a
 * temporary directory which no longer exists (a test fixture, a scratch run)
 * is noise there unless it is still doing something; it stays reachable
 * under Projects and in search.
 */
export function showsInRecent(
  ref: Pick<ThreadRef, "workspaceMissing">,
  activity: ThreadFolderActivity | undefined
): boolean {
  if (!ref.workspaceMissing) return true
  return Boolean(activity?.running || activity?.needsInput || activity?.active)
}

/** Where a thread sits in "latest activity" order, and why it sits there. */
interface RailRank {
  at: string
  active: boolean
}

/** Held ranks by thread path. */
export interface RailRanks {
  [path: string]: RailRank
}

/**
 * Recency that holds still while work happens.
 *
 * A working thread's file changes many times a second, and every change
 * moved its updatedAt and with it the row, the folder, and everything below.
 * Two agents in two projects swapped places on every token. So a thread
 * takes a rank when it is first seen, moves once when it becomes active,
 * keeps that rank for as long as it stays active, and settles once when it
 * finishes. An idle thread still follows its file: activity from outside
 * Mako is real news.
 */
export function stableThreadRanks(
  refs: readonly ThreadRef[],
  activity: Record<string, ThreadFolderActivity>,
  previous: RailRanks
): RailRanks {
  const next: RailRanks = {}
  for (const ref of refs) {
    const state = activity[ref.path]
    const active = Boolean(
      state?.running || state?.needsInput || state?.active || state?.observed
    )
    const held = previous[ref.path]
    const at = ref.updatedAt ?? ""
    if (held && active && held.active) next[ref.path] = held
    else if (held && active) next[ref.path] = { at: at > held.at ? at : held.at, active }
    else next[ref.path] = { at, active }
  }
  return next
}

/** Folder ranks by folder key, from `workedFolderRanks`. */
export interface FolderRanks {
  [key: string]: string
}

/**
 * A folder's place in Projects: when the person last worked there, on any
 * device. Each Session counts its `workedAt` (their last message to it, or
 * its start while they've sent none), and a folder ranks by its newest.
 *
 * Only working there moves a folder: agent output, a turn finishing, a file
 * another app is writing change none of these times, so the list you are
 * looking at is the list you looked at a minute ago, and status changes the
 * folder's chip, not its place. And it's the same list on every device: the
 * times are the owners' (`ReportedSession.promptedAt`), and nothing here
 * depends on what a window heard first. `refs` are this Mac's catalog rows,
 * each ranked by the conversation that reads it (`owners`, closed ones
 * included) or else by its start, as its row says on every other device;
 * `live` are the conversations with no catalog row here, another device's
 * among them. A Thread's Sessions all count, before folding hides any.
 */
export function workedFolderRanks({
  refs,
  live,
  owners,
  folderMap = currentFolderMap(),
}: {
  refs: readonly ThreadRef[]
  live: readonly Pick<AcpPresence, "cwd" | "workspace" | "promptedAt" | "createdAt">[]
  owners: readonly SessionOwner[]
  folderMap?: FolderMap
}): FolderRanks {
  const byPath = new Map<string, number>()
  const byIdentity = new Map<string, number>()
  for (const owner of owners) {
    for (const path of [...(owner.nativePaths ?? []), ...(owner.threadPath ? [owner.threadPath] : [])]) byPath.set(path, Math.max(byPath.get(path) ?? 0, owner.worked))
    if (owner.nativeId) byIdentity.set(`${owner.harness}:${owner.nativeId}`, Math.max(byIdentity.get(`${owner.harness}:${owner.nativeId}`) ?? 0, owner.worked))
  }
  const latest = new Map<string, number>()
  const add = (key: string, at: number | undefined) => {
    if (at !== undefined && at > (latest.get(key) ?? Number.NEGATIVE_INFINITY)) latest.set(key, at)
  }
  for (const ref of refs)
    add(threadFolderKey(ref, folderMap) || "~", byPath.get(ref.path) ?? byIdentity.get(`${ref.harness}:${ref.identity ?? ref.nativeId}`) ?? nativeStartedAt(ref))
  for (const presence of live) add(threadFolderKey(presence, folderMap) || "~", workedAt(presence))
  return Object.fromEntries([...latest].map(([key, at]) => [key, new Date(at).toISOString()]))
}

/**
 * `held`, with each of `fresh`'s folders at the newer of the two times; `held` itself when nothing is newer. At most
 * `limit` folders, the newest.
 */
export function keptFolderRanks(held: FolderRanks, fresh: FolderRanks, limit: number): FolderRanks {
  let next: FolderRanks | undefined
  for (const [key, at] of Object.entries(fresh)) {
    if ((held[key] ?? "") >= at) continue
    next ??= { ...held }
    next[key] = at
  }
  if (!next) return held
  const keys = Object.keys(next)
  if (keys.length <= limit) return next
  return Object.fromEntries(Object.entries(next).sort((left, right) => right[1].localeCompare(left[1])).slice(0, limit))
}

/**
 * What a window saves for the next one to paint from: each folder `worked` names at exactly its time there, lower as
 * well as higher (its newest Thread archived or moved away lowers it), and the folders `worked` doesn't name yet
 * (another device's, not listed so far) as `saved` had them. `saved` itself when nothing changed. At most `limit`
 * folders, the newest.
 */
export function savedFolderRanks(saved: FolderRanks, worked: FolderRanks, limit: number): FolderRanks {
  let next: FolderRanks | undefined
  for (const [key, at] of Object.entries(worked)) {
    if (saved[key] === at) continue
    next ??= { ...saved }
    next[key] = at
  }
  if (!next) return saved
  if (Object.keys(next).length <= limit) return next
  return Object.fromEntries(Object.entries(next).sort((left, right) => right[1].localeCompare(left[1])).slice(0, limit))
}

/**
 * The ranks the rail orders folders by: each folder's newest of `ranks` (what has landed) and `kept` (what it last
 * settled on), so data arriving in steps never moves a folder below where it was.
 */
export function settledFolderRanks(ranks: FolderRanks, kept: FolderRanks): FolderRanks {
  let next: FolderRanks | undefined
  for (const [key, at] of Object.entries(kept)) {
    if ((ranks[key] ?? "") >= at) continue
    next ??= { ...ranks }
    next[key] = at
  }
  return next ?? ranks
}

/** A folder just revealed (`revealFolder`): the folder's key, the tab its new Thread opened in, and when. */
interface FolderReveal {
  key: string
  tab: string | null
  at: number
}

/**
 * The folder whose new Thread is unsent and on screen: the reveal's, while its tab is the open one, no saved or live
 * Thread is shown over it, and nothing has been sent. Null once it's sent or the person looks elsewhere.
 */
export function unsentFolder(
  reveal: FolderReveal | null,
  screen: { tab: string | null; viewingThread: boolean; liveOpen: boolean; unsent: boolean }
): string | null {
  return reveal && reveal.tab === screen.tab && !screen.viewingThread && !screen.liveOpen && screen.unsent ? reveal.key : null
}

/**
 * The ranks the rail draws: what landed, never below what it kept (`settledFolderRanks`), with the folder of an unsent
 * Thread (`unsentFolder`) ranked as worked on when it was revealed. Only what landed is ever saved, so a Thread never
 * sent moves nothing for the next window.
 */
export function drawnFolderRanks(worked: FolderRanks, kept: FolderRanks, unsent: { key: string; at: number } | null): FolderRanks {
  const settled = settledFolderRanks(worked, kept)
  return unsent ? settledFolderRanks(settled, { [unsent.key]: new Date(unsent.at).toISOString() }) : settled
}

/**
 * Whether a folder draws closed. The stored flag means "the person flipped this one from its default" (a cold folder
 * starts closed, a warm one open); a reveal opens it for this view alone, whatever that choice.
 */
export function folderClosed(cold: boolean, collapsed: boolean, revealed: boolean): boolean {
  return revealed ? false : collapsed ? !cold : cold
}

/** What a press on a folder's header does, as `folderPress` says it. */
interface FolderPress {
  release: boolean
  toggle: boolean
}

/**
 * What a press on a folder's header does: a revealed folder hands the reveal back (`release`), and the person's stored
 * choice flips (`toggle`) unless it already says closed, which is what folding a revealed folder leaves it.
 */
export function folderPress(cold: boolean, collapsed: boolean, revealed: boolean): FolderPress {
  const chosenClosed = folderClosed(cold, collapsed, false)
  return { release: revealed, toggle: !revealed || !chosenClosed }
}

/**
 * Ranks while the pointer holds the rail: a folder it was showing keeps the place it had when the pointer came in,
 * and one that wasn't there (a folder just added, a Thread just started somewhere new) takes its own, so it lands in
 * its place rather than at the end.
 */
export function heldFolderRanks(held: FolderRanks, ranks: FolderRanks): FolderRanks {
  let next: FolderRanks | undefined
  for (const [key, at] of Object.entries(ranks)) {
    if (key in held) continue
    next ??= { ...held }
    next[key] = at
  }
  return next ?? held
}

/** A listing without a project can hold the newest Thread, even alongside local scratch work. */
export function localScratchOnly(folder: ThreadFolder): boolean {
  return folder.cwd === null && !folder.remote && !folder.rows.some((row) => "key" in row && row.elsewhere)
}

function compareFolders(a: ThreadFolder, b: ThreadFolder, sortBy: RailSortBy): number {
  if (localScratchOnly(a)) return 1
  if (localScratchOnly(b)) return -1
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.pinned && b.pinned) return a.pinRank - b.pinRank
  if (sortBy === "name") return a.name.localeCompare(b.name)
  return b.order.localeCompare(a.order)
}

/** The folders in Projects' order: in "recent", each takes its place from `ranks` (`workedFolderRanks`) where it has one. */
export function orderThreadFolders(
  folders: readonly ThreadFolder[],
  ranks: FolderRanks,
  sortBy: RailSortBy
): ThreadFolder[] {
  return folders
    .map((folder) => {
      const held = sortBy === "recent" ? ranks[folder.key] : undefined
      return held !== undefined && held !== folder.order
        ? { ...folder, order: held }
        : folder
    })
    .sort((a, b) => compareFolders(a, b, sortBy))
}

/**
 * Threads by folder, each folder's rows in order.
 *
 * Position never carries status. A row sits by its held recency, a folder by
 * its newest thread — `orderThreadFolders` then places it by when you last
 * worked there — and a thread that starts working, finishes, or fails changes its
 * mark and its folder's chip, nothing else. `priorities` feeds only the
 * folder's aggregate `priority` for that chip.
 */
export function groupThreadFolders({
  refs,
  live = [],
  currentCwd,
  listedProject,
  pinnedThreads,
  pinnedFolders,
  priorities = {},
  activity = {},
  ranks = {},
  rowTitle,
  times,
  started,
  sortBy,
  folderMap = currentFolderMap(),
}: {
  refs: ThreadRef[]
  live?: AcpPresence[]
  currentCwd?: string
  /** The focused conversation's project on its owner, separate from the folder its tools work in. */
  listedProject?: string
  pinnedThreads: string[]
  pinnedFolders: string[]
  priorities?: Record<string, number>
  activity?: Record<string, ThreadFolderActivity>
  /** Held recency from `stableThreadRanks`; a thread without one uses its updatedAt. */
  ranks?: RailRanks
  times?: RailTimes
  rowTitle?: (row: ProjectRow) => string
  started?: (row: ProjectRow) => number
  sortBy: RailSortBy
  /** Worktree folders to the project folders they stand for. */
  folderMap?: FolderMap
}): ThreadFolder[] {
  const recency = (ref: ThreadRef): string => ranks[ref.path]?.at ?? ref.updatedAt ?? ""
  const held = new Set(pinnedThreads)
  const byCwd = new Map<string, ThreadRef[]>()
  const allByCwd = new Map<string, ThreadRef[]>()
  for (const ref of refs) {
    const key = threadFolderKey(ref, folderMap)
    const all = allByCwd.get(key)
    if (all) all.push(ref)
    else allByCwd.set(key, [ref])
    if (!byCwd.has(key)) byCwd.set(key, [])
    if (held.has(ref.path)) continue
    byCwd.get(key)?.push(ref)
  }
  // Each folder's conversations, found in one pass rather than one per folder.
  const liveByCwd = new Map<string, AcpPresence[]>()
  for (const presence of live) {
    const key = threadFolderKey(presence, folderMap)
    if (!byCwd.has(key)) byCwd.set(key, [])
    const present = liveByCwd.get(key)
    if (present) present.push(presence)
    else liveByCwd.set(key, [presence])
  }
  const listedCurrent = listedProject ? filedUnder(listedProject, NO_FOLDERS) : undefined
  const normalizedCurrent = listedCurrent === undefined ? folderPath(currentCwd, folderMap) : folderMap.same?.get(listedCurrent) ?? listedCurrent
  const currentKey =
    [...byCwd.keys()]
      .filter(
        (key) =>
          key &&
          (key === normalizedCurrent || normalizedCurrent.startsWith(`${key}/`))
      )
      .sort((left, right) => right.length - left.length)[0] ?? normalizedCurrent
  if (currentKey && !byCwd.has(currentKey)) byCwd.set(currentKey, [])
  // A listing, a local file and a conversation can all represent the same
  // Thread on different devices. Sort the displayed rows before paging them.
  const rowTime = (row: ProjectRow) => {
    if (sortBy === "name") return 0
    const time = sortBy === "created"
      ? started?.(row) ?? ("path" in row ? Date.parse(row.startedAt ?? "") : row.createdAt)
      : times?.get(projectRowKey(row))?.at ?? ("path" in row ? Date.parse(recency(row)) : row.movedAt ?? row.createdAt)
    return Number.isFinite(time) && time !== Number.MAX_SAFE_INTEGER ? time : -Infinity
  }
  const normalizedPinnedFolders = pinnedFolders.map((path) => folderPath(path, folderMap))
  const pinned = new Set(normalizedPinnedFolders)
  const result: ThreadFolder[] = [...byCwd.entries()].map(([key, entries]) => {
    const allEntries = allByCwd.get(key) ?? entries
    const listed = liveByCwd.get(key) ?? []
    // Pinning the last row leaves its heading behind. Its folder still belongs to the same device.
    const remote = !allEntries.length && listed.length && listed.every((row) => row.elsewhere && !folderMap.linked?.has(row.key))
      ? listed.every((row) => row.elsewhere === listed[0]!.elsewhere) ? listed[0]!.elsewhere : "Other devices"
      : undefined
    const present = held.size ? listed.filter((row) => !held.has(row.key)) : listed
    const rows = [...entries, ...present].map((row) => ({
      row,
      time: rowTime(row),
      name: sortBy === "name" ? rowTitle?.(row) ?? row.title ?? "" : "",
      id: row.threadId ?? row.sessionId ?? "",
    })).sort((a, b) => b.time - a.time || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const liveLatest = present.reduce((latest, presence) => Math.max(latest, presence.movedAt ?? presence.createdAt, times?.get(presence.key)?.at ?? 0), 0)
    const latest = allEntries.reduce(
      (top, ref) => ((ref.updatedAt ?? "") > top ? ref.updatedAt! : top),
      liveLatest ? new Date(liveLatest).toISOString() : ""
    )
    const newest = sortBy === "created" ? present.reduce((top, row) => Math.max(top, row.createdAt), 0) : 0
    const order =
      sortBy === "created"
        ? allEntries.reduce(
            (top, ref) => (ref.startedAt ?? "") > top ? ref.startedAt! : top,
            newest ? new Date(newest).toISOString() : ""
          )
        : allEntries.reduce(
            (top, ref) => (recency(ref) > top ? recency(ref) : top),
            liveLatest ? new Date(liveLatest).toISOString() : ""
          )
    let running = present.filter((presence) => presence.status === "running" || presence.status === "starting").length
    let needsInput = present.filter((presence) => presence.status === "needs-permission").length
    let failed = present.filter((presence) => presence.status === "failed").length
    let priority = needsInput ? 5 : failed ? 4 : running ? 2 : 0
    let unread = 0
    let active = 0
    for (const ref of allEntries) {
      priority = Math.max(priority, priorities[ref.path] ?? 0)
      const state = activity[ref.path]
      if (state?.running) running += 1
      if (state?.needsInput) needsInput += 1
      if (state?.failed) failed += 1
      if (state?.unread) unread += 1
      if (state?.active) active += 1
    }
    return {
      key: key || "~",
      name: !key ? "Other sessions" : folderMap.names?.get(key) ?? (isHomePath(key) ? "Home" : looksLikePersonalRuns(key) ? "Automations" : workspaceName(key)),
      cwd: key || null,
      ...(remote && { remote }),
      rows: rows.map(({ row }) => row),
      current: Boolean(currentKey) && key === currentKey,
      pinned:
        Boolean(key) &&
        (pinned.has(key) ||
          allEntries.some((ref) =>
            [ref.cwd, ref.workspace].some(
              (path) => Boolean(path) && pinned.has(folderPath(path, folderMap))
            )
          )),
      pinRank: -1,
      latest,
      order,
      priority,
      running,
      needsInput,
      failed,
      unread,
      active,
    }
  })
  const pinIndex = (folder: ThreadFolder) => {
    const direct = folder.cwd
      ? normalizedPinnedFolders.indexOf(folder.cwd)
      : -1
    if (direct >= 0) return direct
    const entries = allByCwd.get(folder.cwd ?? "") ?? []
    return normalizedPinnedFolders.findIndex((path) =>
      entries.some((ref) =>
        [ref.cwd, ref.workspace].some(
          (candidate) => folderPath(candidate, folderMap) === path
        )
      )
    )
  }
  for (const folder of result) if (folder.pinned) folder.pinRank = pinIndex(folder)
  result.sort((a, b) => compareFolders(a, b, sortBy))
  return result
}
