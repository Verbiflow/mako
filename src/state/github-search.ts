import { hasBridge } from "@/lib/bridge"
import { github, githubStore } from "@/state/github"
import { pullMentionReason } from "@/lib/pull-request-mentions"
import { pullQueryNumber } from "@mako/host/contracts/pull-request-search"

/**
 * Finding numbered things of the workspace's GitHub repository for a `#` mention: its pull requests
 * (`pull-request-search.ts`) and its issues (`issue-search.ts`), each by the rules here.
 *
 * GitHub is asked only once the person pauses: words wait 150 ms, and a number or an empty query (the menu just
 * opened) goes at once. While the next answer is on its way the rows already held are narrowed to the new query, so
 * typing never empties the menu. The host keeps each answer for 30 seconds and shares one already in flight, so this
 * keeps none of its own beyond the last rows.
 */

export type GitHubSearchStatus = "idle" | "loading" | "ready" | "unavailable"

export interface GitHubSearchView<Row> {
  status: GitHubSearchStatus
  /** Ranked for the query; while loading, the rows held before narrowed to it. */
  rows: Row[]
  /** `owner/name` the rows belong to. */
  repository?: string
  /** Why there are no rows, in a sentence, when `unavailable`. */
  reason?: string
}

export const GITHUB_SEARCH_DEBOUNCE_MS = 150

/** A folder outside Git has no GitHub remote either, and is fixed the same way. */
export const NO_REMOTE = "Add a GitHub remote to mention pull requests"

/** The host's answer: the rows and their repository, or why there are none in a sentence. */
export type GitHubSearchAnswer<Row> = { rows: Row[]; repository: string } | { reason: string }

export interface GitHubSearchWatch<Row> {
  /** The workspace's Git root; none means there is no repository to ask about. */
  root: string | undefined
  /** What follows `#`; null when no menu is asking. */
  query: string | null
  /** The last view, whose rows stand in, narrowed, while this one loads. */
  previous?: GitHubSearchView<Row>
  /** The rows held that match the query, ranked. */
  narrow(rows: readonly Row[], query: string): Row[]
  ask(query: string): Promise<GitHubSearchAnswer<Row>>
}

/**
 * Search once for `query` and report each view to `listener`: loading, then ready or unavailable. Returns a stop that
 * drops anything that arrives after it. React-free; each kind's hook wraps it.
 */
export function watchGitHubSearch<Row>({ root, query, previous, narrow, ask }: GitHubSearchWatch<Row>, listener: (view: GitHubSearchView<Row>) => void): () => void {
  if (query === null) {
    listener({ status: "idle", rows: [] })
    return () => {}
  }
  let stopped = false
  const report = (view: GitHubSearchView<Row>) => {
    if (!stopped) listener(view)
  }
  report(previous?.repository ? { status: "loading", rows: narrow(previous.rows, query), repository: previous.repository } : { status: "loading", rows: [] })

  const run = async () => {
    if (!root || !hasBridge()) {
      report({ status: "unavailable", rows: [], reason: NO_REMOTE })
      return
    }
    await github.ensureStatus(root)
    if (stopped) return
    const { status, statusRoot } = githubStore.get()
    if (!status || statusRoot !== root) {
      report({ status: "unavailable", rows: [], reason: "GitHub didn't answer" })
      return
    }
    const setup = pullMentionReason(status)
    if (setup) {
      report({ status: "unavailable", rows: [], reason: setup })
      return
    }
    const answer = await ask(query)
    report("reason" in answer ? { status: "unavailable", rows: [], reason: answer.reason } : { status: "ready", rows: answer.rows, repository: answer.repository })
  }

  const immediate = !query.trim() || pullQueryNumber(query) !== null
  if (immediate) {
    void run()
    return () => {
      stopped = true
    }
  }
  const timer = setTimeout(() => void run(), GITHUB_SEARCH_DEBOUNCE_MS)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
