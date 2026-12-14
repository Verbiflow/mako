import { randomUUID } from "node:crypto"
import { projectKey } from "@mako/protocol/account-rules"
import type { Entry } from "@mako/sessions/entries"
import { pathInside, projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import { isPartial } from "../contracts/history-pages.js"
import { rootThread } from "./thread-tree.js"
import { access, historySlice, type HistoryPlaces, type HistoryPosition, type HistorySession, type HistorySlice, type LocalHistory } from "./history-pages.js"
import type { ThreadHistoryDeps, ThreadHistoryInput } from "./thread-history.js"

export interface ProjectReads {
  local: LocalHistory
  places?: HistoryPlaces
  lastMoved(id: string, revision: number): number | undefined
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

async function candidates(deps: ThreadHistoryDeps, caller: string, selected?: ReadonlySet<string>) {
  const scope = projectOf(deps, caller)
  if (!scope?.own.threadId || !deps.project || scope.own.elsewhere || deps.archived?.(caller))
    throw new Error("This Session has no active project here.")
  const { store, home, own, listed, includes } = scope
  const { places, lastMoved } = deps.project
  const callerThread = scope.own.threadId
  const permission = await access(places, callerThread, rootThread(store.edges(), callerThread), selected)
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
    const activity = Math.max(summary.createdAt, summary.promptedAt ?? 0, lastMoved(live.id, summary.revision) ?? 0)
    if ((rows.get(session)?.activity ?? -1) < activity)
      rows.set(session, { thread, session, conversation: live.id, harness: live.harness, nativeId: live.nativeId, local: true, title: summary.threadTitle ?? live.title, activity })
  }
  let key: string | undefined
  const list = places?.listed()
  if (list && list.account === permission.account) {
    for (const archive of list.archived.values()) for (const row of archive.sessions) excluded.add(row.session)
    if (permission.device) for (const row of list.rows) {
      const { session, thread, runsOn, conversation } = row
      if (selected && !selected.has(session)) continue
      const held = rows.get(session)
      const here = runsOn.kind === "device" && runsOn.deviceId === permission.device
      if (row.state === "moving" || row.move || deps.archived?.(conversation) || (held && held.thread !== thread)) {
        excluded.add(session)
        continue
      }
      if (held?.local && here) {
        if (held.conversation === conversation && held.harness === row.harness && held.nativeId === row.nativeId) {
          held.listed = row
          held.activity = Math.max(held.activity, Date.parse(row.activityAt))
        }
        continue
      }
      if (held?.listed && held.listed.generation >= row.generation) continue
      if (held) rows.delete(session)
      if (runsOn.kind === "cloud" ? !permission.hosted || list.archived.has(runsOn.threadId) : !here && !permission.devices.has(runsOn.deviceId)) continue
      // A path on a different host cannot be resolved through this host's worktrees.
      const folder = row.project?.folder ?? row.folder
      if (row.repository && !here) {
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
  return { rows, identity, permission }
}

function sourceOf(row: HistorySession) {
  return JSON.stringify([row.thread, row.session, row.conversation, row.harness, row.nativeId, row.local, row.listed?.runsOn, row.listed?.generation])
}

type Selection = { session: string; thread: string; activity: number }
type Pending = { lines: string[]; source: HistorySlice["source"]; next?: HistoryPosition; limited: boolean }
type Cursor = { identity: string; expires: number } & (
  | { kind: "list"; remaining: Selection[] }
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
      throw new Error("Use thread project with list or batch, without turn refs, regex or offset.")
    const wanted = input.sessions && new Set(input.sessions.map(({ session }) => session))
    const { rows, identity, permission } = await candidates(deps, caller, wanted)
    const partial = permission.partial
    const expires = Date.now() + CURSOR_MS
    if (input.action === "list") {
      if (input.sessions || input.query || (input.cursor && (input.since || input.until))) throw new Error("List with since and until, or continue with just cursor.")
      const since = input.since ? Date.parse(input.since) : -Infinity
      const until = input.until ? Date.parse(input.until) : Infinity
      if (!(since < until)) throw new Error("Use an inclusive since earlier than the exclusive until.")
      const previous = input.cursor ? held(input.cursor, identity) : undefined
      if (previous && previous.kind !== "list") throw new Error("Use a list cursor.")
      const ordered = previous?.remaining ?? []
      if (!previous) {
        for (const { session, thread, activity } of rows.values()) {
          if (activity < since || activity >= until) continue
          if (ordered.length === MAX_SESSIONS) throw new Error("More than 8192 Sessions. Narrow since and until.")
          ordered.push({ session, thread, activity })
        }
        ordered.sort((a, b) => b.activity - a.activity || a.session.localeCompare(b.session))
      }
      const sessions: { thread: string; session: string; activity: string; source?: string; harness: string; title?: string }[] = []
      let at = 0
      while (at < ordered.length && sessions.length < (input.limit ?? LIST_LIMIT)) {
        const { session, thread, activity } = ordered[at++]!
        const row = rows.get(session)
        if (!row || thread !== row.thread) continue
        const item = { thread, session, activity: new Date(activity).toISOString(), source: row.local ? "local" : row.listed?.runsOn.kind, harness: row.harness, title: row.title && project.hide(row.title).slice(0, 120) }
        if (JSON.stringify([...sessions, item]).length > 11_500) { at--; break }
        sessions.push(item)
      }
      const next = at < ordered.length ? save({ kind: "list", identity, expires, remaining: ordered.slice(at) }) : undefined
      return JSON.stringify({ sessions, next, partial })
    }
    if (!input.sessions?.length || input.sessions.length > BATCH_LIMIT || input.limit || input.since || input.until || input.cursor)
      throw new Error("Batch takes one to four Sessions from list, with each Session's cursor and an optional literal query.")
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
