import type { CloudHistoryAnswer, CloudHistoryRequest, HistoryRow } from "@mako/host/contracts/cloud-history"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

type List = Extract<CloudHistoryAnswer, { kind: "list" }>
type Page = Extract<CloudHistoryAnswer, { kind: "page" }>
interface Browsing {
  folder?: string
  parents: HistoryRow[]
  list?: List
  selected?: HistoryRow
  page?: Page
  busy: boolean
  error?: string
}

const empty: Browsing = { parents: [], busy: false, folder: undefined, list: undefined, selected: undefined, page: undefined, error: undefined }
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

async function ask(request: CloudHistoryRequest) {
  const mine = ++generation
  state.set({ busy: true, error: undefined })
  try {
    const answer = await getMako().cloudHistory(request)
    if (mine !== generation) return
    if (answer?.kind === "list" || answer?.kind === "page" || answer?.kind === "current") return answer
    if (answer?.kind === "unknown-project") fail("This folder has no shared repository key. Browse all Cloud history instead.")
    else if (answer?.kind === "changed") fail("Access or history changed. Refresh to see which copies are available.")
    else fail("Cloud history is unavailable. Check the account connection and update Mako, then refresh.")
  } catch {
    if (mine === generation) fail("Couldn’t load saved history. Check your connection and Mako version, then refresh.")
  }
}

async function browse(parents: HistoryRow[], cursor?: string) {
  const parent = parents.at(-1)
  const key = parent?.id ?? ""
  const previous = lists.get(key)
  state.set({ parents, list: previous, selected: undefined, page: undefined })
  if (previous && !cursor) {
    generation++
    state.set({ busy: false })
    return
  }
  const answer = await ask(cursor ? { kind: "more", cursor } :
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
  start(folder?: string) {
    reset()
    state.set({ folder })
    return browse([])
  },
  more() {
    const { list, parents } = state.get()
    if (list?.next) return browse(parents, list.next)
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
