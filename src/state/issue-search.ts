import { useEffect, useRef, useState } from "react"
import { getMako } from "@/lib/bridge"
import { useGitHub } from "@/state/github"
import { useSession } from "@/state/session"
import { watchGitHubSearch, type GitHubSearchView } from "@/state/github-search"
import { matchIssues, type IssueListing } from "@mako/host/contracts/issue-search"

/**
 * Finding any issue of the workspace's GitHub repository for a `#` mention, beside its pull requests and by the same
 * rules (`github-search.ts`). Why GitHub can't be asked is the pull requests' to say: the menu shows one note, and an
 * issue search that can't answer just lists none.
 */

export type IssueSearchView = GitHubSearchView<IssueListing>

export const IDLE_ISSUE_SEARCH: IssueSearchView = { status: "idle", rows: [] }

/** Search once for `query`, as `watchPullRequestSearch` does; React-free, `useIssueSearch` is its hook. */
export function watchIssueSearch({ root, query, previous }: { root: string | undefined; query: string | null; previous?: IssueSearchView }, listener: (view: IssueSearchView) => void): () => void {
  return watchGitHubSearch<IssueListing>({
    root,
    query,
    ...(previous && { previous }),
    narrow: matchIssues,
    ask: async (asked) => {
      try {
        const result = await getMako().issueSearch({ query: asked })
        return result.status === "ready" ? { rows: result.issues, repository: result.repository } : { reason: "GitHub didn't list issues" }
      } catch {
        return { reason: "GitHub didn't list issues" }
      }
    },
  }, listener)
}

/** Issues of the workspace's GitHub repository matching `query` (a number, `#12`, or words); null keeps it idle. */
export function useIssueSearch(query: string | null): IssueSearchView {
  const root = useSession((current) => current.git?.root)
  // Signing in, or a remote appearing, asks again.
  const status = useGitHub((current) => (current.statusRoot === root ? current.status : undefined))
  const [view, setView] = useState<IssueSearchView>(IDLE_ISSUE_SEARCH)
  const last = useRef<IssueSearchView>(IDLE_ISSUE_SEARCH)
  useEffect(
    () =>
      watchIssueSearch({ root, query, previous: last.current }, (next) => {
        last.current = next
        setView(next)
      }),
    [root, query, status]
  )
  return view
}
