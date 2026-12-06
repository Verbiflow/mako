import { useEffect, useRef, useState } from "react"
import { getMako } from "@/lib/bridge"
import { useGitHub } from "@/state/github"
import { useSession } from "@/state/session"
import { GITHUB_SEARCH_DEBOUNCE_MS, watchGitHubSearch, type GitHubSearchStatus, type GitHubSearchView } from "@/state/github-search"
import { matchPullRequests, pullSearchFailure, type PullRequestListing } from "@/lib/pull-request-mentions"
import type { PullRequestSearchRequest } from "@mako/host/contracts/pull-request-search"

/**
 * Finding any pull request of the workspace's GitHub repository for a `#` mention, by the rules every `#` search
 * keeps (`github-search.ts`): words wait for a pause, a number or an empty query goes at once, and the rows held stand
 * in, narrowed, while the next answer comes.
 */

export type PullRequestSearchStatus = GitHubSearchStatus

export interface PullRequestSearchView {
  status: PullRequestSearchStatus
  /** Ranked for the query; while loading, the rows held before narrowed to it. */
  pulls: PullRequestListing[]
  /** `owner/name` the rows belong to, for `pullRequestDetail`. */
  repository?: string
  /** Why there are no rows, in a sentence, when `unavailable`. */
  reason?: string
}

export const PULL_SEARCH_DEBOUNCE_MS = GITHUB_SEARCH_DEBOUNCE_MS

export const IDLE_PULL_SEARCH: PullRequestSearchView = { status: "idle", pulls: [] }

export interface PullSearchWatch {
  /** The workspace's Git root; none means there is no repository to ask about. */
  root: string | undefined
  /** What follows `#`; null when no menu is asking. */
  query: string | null
  limit?: number
  /** The last view, whose rows stand in, narrowed, while this one loads. */
  previous?: PullRequestSearchView
}

function pullView({ rows, ...rest }: GitHubSearchView<PullRequestListing>): PullRequestSearchView {
  return { ...rest, pulls: rows }
}

/**
 * Search once for `query` and report each view to `listener`: loading, then
 * ready or unavailable. Returns a stop that drops anything that arrives
 * after it. React-free; `usePullRequestSearch` is its hook.
 */
export function watchPullRequestSearch({ root, query, limit, previous }: PullSearchWatch, listener: (view: PullRequestSearchView) => void): () => void {
  return watchGitHubSearch<PullRequestListing>({
    root,
    query,
    ...(previous && { previous: { ...previous, rows: previous.pulls } }),
    narrow: matchPullRequests,
    ask: async (asked) => {
      try {
        const request: PullRequestSearchRequest = { query: asked }
        if (limit !== undefined) request.limit = limit
        const result = await getMako().pullRequestSearch(request)
        return result.status === "ready" ? { rows: result.pulls, repository: result.repository } : { reason: pullSearchFailure(result) }
      } catch (error) {
        return { reason: pullSearchFailure({ status: "unavailable", reason: "failed", message: error instanceof Error ? error.message : String(error) }) }
      }
    },
  }, (view) => listener(pullView(view)))
}

/**
 * Pull requests of the workspace's GitHub repository matching `query` (a
 * number, `#12`, or words from a title, head branch or author; empty for the
 * recently updated). Null keeps it idle and asks nothing.
 */
export function usePullRequestSearch(query: string | null, options: { limit?: number } = {}): PullRequestSearchView {
  const { limit } = options
  const root = useSession((current) => current.git?.root)
  // Signing in, or a remote appearing, asks again.
  const status = useGitHub((current) => (current.statusRoot === root ? current.status : undefined))
  const [view, setView] = useState<PullRequestSearchView>(IDLE_PULL_SEARCH)
  const last = useRef<PullRequestSearchView>(IDLE_PULL_SEARCH)
  useEffect(
    () =>
      watchPullRequestSearch({ root, query, limit, previous: last.current }, (next) => {
        last.current = next
        setView(next)
      }),
    [root, query, limit, status]
  )
  return view
}
