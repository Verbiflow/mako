import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { ArchiveItem, HistoryPosition } from "@mako/protocol/session-history"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import { maskWritten } from "../base/written-mask.js"
import type { CloudHistoryAnswer, CloudHistoryRequest, HistoryLine, HistoryRow } from "../contracts/cloud-history.js"
import type { ArchiveSlice } from "./archive-reader.js"
import type { AccountListNotice, CloudAccount } from "./cloud-account-methods.js"

type Reader = Pick<CloudAccount, "currentDevice" | "sessionAccount" | "sessionEnrollment" | "devices" | "archivePage" | "readArchive">
interface Sources {
  cloud(): Reader | undefined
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

function matches(item: ArchiveItem, row: ListedSession) {
  return !row.move && !row.continued && row.state !== "moving" && row.thread === item.thread && row.generation === item.generation &&
    row.runsOn.kind === "device" && row.runsOn.deviceId === item.device &&
    row.harness === item.harness && row.conversation === item.conversation &&
    (!row.nativeId || row.nativeId === item.nativeId)
}

const changed = { kind: "changed" } as const
const unavailable = { kind: "unavailable" } as const

/** Search results belong to one desktop window. They never enter the conversation router. */
export class DesktopHistory {
  readonly #views = new Map<string, Search>()
  readonly #sources: Sources
  constructor(sources: Sources) { this.#sources = sources }

  /** A gap or replacement invalidates pending replies too. Unlisting alone can also mean natural ageing.
   * A fresh search can still find a saved Session after it ages out of the short list. */
  invalidate(notice: AccountListNotice) {
    if (!this.#views.size) return false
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
      if (![...this.#views.values()].some(affected)) return false
    } else if (notice === "account-changed" && [...this.#views.values()].every(view => view.current())) return false
    this.#views.clear()
    return true
  }

  declare(methods: MethodTable) {
    methods.handle("mako:cloud-history", (request: CloudHistoryRequest) => this.request(request))
  }

  disconnect(client: string) {
    this.#views.delete(client)
  }

  async request(request: CloudHistoryRequest): Promise<CloudHistoryAnswer> {
    const client = hostClient()
    if (client.startsWith(GATEWAY_CLIENT) || hostSocketCall()?.sessionProof) return unavailable
    if (request.kind === "close" || request.kind === "start") this.disconnect(client)
    if (request.kind === "close") return changed
    const cloud = this.#sources.cloud()
    const device = cloud?.currentDevice?.()
    const enrollment = cloud?.sessionEnrollment?.()
    if (!cloud?.archivePage || !cloud.readArchive || !cloud.devices || !device || !enrollment) return unavailable
    const { account, device: reader } = device
    const scope = { account, device: reader }
    const valid = () => {
      const state = cloud.sessionAccount?.().state
      return this.#sources.cloud() === cloud && cloud.sessionEnrollment?.() === enrollment &&
        isDeepStrictEqual(device, cloud.currentDevice?.()) && state?.status === "signed-in" &&
        state.kept !== "fixture" && state.connection === "connected" && state.device.kind === "desktop" &&
        state.device.id === reader && state.account.id === account && state.account.entitlements.includes("cloud")
    }
    if (!valid()) return unavailable
    if (request.kind === "start") {
      const folder = request.folder
      const search: Search = {
        current: () => this.#views.get(client) === search && valid() &&
          (folder === undefined || folder === this.#sources.folder(client)),
        items: new Map(), sessions: new Map(), opened: new Set(), cursors: new Map(), owners: new Map(),
      }
      this.#views.set(client, search)
      if (folder !== undefined) {
        if (!folder || !search.current()) return changed
        search.project = await this.#sources.project(folder)
        if (!search.project) return { kind: "unknown-project" }
      }
      if (!search.current()) return changed
      const inventory = await cloud.devices()
      if (!search.current() || inventory.current !== reader) return changed
      for (const owner of inventory.devices) search.owners.set(owner.id, owner.name)
    }
    const view = this.#views.get(client)
    if (!view?.current()) return changed
    const listed = () => new Map(Array.from(this.#sources.listed(), row => [row.session, row]))
    const permitted = async (selection?: Selection) => {
      for (let entry = selection; entry; entry = entry.parent) {
        const { item } = entry
        const answer = await cloud.archivePage?.({ ...scope, session: item.session })
        if (!view.current() || answer?.rows.length !== 1 || !isDeepStrictEqual(answer.rows[0], item)) return false
      }
      const rows = listed()
      for (let entry = selection; entry; entry = entry.parent) {
        const recent = rows.get(entry.item.session)
        if (recent && !matches(entry.item, recent)) return false
      }
      return true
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
      if (recent && !matches(entry.item, recent)) return changed
      // readArchive and its continuation recheck this exact item on both sides of the record read.
      const page = request.kind === "open" ? await cloud.readArchive(scope, entry.item) : await prior?.earlier?.()
      if (!page || !view.current() || (entry.parent && !await permitted(entry.parent)) ||
          !view.opened.has(entry) || prior !== entry.page) return changed
      const live = listed().get(entry.item.session)
      if (live && !matches(entry.item, live)) return changed
      const lines: HistoryLine[] = []
      for (const line of page.entries) {
        if (line.type === "text" || line.type === "user") lines.push({ type: line.type, text: maskWritten(line.text) })
      }
      const version = randomUUID()
      entry.page = { version, earlier: page.earlier }
      return { kind: "page", lines, version, earlier: !!page.earlier }
    }
    const cursor = request.kind === "more" ? view.cursors.get(request.cursor) : undefined
    const parent = request.kind === "fins" ? view.items.get(request.id) : cursor?.parent
    if ((request.kind === "more" && !cursor) || (request.kind === "fins" && !parent)) return changed
    if (parent && !await permitted(parent)) return changed
    const link = parent && { thread: parent.item.thread, session: parent.item.session }
    let before = cursor?.before
    let partial = false
    // Suppression can empty a whole page. Bound each click even for sparse project searches.
    for (let i = 0; i < 8; i++) {
      const page = await cloud.archivePage({ ...scope, ...before && { before }, ...link && { parent: link } })
      if (!view.current()) return changed
      if (!page) return unavailable
      if (page.next && isDeepStrictEqual(before, page.next)) return changed
      partial ||= page.partial
      const rows: HistoryRow[] = []
      const recent = listed()
      for (const item of page.rows) {
        const owner = view.owners.get(item.device)
        const live = recent.get(item.session)
        // Fins can have no project field. Only an exact, rechecked parent in this search can place one.
        const project = item.project ?? (parent && view.project)
        if (!owner || !isDeepStrictEqual(item.parent, link) || (parent && parent.item.device !== item.device) ||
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
        rows.push({ id, owner, session: item.session, project: item.project, title: live?.threadTitle || live?.title,
          activity: item.activity, harness: item.harness })
      }
      before = page.next
      if (!rows.length && before && i < 7) continue
      if (parent && !await permitted(parent)) return changed
      if (request.kind === "more") view.cursors.delete(request.cursor)
      const next = before && randomUUID()
      if (before && next) view.cursors.set(next, { before, parent })
      return { kind: "list", rows, partial, next }
    }
    return changed
  }
}
