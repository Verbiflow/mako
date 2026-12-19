import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { ArchiveItem, ArchiveSession, HistoryPosition } from "@mako/protocol/session-history"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { isJournalRecords } from "@mako/sessions/journal-records"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import { maskWritten } from "../base/written-mask.js"
import { historyMatch, type CloudHistoryAnswer, type CloudHistoryRequest, type CloudProject, type HistoryLine, type HistoryRow, type LocalHistoryTarget } from "../contracts/cloud-history.js"
import { projectIdentityName } from "../contracts/project-identity.js"
import type { ArchiveSlice } from "./archive-reader.js"
import type { AccountListNotice, CloudAccount } from "./cloud-account-methods.js"
import { SYNC_WINDOW_MS } from "../contracts/sync-window.js"
import { coldHistoryRow } from "../contracts/thread-list.js"
import { historyChain, historyKey, mentionId, sameCoordinates, type HistoryIndex, type HistoryRecord } from "./history-index.js"

type Find = Extract<CloudHistoryRequest, { kind: "find" }>
interface Results {
  current(): boolean
  folder?: string
  entries: Map<string, HistoryRecord[]>
  /** Another device's Sessions found by their words in the account's Thread index, as the account holds each now. */
  found: Map<string, ArchiveItem>
}

type Reader = Pick<CloudAccount, "currentDevice" | "sessionAccount" | "sessionEnrollment" | "devices" | "archivePage" | "readArchive" | "threadIndexPage">

/** What every read of the account goes through: the reader as it was signed in when it began, and `valid` while it still is. */
interface ReaderContext {
  cloud: Reader
  enrollment: string
  reader: string
  scope: { account: string; device: string }
  listed(): Map<string, ListedSession>
  valid(): boolean
  revision: number
  archivePage: NonNullable<Reader["archivePage"]>
  readArchive: NonNullable<Reader["readArchive"]>
  devices: NonNullable<Reader["devices"]>
}

/** How many saved Sessions a search looks up for one of the index's Threads: its newest first. */
const FOUND_SESSIONS = 3
interface Sources {
  cloud(): Reader | undefined
  index?: HistoryIndex
  access?(): (row: ArchiveSession) => LocalHistoryTarget | undefined
  listed(): Iterable<ListedSession>
  folder(client: string): string | undefined
  project(folder: string): Promise<string | undefined>
}

interface Selection {
  item: ArchiveItem
  parent?: Selection
  page?: { version: string; earlier?: ArchiveSlice["earlier"] }
}
interface Search {
  current(): boolean
  owners: Map<string, string>
  project?: string
  items: Map<string, Selection>
  sessions: Map<string, string>
  opened: Set<Selection>
  cursors: Map<string, { before: HistoryPosition; parent?: Selection }>
}

function matches(item: ArchiveSession & { device: string }, row: ListedSession) {
  return !row.move && !row.continued && row.state !== "moving" && row.thread === item.thread && row.generation === item.generation &&
    row.runsOn.kind === "device" && row.runsOn.deviceId === item.device &&
    row.harness === item.harness && row.conversation === item.conversation &&
    (!row.nativeId || row.nativeId === item.nativeId)
}

function displayLines(page: ArchiveSlice) {
  const lines: HistoryLine[] = []
  for (const line of page.entries) {
    if (line.type === "text" || line.type === "user") lines.push({ type: line.type, text: maskWritten(line.text) })
  }
  return lines
}

/** The most of the rail's folders a `projects` request reads the projects of. */
const RAIL_FOLDERS = 500

/** The project a saved Session is a Cloud copy of, as a rail heading names it (`CloudProject.id`). */
function cloudProjectId(record: HistoryRecord): string | undefined {
  return record.item.project ? `project:${record.item.project}` : record.folder ? `folder:${record.folder}` : undefined
}

/**
 * Whether `chain` (a saved Session, then the Threads that started it) belongs where a rail asks: every one in the same
 * folder, its root's folder `folder` or of its `project` (a worktree or clone of it here since gone), or of the
 * `cloud` project the rail has no folder for. Asked by neither, any.
 */
function asked(chain: readonly HistoryRecord[], folder: string | undefined, project: string | undefined, cloud: string | undefined): boolean {
  const root = chain.at(-1)
  if (folder === undefined && cloud === undefined) return true
  if (!root || chain.some(entry => entry.folder && entry.folder !== root.folder)) return false
  if (cloud !== undefined) return cloudProjectId(root) === cloud
  return root.folder === folder || (!!project && root.item.project === project)
}

const changed = { kind: "changed" } as const
const unavailable = { kind: "unavailable" } as const

/** Search results belong to one desktop window. They never enter the conversation router. */
export class DesktopHistory {
  #revision = 0
  readonly #pending = new Map<string, Promise<ArchiveSlice | null>>()
  readonly #results = new Map<string, Map<Find["surface"], Results>>()
  readonly #views = new Map<string, Search>()
  readonly #sources: Sources
  constructor(sources: Sources) { this.#sources = sources }

  /** A gap or replacement invalidates pending replies too. Unlisting alone can also mean natural ageing.
   * A fresh search can still find a saved Session after it ages out of the short list. */
  invalidate(notice: AccountListNotice) {
    if (!this.#views.size && !this.#results.size) {
      if (notice === "linked" || (notice !== "account-changed" && !("event" in notice))) this.#revision++
      return false
    }
    if (notice !== "linked" && notice !== "account-changed" && "event" in notice) {
      const { event } = notice
      if (event.type !== "sessions-listed" && event.type !== "sessions-unlisted") return false
      const affected = (view: Search) => event.type === "sessions-unlisted"
        ? event.sessions.some(session => view.sessions.has(session))
        : event.sessions.some(row => {
          const id = view.sessions.get(row.session)
          const entry = id && view.items.get(id)
          return entry && !matches(entry.item, row)
        })
      const selected = new Set(event.type === "sessions-unlisted" ? event.sessions : event.sessions.map(row => row.session))
      const found = [...this.#results.values()].some(groups => [...groups.values()].some(group =>
        [...group.entries.values()].some(chain => chain.some(({ item }) => selected.has(item.session)))))
      if (!found && ![...this.#views.values()].some(affected)) return false
    } else if (notice === "account-changed" && [...this.#views.values()].every(view => view.current()) &&
      [...this.#results.values()].every(groups => [...groups.values()].every(group => group.current()))) return false
    this.#revision++
    this.#results.clear()
    this.#views.clear()
    return true
  }

  declare(methods: MethodTable) {
    methods.handle("mako:cloud-history", (request: CloudHistoryRequest) => this.request(request))
  }

  disconnect(client: string) {
    this.#views.delete(client)
    this.#results.delete(client)
  }

  #reader(): ReaderContext | undefined {
    const cloud = this.#sources.cloud()
    const device = cloud?.currentDevice?.()
    const enrollment = cloud?.sessionEnrollment?.()
    if (!cloud?.archivePage || !cloud.readArchive || !cloud.devices || !device || !enrollment) return
    const { account, device: reader } = device
    const scope = { account, device: reader }
    const revision = this.#revision
    const valid = () => {
      const state = cloud.sessionAccount?.().state
      return this.#revision === revision && this.#sources.cloud() === cloud && cloud.sessionEnrollment?.() === enrollment &&
        isDeepStrictEqual(device, cloud.currentDevice?.()) && state?.status === "signed-in" &&
        state.kept !== "fixture" && state.connection === "connected" && state.device.kind === "desktop" &&
        state.device.id === reader && state.account.id === account && state.account.entitlements.includes("cloud")
    }
    if (!valid()) return
    const listed = () => new Map(Array.from(this.#sources.listed(), row => [row.session, row]))
    return { cloud, enrollment, reader, scope, listed, valid, revision: device.revision,
      archivePage: cloud.archivePage.bind(cloud), readArchive: cloud.readArchive.bind(cloud), devices: cloud.devices.bind(cloud) }
  }

  /** The composer checks a head before sending. A tool must independently verify its caller's exact grant. */
  async reference(id: string, harness: string, checkOnly = false) {
    const context = this.#reader()
    const { index, access } = this.#sources
    if (!context || !index || !access) return
    const { enrollment, reader, scope, valid, listed, archivePage, readArchive } = context
    const saved = await index.read(enrollment)
    const row = saved?.bySession.get(id.split(":")[1] ?? "")
    if (!row) return this.#elsewhere(context, id, harness, checkOnly)
    if (!saved || row.item.harness !== harness || mentionId(enrollment, row.item) !== id) return
    const chain = historyChain(saved, row)
    if (!chain) return
    const current = () => {
      if (!valid() || !index.current(enrollment, chain)) return false
      const live = listed()
      const visible = access()
      return chain.every(({ item }) => {
        const recent = live.get(item.session)
        return (!recent || matches({ ...item, device: reader }, recent)) && !!visible(item)
      })
    }
    const exact = async (record: HistoryRecord) => {
      if (!current()) return
      const page = await archivePage({ ...scope, session: record.item.session })
      const item = page?.rows[0]
      if (item && page.rows.length === 1 && !page.partial && item.device === reader && sameCoordinates(item, record.item) && current()) return item
    }
    const parents = new Map<HistoryRecord, ArchiveItem>()
    for (const ancestor of chain.slice(1).reverse()) {
      const parent = await exact(ancestor)
      if (!parent) return
      parents.set(ancestor, parent)
    }
    const item = await exact(row)
    if (!item) return
    const title = row.title || row.item.project || row.name || "Saved conversation"
    if (checkOnly) return { title, lines: [], earlier: false }
    const key = JSON.stringify([id, this.#revision, context.revision, item.revision, item.through])
    const page = this.#pending.get(key) ?? readArchive(scope, item).finally(() => this.#pending.delete(key))
    this.#pending.set(key, page)
    const slice = await page
    if (!slice || !current()) return
    for (const [ancestor, parent] of parents) if (!isDeepStrictEqual(parent, await exact(ancestor))) return
    const lines = displayLines(slice)
    if (!current() || !lines.length) return
    return { title, lines, earlier: !!slice.earlier }
  }

  /**
   * A mention of another device's saved Session (found by its words, `#found`): the account's exact item and each of
   * its parents, as the mention named them, read without that device on. Nothing local stands for it.
   */
  async #elsewhere(context: ReaderContext, id: string, harness: string, checkOnly: boolean) {
    const { enrollment, reader, scope, valid, listed, archivePage, readArchive } = context
    const session = id.split(":")[1] ?? ""
    const chain = await this.#chain(context, session)
    const item = chain?.item
    if (!item || item.device === reader || item.harness !== harness || mentionId(enrollment, item) !== id) return
    const current = async () => {
      for (let entry: Selection | undefined = chain; entry; entry = entry.parent) {
        const page = await archivePage({ ...scope, session: entry.item.session })
        const live = listed().get(entry.item.session)
        if (!valid() || page?.partial || page?.rows.length !== 1 || !isDeepStrictEqual(page.rows[0], entry.item) ||
            (live && !matches(entry.item, live))) return false
      }
      return valid()
    }
    const title = item.project ?? "Saved conversation"
    if (checkOnly) return await current() ? { title, lines: [], earlier: false } : undefined
    const key = JSON.stringify([id, this.#revision, context.revision, item.revision, item.through])
    const page = this.#pending.get(key) ?? readArchive(scope, item).finally(() => this.#pending.delete(key))
    this.#pending.set(key, page)
    const slice = await page
    if (!slice || !await current()) return
    const lines = displayLines(slice)
    return lines.length ? { title, lines, earlier: !!slice.earlier } : undefined
  }

  /** A saved Session as the account holds it now, with its parents up to eight deep; undefined if any is missing. */
  async #chain({ scope, valid, archivePage }: ReaderContext, session: string): Promise<Selection | undefined> {
    const items: ArchiveItem[] = []
    for (let next: string | undefined = session; next; next = items.at(-1)?.parent?.session) {
      if (items.length === 8) return
      const page = await archivePage({ ...scope, session: next })
      const item = page?.rows[0]
      // A journal's backup is a record, never a Session to read, whichever device listed it.
      if (!valid() || !item || page.partial || page.rows.length !== 1 || item.session !== next || isJournalRecords(item.harness) ||
          (items.length && (item.thread !== items.at(-1)?.parent?.thread || item.device !== items[0]!.device))) return
      items.push(item)
    }
    let parent: Selection | undefined
    for (const item of items.reverse()) parent = { item, ...parent && { parent } }
    return parent
  }

  /**
   * Other devices' Threads the account's index finds by `term`, older than the window (the list shows the rest), each
   * resolved to its newest Session the account holds a copy of. This device's own are the local index's.
   */
  async #found(context: ReaderContext, result: Results, term: string, limit: number, project?: string) {
    const { cloud, reader, scope, listed } = context
    if (term.length < 2 || limit <= 0 || !cloud.threadIndexPage) return []
    const page = await cloud.threadIndexPage({ account: scope.account, text: term, limit: Math.min(50, limit * 2), ...project && { project } }).catch(() => undefined)
    if (!page || !result.current()) return []
    const cutoff = Date.now() - SYNC_WINDOW_MS
    const owners = new Map((await context.devices().catch(() => undefined))?.devices.map(device => [device.id, device.name]))
    const rows: HistoryRow[] = []
    for (const thread of page.rows) {
      if (rows.length === limit || !result.current()) break
      if (thread.device === reader || thread.activity >= cutoff || !owners.has(thread.device)) continue
      for (const { session } of thread.sessions.filter(each => !isJournalRecords(each.harness)).slice(0, FOUND_SESSIONS)) {
        const chain = await this.#chain(context, session)
        const item = chain?.item
        const live = item && listed().get(item.session)
        if (!item || item.device !== thread.device || item.thread !== thread.thread || (live && !matches(item, live))) continue
        const id = randomUUID()
        result.found.set(id, item)
        rows.push({ id, owner: owners.get(thread.device)!, session: item.session, activity: item.activity, harness: item.harness,
          ...thread.title && { title: thread.title }, ...item.project && { project: item.project },
          ...thread.snippet && { snippet: thread.snippet },
          ...item.parent && { parent: item.parent.session.slice(0, 8) } })
        break
      }
    }
    return rows
  }

  async request(request: CloudHistoryRequest): Promise<CloudHistoryAnswer> {
    const client = hostClient()
    if (client.startsWith(GATEWAY_CLIENT) || hostSocketCall()?.sessionProof) return unavailable
    if (request.kind === "close" || request.kind === "start" || request.kind === "pick") this.#views.delete(client)
    if (request.kind === "close") {
      const groups = this.#results.get(client)
      groups?.delete("history")
      groups?.delete("search")
      return changed
    }
    if (request.kind === "reference") {
      // A draft can predate retirement. Upgrade only a full identity which still resolves to the same local row.
      if (request.native) {
        const context = this.#reader()
        if (!context) return unavailable
        const { enrollment, valid } = context
        const saved = await this.#sources.index?.read(enrollment)
        const row = saved?.bySession.get(request.native.session)
        if (!row || row.item.thread !== request.native.thread || !valid()) return changed
        const exact = () => {
          const local = this.#sources.access?.()(row.item)
          return local?.kind === "native" && coldHistoryRow(local.ref) &&
            (local.ref.identity ?? local.ref.nativeId) === request.id && local.ref.harness === request.harness
        }
        if (!exact()) return changed
        const id = mentionId(enrollment, row.item)
        const found = await this.reference(id, request.harness, true)
        return found && valid() && exact() ? { kind: "reference", title: found.title, id } : changed
      }
      const found = await this.reference(request.id, request.harness, true)
      return found ? { kind: "reference", title: found.title } : changed
    }
    const context = this.#reader()
    if (!context) return unavailable
    const { enrollment, cloud, reader, scope, valid, listed, devices, readArchive, archivePage } = context
    const { index, access } = this.#sources
    const eligible = (item: ArchiveItem) => item.device !== reader || !access || !!access()(item)
    if (request.kind === "projects") {
      const state = cloud.sessionAccount?.().state
      if (!index || !access || state?.status !== "signed-in") return unavailable
      const shown = new Set<string>()
      for (const folder of request.folders.slice(0, RAIL_FOLDERS)) {
        shown.add(`folder:${historyKey(folder)}`)
        const project = await this.#sources.project(folder)
        if (project) shown.add(`project:${project}`)
      }
      const saved = await index.read(enrollment)
      if (!valid()) return changed
      const recent = listed()
      const visible = access()
      const cutoff = Date.now() - SYNC_WINDOW_MS
      const found = new Map<string, CloudProject>()
      for (const record of saved?.rows ?? []) {
        const { item } = record
        const id = cloudProjectId(record)
        if (!id || item.parent || item.activity >= cutoff || shown.has(id) || (record.folder && shown.has(`folder:${record.folder}`))) continue
        const live = recent.get(item.session)
        if ((live && !matches({ ...item, device: reader }, live)) || !visible(item)) continue
        const held = found.get(id)
        if (held) held.activity = Math.max(held.activity, item.activity)
        else found.set(id, { id, name: (item.project && projectIdentityName(item.project)) || record.name || "Saved project", ...item.project && { project: item.project }, activity: item.activity })
      }
      return { kind: "projects", projects: [...found.values()].sort((a, b) => b.activity - a.activity) }
    }
    if (request.kind === "find") {
      const { folder, cloud: cloudProject, surface, after } = request
      const term = request.term.trim().toLowerCase()
      const state = cloud.sessionAccount?.().state
      if (!index || !access || state?.status !== "signed-in" || (surface === "rail" && !folder && !cloudProject)) return unavailable
      const groups = this.#results.get(client) ?? new Map<Find["surface"], Results>()
      this.#results.set(client, groups)
      const result: Results = {
        current: () => valid() && this.#results.get(client) === groups && groups.get(surface) === result &&
          (folder === undefined || (!!folder && folder === this.#sources.folder(client))),
        entries: new Map(), found: new Map(), folder,
      }
      groups.set(surface, result)
      const project = folder ? await this.#sources.project(folder) : undefined
      const saved = await index.read(enrollment)
      if (!result.current()) return changed
      const rows: HistoryRow[] = []
      const owner = state.device.name
      const key = folder ? historyKey(folder) : undefined
      const recent = listed()
      const visible = access()
      const limit = surface === "history" ? 20 : 5
      const cutoff = Date.now() - SYNC_WINDOW_MS
      let skip = !!after
      for (const record of saved?.rows ?? []) {
        const { item, title } = record
        if (skip) {
          skip = item.session !== after
          continue
        }
        if (!saved || item.activity >= cutoff || (surface === "rail" && item.parent) || isJournalRecords(item.harness)) continue
        if (term && ![title, record.name, item.project, owner, item.harness, item.session, new Date(item.activity).toISOString().slice(0, 10)]
          .some(value => value?.toLowerCase().includes(term))) continue
        const chain = historyChain(saved, record)
        if (!chain || !asked(chain, key, project, cloudProject)) continue
        if (!chain.every(({ item }) => {
          const live = recent.get(item.session)
          return (!live || matches({ ...item, device: reader }, live)) && visible(item)
        })) continue
        if (rows.length === limit) return { kind: "list", rows, partial: false, next: rows.at(-1)?.session }
        const id = randomUUID()
        result.entries.set(id, chain)
        rows.push({ id, owner, title, session: item.session, project: item.project ?? record.name, harness: item.harness, activity: item.activity,
          ...surface === "mention" && { mention: mentionId(enrollment, item) },
          parent: chain[1]?.title ?? item.parent?.session.slice(0, 8) })
      }
      // Then other devices' Threads, by their words, when there's room on the page.
      if (surface !== "rail" && term.length >= 2 && rows.length < limit) {
        const project = folder ? await this.#sources.project(folder) : undefined
        if (folder && !project) return { kind: "list", rows, partial: false }
        for (const row of await this.#found(context, result, term, limit - rows.length, project)) {
          const item = result.found.get(row.id)
          rows.push(surface === "mention" && item ? { ...row, mention: mentionId(enrollment, item) } : row)
        }
        if (!result.current()) return changed
      }
      return { kind: "list", rows, partial: false }
    }
    if (request.kind === "start" || request.kind === "pick") {
      const group = request.kind === "pick" ? [...this.#results.get(client)?.values() ?? []].find(group => group.entries.has(request.id) || group.found.has(request.id)) : undefined
      const folder = request.kind === "start" ? request.folder : group?.folder
      if (request.kind === "pick" && !group?.current()) return changed
      const search: Search = {
        current: () => this.#views.get(client) === search && valid() &&
          (folder === undefined || folder === this.#sources.folder(client)),
        items: new Map(), sessions: new Map(), opened: new Set(), cursors: new Map(), owners: new Map(),
      }
      this.#views.set(client, search)
      const found = request.kind === "pick" ? group?.found.get(request.id) : undefined
      if (found) {
        // Another device's Session found by its words: opened as the account holds it now, with its parents.
        if (request.kind !== "pick") return changed
        const chain = await this.#chain(context, found.session)
        if (!chain || !isDeepStrictEqual(chain.item, found) || !search.current() || !group?.current()) return changed
        for (let entry: Selection | undefined = chain; entry; entry = entry.parent) search.sessions.set(entry.item.session, request.id)
        search.items.set(request.id, chain)
        return this.request({ kind: "open", id: request.id })
      }
      if (request.kind === "pick") {
        const chain = group?.entries.get(request.id)
        const saved = await index?.read(enrollment)
        if (!chain || !access || !index || !saved || !group?.current() || !search.current()) return changed
        let parent: Selection | undefined
        for (const record of chain.slice().reverse()) {
          const { item } = record
          if (saved.bySession.get(item.session) !== record || !access()(item)) return changed
          const page = await archivePage({ ...scope, session: item.session })
          const exact = page?.rows[0]
          const live = listed().get(item.session)
          if (!search.current() || !group.current() || !index.current(enrollment, chain) || !exact || page?.partial || page?.rows.length !== 1 || exact.device !== reader ||
              !sameCoordinates(exact, item) || (live && !matches(exact, live)) || !eligible(exact)) return changed
          parent = { item: exact, parent }
          search.sessions.set(item.session, request.id)
        }
        if (!parent) return changed
        const current = search.current
        search.current = () => current() && index.current(enrollment, chain)
        search.items.set(request.id, parent)
        return this.request({ kind: "open", id: request.id })
      }
      if (folder !== undefined) {
        if (!folder || !search.current()) return changed
        search.project = await this.#sources.project(folder)
        if (!search.project) return { kind: "unknown-project" }
      }
      if (!search.current()) return changed
      const inventory = await devices()
      if (!search.current() || inventory.current !== reader) return changed
      for (const owner of inventory.devices) search.owners.set(owner.id, owner.name)
    }
    const view = this.#views.get(client)
    if (!view?.current()) return changed
    const permitted = async (selection?: Selection) => {
      for (let entry = selection; entry; entry = entry.parent) {
        const { item } = entry
        const answer = await archivePage({ ...scope, session: item.session })
        if (!view.current() || answer?.partial || answer?.rows.length !== 1 || !isDeepStrictEqual(answer.rows[0], item)) return false
      }
      const rows = listed()
      for (let entry = selection; entry; entry = entry.parent) {
        const recent = rows.get(entry.item.session)
        if (!eligible(entry.item) || (recent && !matches(entry.item, recent))) return false
      }
      return true
    }
    if (request.kind === "local") {
      const entry = view.items.get(request.id)
      if (!entry?.page || entry.item.device !== reader || !await permitted(entry)) return changed
      const target = access?.()(entry.item)
      return target ? { kind: "local", target } : changed
    }
    if (request.kind === "open" || request.kind === "earlier") {
      const entry = view.items.get(request.id)
      if (!entry) return changed
      const prior = entry.page
      // A scan retains chunk boundaries and a possible line suffix. Keep only as many as the window caches.
      view.opened.delete(entry)
      view.opened.add(entry)
      if (view.opened.size > 6) {
        const oldest = view.opened.values().next().value
        if (oldest) {
          view.opened.delete(oldest)
          delete oldest.page
        }
      }
      if (request.kind === "open" && prior && request.cached === prior.version) {
        return await permitted(entry) && prior === entry.page ? { kind: "current" } : changed
      }
      if (request.kind === "earlier" && (!prior?.earlier || prior.version !== request.cursor)) return changed
      if (entry.parent && !await permitted(entry.parent)) return changed
      const recent = listed().get(entry.item.session)
      if (!eligible(entry.item) || (recent && !matches(entry.item, recent))) return changed
      // readArchive and its continuation recheck this exact item on both sides of the record read.
      const page = request.kind === "open" ? await readArchive(scope, entry.item) : await prior?.earlier?.()
      if (!page || !view.current() || (entry.parent && !await permitted(entry.parent)) ||
          !view.opened.has(entry) || prior !== entry.page) return changed
      const live = listed().get(entry.item.session)
      if (!eligible(entry.item) || (live && !matches(entry.item, live))) return changed
      const lines = displayLines(page)
      const version = randomUUID()
      entry.page = { version, earlier: page.earlier }
      return { kind: "page", lines, version, earlier: !!page.earlier, ...entry.item.device === reader && access && { local: true } }
    }
    const cursor = request.kind === "more" ? view.cursors.get(request.cursor) : undefined
    const parent = request.kind === "fins" ? view.items.get(request.id) : cursor?.parent
    if ((request.kind === "more" && !cursor) || (request.kind === "fins" && !parent)) return changed
    if (parent && !await permitted(parent)) return changed
    const link = parent && { thread: parent.item.thread, session: parent.item.session }
    const saved = await index?.read(enrollment)
    if (!view.current()) return changed
    let before = cursor?.before
    let partial = false
    const term = request.kind === "more" && request.term?.trim().toLowerCase()
    const rows: HistoryRow[] = []
    // Suppression can empty a whole page. Bound each click even for sparse project searches.
    for (let i = 0; i < 8; i++) {
      const page = await archivePage({ ...scope, ...before && { before }, ...link && { parent: link } })
      if (!view.current()) return changed
      if (!page) return unavailable
      if (page.next && isDeepStrictEqual(before, page.next)) return changed
      partial ||= page.partial
      const recent = listed()
      for (const item of page.rows) {
        const owner = view.owners.get(item.device)
        const live = recent.get(item.session)
        // Fins can have no project field. Only an exact, rechecked parent in this search can place one.
        const project = item.project ?? (parent && view.project)
        if (!owner || !eligible(item) || !isDeepStrictEqual(item.parent, link) || (parent && parent.item.device !== item.device) ||
            (view.project && project !== view.project) || (live && !matches(item, live))) continue
        // A cancelled Fin search can finish after Back. A new look can reuse its handle,
        // but must never attach a newer record to an old selection.
        const id = view.sessions.get(item.session) ?? randomUUID()
        const held = view.items.get(id)
        if (held && !isDeepStrictEqual(held.item, item)) return changed
        if (!held) {
          view.sessions.set(item.session, id)
          view.items.set(id, { item, parent })
        }
        const known = item.device === reader && access && saved?.bySession.get(item.session)
        const title = known && sameCoordinates(known.item, item) ? known.title : undefined
        rows.push({ id, owner, session: item.session, project: item.project, title: live?.threadTitle || title || live?.title,
          activity: item.activity, harness: item.harness })
      }
      before = page.next
      // Keep intermediate labels so clearing the filter never skips a page. The query stays on this device.
      if (before && i < 7 && (!rows.length || (term && !rows.some(row => historyMatch(row, term))))) continue
      if (parent && !await permitted(parent)) return changed
      if (request.kind === "more") view.cursors.delete(request.cursor)
      const next = before && randomUUID()
      if (before && next) view.cursors.set(next, { before, parent })
      return { kind: "list", rows, partial, next }
    }
    return changed
  }
}
