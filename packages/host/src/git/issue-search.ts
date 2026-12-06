import { PULL_SEARCH_MAX_LIMIT, normalizePullQuery, pullQueryNumber, pullSearchLimit } from "../contracts/pull-request-search.js"
import { issueSearchText, matchIssues, rankIssues, type IssueListing, type IssueSearchRequest, type IssueSearchResult } from "../contracts/issue-search.js"
import { AnswerCache } from "./answer-cache.js"
import { githubIssueSource, type IssueSource } from "./github-issues.js"

/** How long an answer from GitHub stands before the next search asks again. */
const LIST_TTL_MS = 30_000
/** A folder's repository changes only with its remote; asked again after five minutes. */
const REPOSITORY_TTL_MS = 5 * 60_000

export interface IssueSearchOptions {
  source?: IssueSource
  now?: () => number
  listTtlMs?: number
}

/**
 * Any issue of a workspace's GitHub repository, found by number or words, for the composer's `#` beside its pull
 * requests (`PullRequestSearch`, whose rules this follows).
 *
 * An empty query and a number read the hundred most recently updated (one conditional GET, free while nothing
 * changed); a number not among them is read by itself. Words go to GitHub's issue search over titles. Each answer is
 * kept for 30 seconds by repository and query, and one in flight is shared. A failure is never kept, and nothing here
 * polls. One instance belongs to a host (`declareGitMethods`); a test makes its own with a stub source and clock.
 */
export class IssueSearch {
  readonly #source: IssueSource
  readonly #listTtlMs: number
  readonly #repositories: AnswerCache<string | null>
  readonly #answers: AnswerCache<IssueListing[]>

  constructor({ source = githubIssueSource(), now = Date.now, listTtlMs = LIST_TTL_MS }: IssueSearchOptions = {}) {
    this.#source = source
    this.#listTtlMs = listTtlMs
    this.#repositories = new AnswerCache(now)
    this.#answers = new AnswerCache(now)
  }

  async search(cwd: string, request: IssueSearchRequest = {}): Promise<IssueSearchResult> {
    const query = normalizePullQuery(request.query)
    const limit = pullSearchLimit(request.limit)
    try {
      const repository = await this.#repositories.get(cwd, REPOSITORY_TTL_MS, () => this.#source.repository(cwd))
      if (!repository) return { status: "unavailable", reason: "no-repository" }
      const number = pullQueryNumber(query)
      const issues = number !== null
        ? await this.#byNumber(cwd, repository, number, query)
        : query
          ? rankIssues(await this.#answers.get(JSON.stringify([repository, query, limit]), this.#listTtlMs, () => this.#source.search(cwd, repository, issueSearchText(repository, query), limit)), query)
          : await this.#recent(cwd, repository)
      return { status: "ready", repository, issues: issues.slice(0, limit) }
    } catch (cause) {
      return { status: "unavailable", reason: "failed", message: cause instanceof Error ? cause.message : String(cause) }
    }
  }

  #recent(cwd: string, repository: string): Promise<IssueListing[]> {
    return this.#answers.get(JSON.stringify([repository, "", PULL_SEARCH_MAX_LIMIT]), this.#listTtlMs, () => this.#source.recent(cwd, repository))
  }

  /** The recently updated that match the number, and the number itself when they don't hold it. */
  async #byNumber(cwd: string, repository: string, number: number, query: string): Promise<IssueListing[]> {
    const matched = matchIssues(await this.#recent(cwd, repository), query)
    if (matched.some((issue) => issue.number === number)) return matched
    const exact = await this.#answers.get(JSON.stringify([repository, "#", number]), this.#listTtlMs, async () => {
      const issue = await this.#source.view(cwd, repository, number)
      return issue ? [issue] : []
    })
    return rankIssues([...exact, ...matched], query)
  }
}
