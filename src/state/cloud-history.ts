import type { CloudHistoryAnswer, CloudHistoryRequest, CloudProject, HistoryRow } from "@mako/host/contracts/cloud-history"
import { useEffect, useState } from "react"
import type { ThreadFolder } from "@/lib/thread-folders"
import { useCloudHistory } from "@/state/cloud-account"
import { useWindowRoutes } from "@/state/window-routes"
import { getMako } from "@/lib/bridge"
import { inboxView } from "@/state/inbox-view"
import { createHook, createStore } from "@/state/store"

type Find = Extract<CloudHistoryRequest, { kind: "find" }>
const discovery = createStore({ revision: 0 })
export const useDiscovery = createHook(discovery)

export async function findHistory(request: Find) {
  const answer = await getMako().cloudHistory?.(request).catch(() => undefined)
  return answer?.kind === "list" ? answer : undefined
}

/** The projects with Cloud copies and no folder among the rail's `folders` (`CloudProject`). */
export async function cloudProjects(folders: string[]) {
  const answer = await getMako().cloudHistory?.({ kind: "projects", folders }).catch(() => undefined)
  return answer?.kind === "projects" ? answer.projects : undefined
}

const NO_PROJECTS: readonly CloudProject[] = []

/**
 * The projects with Cloud copies of this device's older Threads and no folder among the rail's `folders` here, each for a
 * heading of its own (`withCloudProjects`), read again as Cloud history changes. The last answer stays while the next
 * is read, so a heading doesn't blink as the rail changes.
 */
export function useCloudProjects(folders: readonly ThreadFolder[], on: boolean): readonly CloudProject[] {
  const cloud = useCloudHistory()
  const routed = useWindowRoutes(state => state.routes !== null)
  const revision = useDiscovery(s => s.revision)
  const asked = on && cloud && !routed ? folders.flatMap(folder => folder.cwd && !folder.remote ? [folder.cwd] : []).join("\n") : undefined
  const [found, setFound] = useState<readonly CloudProject[]>(NO_PROJECTS)
  useEffect(() => {
    if (asked === undefined) return
    let current = true
    void cloudProjects(asked ? asked.split("\n") : []).then(projects => { if (current && projects) setFound(projects) })
    return () => { current = false }
  }, [asked, revision])
  return asked === undefined ? NO_PROJECTS : found
}

type List = Extract<CloudHistoryAnswer, { kind: "list" }>
type Page = Extract<CloudHistoryAnswer, { kind: "page" }>
interface Browsing {
  folder?: string
  parents: HistoryRow[]
  list?: List
  selected?: HistoryRow
  page?: Page
  origin?: Find["surface"]
  busy: boolean
  error?: string
}

const empty: Browsing = { parents: [], origin: undefined, busy: false, folder: undefined, list: undefined, selected: undefined, page: undefined, error: undefined }
const state = createStore<Browsing>(empty)
export const useHistoryBrowser = createHook(state)
const pages = new Map<string, Page>()
const lists = new Map<string, List>()
let generation = 0

function reset() {
  generation++
  lists.clear()
  pages.clear()
  state.set(empty)
}

function fail(message: string) {
  const { folder } = state.get()
  reset()
  state.set({ folder, error: message })
}

/** Refreshing can't fix this one. All projects can. */
export const UNKNOWN_PROJECT = "This folder has no shared repository key. Browse all Cloud history instead."
const RETRY_HISTORY = "Couldn’t load saved history. Refresh to try again."

async function ask(request: CloudHistoryRequest) {
  const mine = ++generation
  state.set({ busy: true, error: undefined })
  // An older desk has no reader at all. Saying so beats blaming the connection.
  if (!getMako().cloudHistory) return fail("This version of Mako can’t read Cloud history. Update Mako, then refresh.")
  try {
    const answer = await getMako().cloudHistory(request)
    if (mine !== generation) return
    if (answer?.kind === "list" || answer?.kind === "page" || answer?.kind === "current" || answer?.kind === "local") return answer
    if (answer?.kind === "unknown-project") fail(UNKNOWN_PROJECT)
    else if (answer?.kind === "changed") fail("Access or history changed. Refresh to see which copies are available.")
    else fail(RETRY_HISTORY)
  } catch {
    if (mine === generation) fail(RETRY_HISTORY)
  }
}

async function browse(parents: HistoryRow[], cursor?: string, term?: string) {
  const parent = parents.at(-1)
  const key = parent?.id ?? ""
  const previous = lists.get(key)
  state.set({ parents, list: previous, selected: undefined, page: undefined })
  if (previous && !cursor) {
    generation++
    state.set({ busy: false })
    return
  }
  const answer = await ask(cursor ? { kind: "more", cursor, term } :
    parent ? { kind: "fins", id: parent.id } : { kind: "start", folder: state.get().folder })
  if (answer?.kind !== "list") return
  const bySession = new Map((previous?.rows ?? []).map(row => [row.session, row]))
  for (const row of answer.rows) if (!bySession.has(row.session)) bySession.set(row.session, row)
  const list = { ...answer, rows: [...bySession.values()], partial: answer.partial || !!previous?.partial }
  lists.set(key, list)
  state.set({ list, busy: false })
}

async function read(row: HistoryRow, earlier = false) {
  const prior = pages.get(row.id)
  state.set({ selected: row, page: earlier ? prior : undefined })
  const answer = await ask(earlier && prior ? { kind: "earlier", id: row.id, cursor: prior.version } :
    { kind: "open", id: row.id, cached: prior?.version })
  if (!answer || (answer.kind !== "current" && answer.kind !== "page")) return
  const page = answer.kind === "current" ? prior : earlier && prior
    ? { ...answer, lines: [...answer.lines, ...prior.lines] } : answer
  if (!page) return
  pages.delete(row.id)
  pages.set(row.id, page)
  if (pages.size > 6) pages.delete(pages.keys().next().value ?? "")
  state.set({ page, busy: false })
}

export const historyBrowser = {
  invalidate() {
    discovery.set(s => ({ revision: s.revision + 1 }))
  },
  async pick(row: HistoryRow, origin: Find["surface"], folder?: string) {
    reset()
    state.set({ selected: row, folder, origin })
    const answer = await ask({ kind: "pick", id: row.id })
    if (answer?.kind !== "page") return
    pages.set(row.id, answer)
    state.set({ page: answer, busy: false })
  },
  async openLocal(row: HistoryRow) {
    // The person's open: the host's answer opens it only if they opened nothing else while it was asked.
    const by = inboxView.pendingOpen()
    const answer = await ask({ kind: "local", id: row.id })
    if (answer?.kind !== "local") return false
    const { target } = answer
    const mine = generation
    if (target.kind === "native") {
      const { threads } = await import("./threads")
      if (generation !== mine || !by.mine()) return false
      if (target.ref.sessionId === row.session && target.ref.harness === row.harness) {
        void threads.view(by, target.ref, "native")
        return true
      }
    } else {
      const { acp, acpStore } = await import("./acp")
      if (generation !== mine || !by.mine()) return false
      const live = acpStore.get().conversations[target.conversation]
      if (live?.kind === "live" && !live.elsewhere && live.sessionId === row.session &&
          live.session.nativeId === target.nativeId && live.harness === row.harness && acp.open(by, live.key)) return true
    }
    fail("This Thread is no longer available here. Refresh to check the saved copy.")
    return false
  },
  start(folder?: string) {
    reset()
    state.set({ folder })
    return browse([])
  },
  more(term?: string) {
    const { list, parents } = state.get()
    if (list?.next) return browse(parents, list.next, term)
  },
  fins(row: HistoryRow) { return browse([...state.get().parents, row]) },
  back() {
    const { selected, parents } = state.get()
    return browse(selected ? parents : parents.slice(0, -1))
  },
  read,
  close() {
    reset()
    void getMako().cloudHistory?.({ kind: "close" }).catch(() => undefined)
  },
}
