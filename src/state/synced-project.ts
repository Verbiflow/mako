import { SYNC_WINDOW_MS } from "@mako/host/contracts/sync-window"
import type { CloudAccount, ThreadRef } from "@/lib/types"
import type { ListedProjectSource } from "@mako/host/contracts/live-conversations"
import { projectFolder, projectPathKey } from "@mako/host/contracts/worktree-paths"
import { acpStore, railAcpStore, type AcpConversation, type AcpState } from "./acp-state"
import { cloudAccountStore } from "./cloud-account"
import { listedDesktop } from "./listed-desktop"
import { checkProjectLinks, projectLinks, type ProjectCandidates } from "./project-links"
import { worktreesStore } from "./worktrees"
import { threadsStore } from "./thread-store"

export interface ProjectDevice {
  /** A collision qualifies the window key only. Owner requests always use the source journal. */
  view?: string
  name: string
  folder: string
  source: ListedProjectSource
  offline: boolean
}

export interface SyncedProject {
  folder: string
  devices: ProjectDevice[]
  local?: string
}

type Account = CloudAccount["state"]

/** A rail path is an address on its owner. Only the owner's project, never an individual worktree, accepts a new Thread. */
function owner(row: AcpConversation, account?: Account): ProjectDevice | undefined {
  const project = row.rail?.project
  const source = listedDesktop(row, account)
  if (!source || !row.elsewhere || !project || account?.status !== "signed-in") return
  // A refusal clears the quiet clock. A saved page can outlast it too, until its owner answers.
  const offline = row.quietSince !== undefined || !!row.copy || (row.kind === "live" && !!row.readRefusal) || account.connection !== "connected"
  return { source, folder: project.folder, name: row.elsewhere, offline, ...row.key !== source.conversation && { view: row.key } }
}

/** The exact placement is still listed, its owner there or away: what keeps its rows under a linked heading. */
function listedPlacement(choice: ProjectDevice, state: AcpState, account?: Account): ProjectDevice | undefined {
  const { source } = choice
  const row = state.conversations[choice.view ?? source.conversation]
  const current = row && owner(row, account)
  return current && current.folder === choice.folder && current.source.account === source.account &&
    current.source.device === source.device && current.source.thread === source.thread && current.source.session === source.session &&
    current.source.conversation === source.conversation && current.source.generation === source.generation ? current : undefined
}

/** The exact placement is listed and its owner is there to take a new Thread. */
export function availableProject(choice: ProjectDevice, state: AcpState, account?: Account): boolean {
  const current = listedPlacement(choice, state, account)
  return !!current && !current.offline
}

/**
 * Other devices' own folders of the project `identity` names (`ListedProject.identity`, the account's recorded identity,
 * so a folder holding more or fewer of a project folder's repositories counts), as their Threads there are listed: per
 * device, the placement of its newest Thread whose owner is there to take a new one. What a new Thread of this
 * device's folder of the project starts in on that device.
 */
export function identityOwners(identity: string, state: AcpState, account?: Account): ProjectDevice[] {
  const found = new Map<string, { place: ProjectDevice; at: number }>()
  for (const row of Object.values(state.conversations)) {
    if (!row.elsewhere || row.rail?.project?.identity !== identity) continue
    const place = owner(row, account)
    if (!place || !availableProject(place, state, account)) continue
    const at = Math.max(row.createdAt, row.activityAt ?? 0, row.promptedAt ?? 0)
    const held = found.get(place.source.device)
    if (!held || at > held.at) found.set(place.source.device, { place, at })
  }
  return Array.from(found.values(), (item) => item.place)
}

interface Group {
  at: number
  busy: boolean
  listed: boolean
  local?: string
  devices: Map<string, { place: ProjectDevice; live: boolean }>
}

function group(): Group {
  return { at: 0, busy: false, listed: false, devices: new Map() }
}

/** Both a cold click and the idle pass include every owner, even those with older Threads. */
function include(target: Group, key: string, row: AcpConversation, account?: Account, matching?: ProjectCandidates) {
  if (row.elsewhere) {
    target.listed = true
    const place = owner(row, account)
    if (!place || projectPathKey(place.folder) !== key) return
    const held = target.devices.get(place.source.device)
    // For a new draft prefer an owner that actually answered over a catalog row alone.
    // Never replace an existing draft’s source or treat a live answer as permission.
    const live = row.kind === "live" && !!row.hydrated && !place.offline
    matching?.listed(place, row.key, live)
    if (!held || (held.place.offline && !place.offline) || (live && !held.live))
      target.devices.set(place.source.device, { place, live })
  } else if (row.kind === "live" && row.session.nativeId && projectPathKey(row.cwd) === key) {
    target.local = row.cwd
  } else return
  // A fresh snapshot or prompt may already be ahead of the account's last listing.
  target.at = Math.max(target.at, row.createdAt, row.movedAt ?? 0, row.activityAt ?? 0, row.promptedAt ?? 0)
  if (row.kind === "live" && !row.quietSince &&
      (row.session.status === "running" || row.session.status === "starting" || row.permission))
    target.busy = true
}

function location(folder: string, target: Group): SyncedProject | undefined {
  if (target.listed) return { folder, local: target.local, devices: Array.from(target.devices.values(), item => item.place) }
}

function nativeRoot(thread: ThreadRef) {
  const path = thread.workspace ?? thread.cwd
  return projectFolder(thread.worktrees, path) ?? path
}

interface Entry {
  key: string
  until: number
  project: SyncedProject | undefined
}

/** Yield during discovery too, so even one project with a long history can give way to a click. */
function* recentProjects(rows: AcpState["conversations"], account: Account, threads: readonly ThreadRef[], now: number, matching: ProjectCandidates) {
  const { folderMap } = worktreesStore.get()
  const groups = new Map<string, Group>()
  const get = (key: string) => {
    let found = groups.get(key)
    if (!found) groups.set(key, found = group())
    return found
  }
  let count = 0
  for (const id in rows) {
    const row = rows[id]!
    const key = projectPathKey(row.elsewhere ? row.rail?.project?.folder ?? row.cwd : row.cwd)
    include(get(key), key, row, account, matching)
    if (!row.elsewhere && row.kind === "live" && row.cwd) matching.local(folderMap(row.cwd) ?? row.cwd)
    // A worktree spelling must still block fallback to an unrelated local folder on a cold or warm click.
    if (row.elsewhere && projectPathKey(row.cwd) !== key) get(projectPathKey(row.cwd)).listed = true
    if (++count % 256 === 0) yield
  }
  for (const thread of threads) {
    const root = nativeRoot(thread)
    if (root) {
      if (!thread.workspaceMissing) matching.local(folderMap(root) ?? root)
      const target = get(projectPathKey(root))
      target.local ??= root
      target.at = Math.max(target.at, Date.parse(thread.updatedAt ?? thread.startedAt ?? "") || 0)
    }
    if (++count % 256 === 0) yield
  }
  // Only the full roster can rule out ambiguous roots. It needn't wait for
  // sorting the recent projects or warming destinations for the composer.
  yield matching.pairs()
  const recent = [...groups].filter(([, item]) => item.busy || item.at >= now - SYNC_WINDOW_MS)
  for (const [key, item] of recent.sort(([, a], [, b]) => Number(b.busy) - Number(a.busy) || b.at - a.at))
    yield { key, until: item.busy ? Infinity : Math.min(item.at, now) + SYNC_WINDOW_MS, project: location(key, item) }
}

const warm = new Map<string, Entry>()
let recheck: ((conversation?: string) => void) | undefined
export function refreshProjectLinks(conversation?: string) {
  recheck?.(conversation)
}

/** Rail changes invalidate synchronously. One alarm retires the oldest entries even on a quiet rail. */
export function prepareRecentProjects() {
  let pending: number | undefined
  let scheduled = false
  let discover: (() => void) | undefined
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    void scheduler.postTask(() => {
      scheduled = false
      discover?.()
    })
  }
  let alarm: ReturnType<typeof setTimeout> | undefined
  const ordered: Entry[] = []
  let rows: AcpState["conversations"] | undefined
  let threads: readonly ThreadRef[] | undefined
  let account: Account | undefined
  const expire = () => {
    const now = Date.now()
    while (ordered.length) {
      const oldest = ordered.at(-1)!
      if (oldest.until >= now) {
        alarm = setTimeout(expire, oldest.until - now + 1)
        return
      }
      warm.delete(oldest.key)
      ordered.pop()
    }
  }
  const clear = () => {
    discover = undefined
    if (pending !== undefined) cancelIdleCallback(pending)
    clearTimeout(alarm)
    ordered.length = 0
    warm.clear()
  }
  const links = checkProjectLinks()
  let mapping = worktreesStore.get().folderMap
  const change = () => {
    const next = cloudAccountStore.get().account?.state
    if (rows === railAcpStore.get().conversations && threads === threadsStore.get().threads && next === account && mapping === worktreesStore.get().folderMap) return
    mapping = worktreesStore.get().folderMap
    // Only another account or device, or a sign-out, forgets what was proved. An owner away, or this device's own link
    // down, keeps each listed placement's link, so its Threads stay under the heading they were filed under.
    if (account?.status !== "signed-in" || next?.status !== "signed-in" ||
        account.account.id !== next.account.id || account.device.id !== next.device.id) links.clear()
    else links.retain(place => !!listedPlacement(place, railAcpStore.get(), next))
    clear()
    rows = railAcpStore.get().conversations
    threads = threadsStore.get().threads
    account = next
    if (!globalThis.requestIdleCallback || account?.status !== "signed-in") return
    const matching = links.candidates()
    const device = account.device.id
    const work = recentProjects(rows, account, threads, Date.now(), matching)
    const prepare = (deadline?: IdleDeadline) => {
      pending = undefined
      const start = performance.now()
      do {
        const entry = work.next()
        if (entry.done) {
          expire()
          return
        }
        if (Array.isArray(entry.value)) {
          discover = undefined
          void links.check(device, entry.value)
          if (!deadline) break
        } else if (entry.value) {
          warm.set(entry.value.key, entry.value)
          if (Number.isFinite(entry.value.until)) ordered.push(entry.value)
        }
      } while ((!deadline || deadline.timeRemaining() > 1) && performance.now() - start < 4)
      if (discover) schedule()
      else pending = requestIdleCallback(prepare)
    }
    // Coalesce bursts of listings into one visible task. Idle callbacks can
    // starve during startup, while these headings are already on screen.
    if (account.connection === "connected" && globalThis.scheduler) {
      discover = prepare
      schedule()
    } else pending = requestIdleCallback(prepare)
  }
  let checked = Date.now()
  recheck = conversation => {
    checked = Date.now()
    links.recheck(conversation)
    rows = undefined
    change()
  }
  const refresh = () => { if (Date.now() - checked >= 60_000) refreshProjectLinks() }
  const stop = [railAcpStore.subscribe(change), threadsStore.subscribe(change), cloudAccountStore.subscribe(change), worktreesStore.subscribe(change)]
  globalThis.window?.addEventListener?.("focus", refresh)
  change()
  return () => {
    globalThis.window?.removeEventListener?.("focus", refresh)
    recheck = undefined
    links.clear()
    for (const unsubscribe of stop) unsubscribe()
    clear()
  }
}

export function listedProject(folder: string): SyncedProject | undefined {
  const key = projectPathKey(folder)
  const links = projectLinks.get().projects.get(key)
  if (links?.length) {
    const current = links.filter(item => availableProject(item.place, acpStore.get(), cloudAccountStore.get().account?.state))
    if (current.length) return { folder, local: current[0]!.local, devices: current.map(item => item.place) }
  }
  const cached = warm.get(key)
  if (cached && cached.until >= Date.now()) return cached.project && { ...cached.project, folder }
  const target = group()
  const account = cloudAccountStore.get().account?.state
  for (const row of Object.values(acpStore.get().conversations)) {
    const root = row.rail?.project?.folder
    if (projectPathKey(row.cwd) === key || (root && projectPathKey(root) === key)) include(target, key, row, account)
  }
  const project = location(folder, target)
  if (project && !project.local) {
    for (const thread of threadsStore.get().threads) {
      const root = nativeRoot(thread)
      if (root && projectPathKey(root) === key) {
        project.local = root
        break
      }
    }
  }
  return project
}
