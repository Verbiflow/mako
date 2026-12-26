import type { HistoryRow } from "@mako/host/contracts/cloud-history"
import { historyBrowser } from "@/state/cloud-history"
import { createHook, createStore } from "@/state/store"
import { getMako, hasBridge } from "@/lib/bridge"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import type { SearchOptions, SearchResults } from "@/lib/types"
import { causeText } from "@/lib/mend"
import { indexedThreadMatches, searchThreadIndex } from "@/state/thread-index"

/**
 * Global search.
 *
 * Runs against the host rather than in here: `git grep` over a checkout beats
 * anything a renderer can do to the same corpus, and reading a few hundred
 * session files has no business happening on the thread that draws the window.
 *
 * Not debounced by a timer but by a generation counter — a query that returns
 * after you have typed further is discarded rather than flashing stale results
 * on screen, which is the failure people actually notice.
 */

interface SearchState {
  open: boolean
  history?: boolean
  query: string
  options: SearchOptions
  results?: SearchResults
  running: boolean
  /** The last search didn't come back; its cause is in the log and Search again is the fix. */
  failed: boolean
  /** Counts every ask to open it, so asking again while it's open puts the caret back in its field. */
  asked: number
}

const defaults: SearchOptions = { regex: false, caseSensitive: false, wholeWord: false, threads: true }

export const searchStore = createStore<SearchState>({
  open: false,
  query: "",
  options: defaults,
  running: false,
  failed: false,
  asked: 0,
})

export const useSearch = createHook(searchStore)

let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * A pause before the sweep.
 *
 * Long enough that typing a word does not start six searches, short enough to
 * feel like it is keeping up. Every keystroke restarts it; the counter, not the
 * timer, is what guarantees the answer on screen matches the box.
 */
const DEBOUNCE_MS = 180
/** Conversations a search lists at most, best first. */
const CONVERSATIONS = 50

function run(query: string, options: SearchOptions) {
  const mine = ++generation
  const term = query.trim()
  if (term.length < 2) {
    searchStore.set({ results: undefined, running: false, failed: false })
    return
  }
  searchStore.set({ running: true, failed: false })
  // Conversations come from the Thread index, every one at any age, by their words; files from the checkout.
  const conversations = options.threads !== false && !options.regex
    ? searchThreadIndex({ query: term, limit: CONVERSATIONS, archived: "include" }) : undefined
  // The index answers on its own: a checkout that can't be searched still shows the conversations that match.
  void Promise.all([getMako().search(term, options).catch((cause: Error) => cause), conversations])
    .then(([results, found]) => {
      if (mine !== generation) return
      if (results instanceof Error && !found?.hits.length) {
        console.warn(`Search didn't finish ${JSON.stringify({ error: causeText(results) })}`)
        searchStore.set({ running: false, results: undefined, failed: true })
        return
      }
      const files = results instanceof Error
        ? { query: term, files: [], threads: [], total: 0, truncated: false, elapsed: Math.round(found?.ms ?? 0) }
        : results
      const threads = found ? indexedThreadMatches(found.hits) : files.threads
      searchStore.set({ results: { ...files, threads, total: files.total + (found?.total ?? 0) - files.threads.length }, running: false })
    })
}

function schedule() {
  clearTimeout(timer)
  const { query, options } = searchStore.get()
  timer = setTimeout(() => run(query, options), DEBOUNCE_MS)
}

export const search = {
  open(seed?: string) {
    if (!hasBridge()) return
    // Search stands over the agent's tab: a file tab in front of it would hide it, and its keys with it.
    if (searchStore.get().history) search.close()
    viewer.showAgent(personNow())
    searchStore.set({ open: true, asked: searchStore.get().asked + 1 })
    if (seed !== undefined) search.setQuery(seed)
  },

  history(folder?: string) {
    if (!hasBridge()) return
    clearTimeout(timer)
    generation++
    viewer.showAgent(personNow())
    searchStore.set({ open: true, history: true, running: false })
    void historyBrowser.start(folder)
  },

  saved(row: HistoryRow, origin: "rail" | "search" | "history", folder?: string) {
    clearTimeout(timer)
    generation++
    viewer.showAgent(personNow())
    searchStore.set({ open: true, history: true, running: false })
    void historyBrowser.pick(row, origin, folder)
  },

  closeHistory() {
    historyBrowser.invalidate()
    if (searchStore.get().history) search.close()
  },

  close() {
    if (searchStore.get().history) historyBrowser.close()
    clearTimeout(timer)
    generation += 1
    searchStore.set({ open: false, history: false, running: false })
  },

  setQuery(query: string) {
    searchStore.set({ query })
    schedule()
  },

  /** The same search once more, after one that didn't come back. */
  again() {
    clearTimeout(timer)
    const { query, options } = searchStore.get()
    run(query, options)
  },

  toggle(key: keyof SearchOptions) {
    const options = searchStore.get().options
    searchStore.set({ options: { ...options, [key]: !options[key] } })
    // A changed switch re-runs immediately: you flipped it to see the effect.
    clearTimeout(timer)
    const { query } = searchStore.get()
    run(query, searchStore.get().options)
  },
}
