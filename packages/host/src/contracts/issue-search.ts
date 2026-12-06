import { normalizePullQuery, pullQueryNumber } from "./pull-request-search.js"

/**
 * Finding any issue of the workspace's GitHub repository by number, title, label or author, as the composer's `#`
 * does beside its pull requests.
 *
 * The host asks GitHub's REST API only (each list or issue a conditional GET, free when unchanged; words go to its
 * issue search) and keeps each answer for half a minute; the ranking below is shared so the host orders what it
 * returns and the window can narrow the rows it already holds while the next answer is on its way.
 */

/** An issue as a search lists it: enough to name, rank and mention it, without its body or comments. */
export interface IssueListing {
  number: number
  title: string
  state: "open" | "closed"
  url: string
  author?: string
  labels: string[]
  /** ISO time, as GitHub says it. */
  updatedAt?: string
}

export interface IssueSearchRequest {
  /** A number (`12`, `#12`), or words from a title, a label or an author's login. Empty lists the recently updated. */
  query?: string
  /** At most this many rows; 1 to 100, 30 when left out. */
  limit?: number
}

export type IssueSearchResult =
  | { status: "ready"; /** `owner/name`. */ repository: string; issues: IssueListing[] }
  /** `no-repository`: the workspace has no GitHub remote `gh` can name. `failed`: `gh` didn't answer, in its own words. */
  | { status: "unavailable"; reason: "no-repository" | "failed"; message?: string }

/**
 * How well an issue answers a query: 100 for the exact number, 90 for a title that starts with it, 80 for one that
 * contains it, 70 for a number that contains the digits, 60 for a label, 50 for the author, and 0 for no match. Case
 * is ignored and a leading `#` is the number's. An empty query matches everything at 1, so the order falls to
 * `updatedAt`.
 */
export function issueScore(issue: IssueListing, query: string | undefined): number {
  const words = normalizePullQuery(query).toLowerCase()
  if (!words) return 1
  const number = pullQueryNumber(words)
  if (number !== null && issue.number === number) return 100
  const text = words.replace(/^#(?=\d)/, "")
  const title = issue.title.toLowerCase()
  if (title.startsWith(text)) return 90
  if (title.includes(text)) return 80
  if (number !== null && String(issue.number).includes(String(number))) return 70
  if (issue.labels.some((label) => label.toLowerCase().includes(text))) return 60
  if (issue.author?.toLowerCase().includes(text)) return 50
  return 0
}

/**
 * Issues in the order a menu lists them for a query: by score, then most recently updated, then the higher number.
 * Nothing is dropped: GitHub's search matches words a substring test doesn't, so a row it returned stays.
 */
export function rankIssues<TIssue extends IssueListing>(issues: readonly TIssue[], query: string | undefined): TIssue[] {
  return issues
    .map((issue) => ({ issue, score: issueScore(issue, query), updated: Date.parse(issue.updatedAt ?? "") || 0 }))
    .sort((left, right) => right.score - left.score || right.updated - left.updated || right.issue.number - left.issue.number)
    .map(({ issue }) => issue)
}

/** Issues that match a query here, ranked; what the window shows from rows it holds. */
export function matchIssues<TIssue extends IssueListing>(issues: readonly TIssue[], query: string | undefined): TIssue[] {
  return rankIssues(issues.filter((issue) => issueScore(issue, query) > 0), query)
}

/** The GitHub issue search a worded query runs in `repository`: its words in titles, pull requests left out. */
export function issueSearchText(repository: string, query: string | undefined): string {
  const words = normalizePullQuery(query)
  return `${words ? `"${words}" in:title ` : ""}repo:${repository} is:issue sort:updated-desc`
}
