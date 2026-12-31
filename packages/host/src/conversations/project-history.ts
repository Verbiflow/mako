import { randomUUID } from "node:crypto"
import { HISTORY_DEVICES, type HistoryPosition as Earlier, type HistoryQuery } from "@mako/protocol/session-history"
import { projectKey, ProjectKeySchema } from "@mako/protocol/account-rules"
import type { Entry } from "@mako/sessions/entries"
import { peerReferenceId, type HistoryLine } from "../contracts/cloud-history.js"
import { peerReadRefusal, PEER_REFUSALS } from "../contracts/host-connection.js"
import { maskWritten } from "../base/written-mask.js"
import { pathInside, projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import type { Memory } from "../contracts/memory.js"
import { isPartial } from "../contracts/history-pages.js"
import { rootThread } from "./thread-tree.js"
import { access, historySlice, type HistoryPlaces, type HistoryPosition, type HistorySession, type HistorySlice, type LocalHistory } from "./history-pages.js"
import type { DispatchCaller } from "./dispatch-origin.js"
import type { ThreadHistoryDeps, ThreadHistoryInput } from "./thread-history.js"

export interface ProjectReads {
  projectKey?(folder: string): Promise<string>
  memories?(session: string, conversation: string): Memory[] | undefined
  local: LocalHistory
  places?: HistoryPlaces
  lastMoved(id: string): number | undefined
  origin(folder: string): string | undefined
  hide<T>(value: T): T
}

export const BATCH_LIMIT = 4
export const LIST_LIMIT = 20
const MAX_SESSIONS = 8192
const CURSOR_MS = 5 * 60_000
const CURSOR_COUNT = 32

/** Worktrees can be nested and the first worktree may already be retired. */
export function projectOf(deps: ThreadHistoryDeps, caller: string) {
  const store = deps.store()
  const listed = deps.conversations()
  const own = listed.find((summary) => summary.session.id === caller)
  if (!store || !own?.session.cwd) return
  const worktrees = store.worktrees()
  const folders = new Map<string, string>()
  function folderOf(path: string) {
    const known = folders.get(path)
    if (known) return known
    const found = worktreeIn(worktrees, path)
    const folder = found ? projectFolderOf(found, path, worktrees) : path
    const origin = deps.project?.origin(folder) ?? folder
    folders.set(path, origin)
    return origin
  }
  const home = folderOf(own.session.cwd)
  function includes(path: string) {
    const folder = folderOf(path)
    return !!folder && (pathInside(home, folder) || pathInside(folder, home))
  }
  return { store, own, home, listed, includes }
}

export async function candidates(deps: ThreadHistoryDeps, caller: string, selected?: ReadonlySet<string>, reference?: string, localOnly = false) {
  const scope = projectOf(deps, caller)
  if (!scope?.own.threadId || !deps.project || scope.own.elsewhere || deps.archived?.(caller))
    throw new Error("This Session has no active project here.")
  const { store, home, own, listed, includes } = scope
  const { places, lastMoved } = deps.project
  const callerThread = scope.own.threadId
  const apex = rootThread(store.edges(), callerThread)
  const permission = await access(places, callerThread, apex, localOnly ? "local" : selected)
  const rows = new Map<string, HistorySession>()
  const excluded = new Set<string>()
  for (const summary of listed) {
    const { threadId: thread, sessionId: session, session: live } = summary
    if (!session || !thread || (selected && !selected.has(session))) continue
    if (deps.archived?.(live.id) || !live.cwd || !includes(live.cwd)) {
      excluded.add(session)
      continue
    }
    if (summary.elsewhere !== undefined) continue
    const activity = Math.max(summary.createdAt, summary.promptedAt ?? 0, lastMoved(live.id) ?? 0)
    if ((rows.get(session)?.activity ?? -1) < activity)
      rows.set(session, { thread, session, conversation: live.id, harness: live.harness, nativeId: live.nativeId, local: true, title: summary.threadTitle ?? live.title, activity })
  }
  const current = new Set<string>()
  let key: string | undefined
  const list = places?.listed()
  if (list && list.account === permission.account) {
    for (const archive of list.archived.values()) for (const row of archive.sessions) excluded.add(row.session)
    if (permission.device) for (const row of list.rows) {
      const { session, thread, runsOn, conversation } = row
      if (selected && !selected.has(session)) continue
      current.add(session)
      const held = rows.get(session)
      const here = runsOn.kind === "device" && runsOn.deviceId === permission.device
      if (row.state === "moving" || row.move || deps.archived?.(conversation) || (held && held.thread !== thread)) {
        excluded.add(session)
        continue
      }
      // Only an exact attachment can check project membership without a grant. A conflicting
      // placement leaves the Session unresolved, even if another row matches the attachment.
      if (reference && (runsOn.kind !== "device" || here || row.continued ||
          peerReferenceId({ ...row, account: list.account, device: runsOn.deviceId }, row.harness) !== reference)) {
        excluded.add(session)
        continue
      }
      if (held?.local && here) {
        if (held.conversation === conversation && held.harness === row.harness && held.nativeId === row.nativeId) {
          // The account may still echo a file timestamp reported by an older host. This journal owns its activity.
          held.listed = row
        }
        continue
      }
      if (held?.listed && held.listed.generation >= row.generation) continue
      if (held) rows.delete(session)
      if (localOnly) continue
      if (runsOn.kind === "cloud") {
        if (!permission.hosted || list.archived.has(runsOn.threadId)) continue
      } else if (!reference && !here && !permission.devices.has(runsOn.deviceId)) continue
      // A path on a different host cannot be resolved through this host's worktrees.
      const folder = row.project?.folder ?? row.folder
      // A device reports the project it filed this Session under. Its checkout may be a
      // single member of that project, or have no repository metadata at all.
      const reported = runsOn.kind === "device" && !here ? row.project?.identity : undefined
      if (reported !== undefined) {
        key ??= await places!.projectKey(home)
        if (reported !== key || !ProjectKeySchema.safeParse(reported).success) continue
      } else if (row.repository && !here) {
        key ??= await places!.projectKey(home)
        if (projectKey(row.repository.url, "") !== key) continue
      } else if (!folder || folder.split(/[\\/]/).includes("..") || !pathInside(home, folder)) continue
      const activity = Math.max(Date.parse(row.activityAt), Date.parse(row.promptedAt ?? row.createdAt))
      rows.set(session, { session, thread, conversation, listed: row, harness: row.harness, nativeId: row.nativeId, title: row.threadTitle ?? row.title, activity })
    }
  }
  for (const session of excluded) rows.delete(session)
  const identity = JSON.stringify([caller, own.sessionId, callerThread, home, permission.account, permission.device])
  if (permission.account !== places?.cloud()?.accountId?.()) throw new Error("The account changed. List this project again.")
  async function older(range: Pick<HistoryQuery, "since" | "until" | "before" | "sessions">) {
    // Even today's range may contain a copy beyond a device's recent feed limit.
    const cloud = places?.cloud()
    const { account, device, devices } = permission
    if (!account || !device || !places || !cloud?.historyPage) return
    const project = ProjectKeySchema.safeParse(key ?? await places.projectKey(home)).data
    if (!project || cloud.accountId?.() !== account) return
    const owners = [device, ...devices].slice(0, HISTORY_DEVICES)
    const page = await cloud.historyPage({ account, caller: callerThread, apex, project, devices: owners, ...range }).catch(() => undefined)
    if (places.cloud()?.accountId?.() !== account) throw new Error("The account changed. List this project again.")
    if (!page || page.partial || owners.length <= devices.size) permission.partial = true
    if (!page) return
    for (const item of page.rows) {
      const { session, thread, conversation, generation, harness, nativeId, activity } = item
      if (selected && !selected.has(session)) continue
      if (!owners.includes(item.device) || item.project !== project || excluded.has(session) || current.has(session) || deps.archived?.(conversation)) continue
      const held = rows.get(session)
      if (held) {
        // A listing can outlive the local journal. Only its own, matching backup is a fallback.
        if (selected && held.local && item.device === device && held.thread === thread && held.conversation === conversation &&
          held.harness === harness && held.nativeId === nativeId) held.copy = { device, generation }
        continue
      }
      rows.set(session, { session, thread, conversation, harness, nativeId, activity, copy: { device: item.device, generation } })
    }
    return page
  }
  const missing = selected && [...selected].filter((session) => {
    if (current.has(session) || excluded.has(session)) return false
    const held = rows.get(session)
    return !held || !!held.nativeId
  })
  if (!localOnly && !reference && missing?.length) await older({ sessions: missing })
  return { rows, identity, permission, older, home, callerThread, callerSession: own.sessionId }
}

export function sourceOf(row: HistorySession) {
  return JSON.stringify([row.thread, row.session, row.conversation, row.harness, row.nativeId, row.local, row.copy, row.listed?.runsOn, row.listed?.generation, row.listed?.project?.identity])
}

/** A person's chip selects one live placement. The caller still needs the same project and signed
 * device access as a batch read. A refusal cannot switch the reference to a backup or another fork. */
export async function peerHistory(deps: ThreadHistoryDeps, caller: string, origin: DispatchCaller, id: string, harness: string) {
  const project = deps.project
  const session = id.split(":")[1]
  if (!project?.places || !session || !/^peer-v1:[a-f0-9-]{36}:[a-f0-9]{64}$/.test(id)) return
  const resolve = async () => {
    const match = await candidates(deps, caller, new Set([session]), id).catch(() => undefined)
    if (!match || match.callerThread !== origin.thread || match.callerSession !== origin.session) return
    const { permission, rows, identity } = match
    const row = rows.get(session)
    const owner = row?.listed?.runsOn
    if (!permission.account || permission.account !== origin.account || permission.device !== origin.device ||
        permission.partial || project.places?.cloud()?.cloudOrigin?.() !== origin.origin ||
        !row || row.local || row.harness !== harness || owner?.kind !== "device") return
    return { row, permission, identity, source: sourceOf(row), readable: permission.devices.has(owner.deviceId) }
  }
  const needsFiles = { error: "Reading this attached conversation requires a current file grant for this Thread or its Apex. Ask the person to review file access on the other device before retrying." }
  const selected = await resolve()
  // Give the same answer for every unresolved placement, including incomplete trust data.
  const unresolved = { error: "Mako couldn't verify this attachment against the current project and device access. Retry the exact attachment after sync. If it still fails, ask for a fresh attachment." }
  if (!selected) return unresolved
  if (!selected.readable) return needsFiles
  // No native ID means historySlice cannot fall through to a record copy.
  const page = await historySlice(project.local, project.places, { ...selected.row, nativeId: undefined }, selected.permission).catch(error => {
    const refusal = error instanceof Error && peerReadRefusal(error.message)
    return refusal ? { error: PEER_REFUSALS[refusal] } : null
  })
  const current = await resolve()
  if (!current || current.identity !== selected.identity || current.source !== selected.source) return unresolved
  if (!current.readable) return needsFiles
  if (page && "error" in page) return page
  if (page?.source !== "device")
    return { error: "Mako couldn't read this attachment from the other device. Retry when the device is reachable. This device link cannot use a saved copy." }
  const lines: HistoryLine[] = []
  for (const entry of page.entries) {
    if (entry.type === "user" || entry.type === "text")
      lines.push({ type: entry.type, text: maskWritten(project.hide(entry.text)) })
  }
  if (!lines.length) return { error: "This page has no user or assistant messages. Ask for the relevant excerpt." }
  return { lines, title: current.row.title }
}

type Selection = { session: string; thread: string; activity: number }
const order = (a: Pick<Selection, "activity" | "session">, b: Pick<Selection, "activity" | "session">) =>
  b.activity - a.activity || a.session.localeCompare(b.session)

type Pending = { lines: string[]; source: HistorySlice["source"]; next?: HistoryPosition; limited: boolean }
type Cursor = { identity: string; expires: number } & (
  | { kind: "list"; remaining: Selection[]; range?: { since?: number; until?: number; before?: Earlier } }
  | { kind: "batch"; source: string; query?: string; pending: Pending }
)

/** Keep only unreturned excerpts and coordinates, never a credential, record store, or whole transcript. */
export function projectHistory(deps: ThreadHistoryDeps, excerpt: (entry: Entry, pattern?: RegExp) => string | undefined) {
  const cursors = new Map<string, Cursor>()
  function save(value: Cursor) {
    const key = randomUUID()
    cursors.set(key, value)
    for (const [id, cursor] of cursors) if (cursors.size > CURSOR_COUNT || cursor.expires <= Date.now()) cursors.delete(id)
    return key
  }
  function held(key: string, identity: string) {
    const found = cursors.get(key)
    if (!found || found.identity !== identity || found.expires <= Date.now()) throw new Error("History cursor expired or unavailable. Start a new selection.")
    return found
  }

  return async (caller: string, input: ThreadHistoryInput, pattern?: RegExp) => {
    const project = deps.project
    if (!project || input.thread !== "project" || input.turns || input.ref || input.regex || input.offset !== undefined)
      throw new Error("Use thread project to list Sessions, and sessions to read them, without turns, ref, regex or offset.")
    const wanted = input.sessions && new Set(input.sessions.map(({ session }) => session))
    const { rows, identity, permission, older } = await candidates(deps, caller, wanted)
    const partial = permission.partial
    const expires = Date.now() + CURSOR_MS
    if (input.action === "list") {
      if (input.sessions || input.query || (input.cursor && (input.since || input.until))) throw new Error("List with since and until, or continue with just cursor.")
      const since = input.since ? Date.parse(input.since) : -Infinity
      const until = input.until ? Date.parse(input.until) : Infinity
      if (!(since < until)) throw new Error("Use an inclusive since earlier than the exclusive until.")
      const previous = input.cursor ? held(input.cursor, identity) : undefined
      if (previous && previous.kind !== "list") throw new Error("Use a list cursor.")
      const ordered = previous?.remaining.slice() ?? []
      if (!previous) {
        for (const { session, thread, activity } of rows.values()) {
          if (activity < since || activity >= until) continue
          if (ordered.length === MAX_SESSIONS) throw new Error("More than 8192 Sessions. Narrow since and until.")
          ordered.push({ session, thread, activity })
        }
      }
      const range = previous ? previous.range : { since: input.since ? since : undefined, until: input.until ? until : undefined, before: undefined }
      const page = range && await older(range)
      // An unanswered metadata request proves nothing about the next row. Keep both positions.
      if (previous?.range?.before && !page)
        return JSON.stringify({ sessions: [], next: input.cursor, partial: true })
      // One metadata page per call. A filtered-out row still advances the server's scan.
      const local = new Set(ordered.map((row) => row.session))
      for (const row of rows.values()) if (row.copy && !local.has(row.session)) ordered.push({ session: row.session, thread: row.thread, activity: row.activity })
      ordered.sort(order)
      const sessions: { thread: string; session: string; activity: string; source?: string; harness: string; title?: string }[] = []
      let at = 0
      while (at < ordered.length && sessions.length < Math.min(input.limit ?? LIST_LIMIT, LIST_LIMIT)) {
        const itemAt = ordered[at]
        if (page?.next && order(itemAt, page.next) > 0) break
        at++
        const { session, thread, activity } = itemAt
        const row = rows.get(session)
        if (!row || thread !== row.thread) continue
        const item = { thread, session, activity: new Date(activity).toISOString(), source: row.local ? "local" : row.copy ? "copy" : row.listed?.runsOn.kind, harness: row.harness, title: row.title && project.hide(row.title).slice(0, 120) }
        if (JSON.stringify([...sessions, item]).length > 11_500) { at--; break }
        sessions.push(item)
      }
      const rest = ordered.slice(at)
      const remaining = rest.filter(({ session }) => local.has(session))
      const last = ordered[at - 1]
      const before = page && last && rest.length > remaining.length
        ? { through: page.through, activity: last.activity, session: last.session }
        : page?.next
      const next = remaining.length || before ? save({ kind: "list", identity, expires, remaining, range: before && { ...range, before } }) : undefined
      return JSON.stringify({ sessions, next, partial: permission.partial })
    }
    if (!input.sessions?.length || input.sessions.length > BATCH_LIMIT || input.limit || input.since || input.until || input.cursor)
      throw new Error("sessions takes one to four Sessions from the list, each with its own cursor, and an optional literal query; no limit, since, until or cursor.")
    const results: { session: string; thread?: string; source?: string; entries?: string[]; next?: string; limited?: boolean; unavailable?: boolean; retry?: string }[] = []
    const selected = new Map<string, string>()
    if (!rows.size) throw new Error("The selected Sessions are unavailable to this project. List again.")
    for (const { session, cursor } of input.sessions) {
      if (results.some((result) => result.session === session)) continue
      const row = rows.get(session)
      if (!row) {
        results.push({ session, unavailable: true, retry: cursor })
        continue
      }
      const source = sourceOf(row)
      selected.set(session, source)
      const previous = cursor ? held(cursor, identity) : undefined
      if (previous && (previous.kind !== "batch" || previous.source !== source || previous.query !== input.query))
        throw new Error("This cursor belongs to another Session or query.")
      let pending = previous?.pending
      if (!pending?.lines.length) {
        const page = await historySlice(project.local, project.places, row, permission, pending?.next).catch(() => null)
        if (!page) {
          results.push({ session, unavailable: true, retry: cursor })
          continue
        }
        const lines: string[] = []
        let limited = false
        for (const entry of page.entries.reverse()) {
          if (isPartial(entry) || (entry.type === "tool" && entry.historyRest)) limited = true
          const line = excerpt(project.hide(entry), pattern)
          if (line) lines.push(line.slice(0, 320))
        }
        pending = { lines, source: page.source, next: page.next, limited }
      }
      const entries: string[] = []
      for (const line of pending.lines) {
        if (JSON.stringify([...entries, line]).length > 2400) break
        entries.push(line)
      }
      const lines = pending.lines.slice(entries.length)
      const next = lines.length || pending.next ? save({ kind: "batch", identity, source, query: input.query, expires, pending: { ...pending, lines } }) : undefined
      results.push({ session, thread: row.thread, source: pending.source, entries, next, limited: pending.limited })
    }
    // A grant, owner or project can change even while the last page is in flight.
    const current = await candidates(deps, caller, wanted)
    for (const [session, source] of selected) {
      const row = current.rows.get(session)
      if (current.identity !== identity || !row || sourceOf(row) !== source) throw new Error("Access or ownership changed while reading. List this project again.")
    }
    return JSON.stringify({ results, partial: partial || results.some((result) => result.unavailable || result.limited) })
  }
}
