import { z } from "zod"
import type { IssueListing } from "../contracts/issue-search.js"
import { githubApi, githubPullSource } from "./github.js"

/**
 * GitHub's issues, read over REST only: each list or issue a plain GET through the host's reader, which sends the last
 * answer's ETag so an unchanged one costs nothing of the login's limit, and words through GitHub's issue search, whose
 * limit is its own. Never GraphQL, whose budget the pull request lists already spend.
 */

/** A REST GET's body, run in `cwd`: `githubApi`, or a stub in a test. */
export type GitHubApi = (cwd: string, path: string) => Promise<string>

const User = z.looseObject({ login: z.string() }).nullable().optional()
const Label = z.union([z.string(), z.looseObject({ name: z.string().optional() }).transform((label) => label.name)])
export const RestIssueSchema = z.lazy(() => z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  state_reason: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  user: User,
  updated_at: z.string().optional(),
  closed_at: z.string().nullable().optional(),
  labels: z.array(Label).optional(),
  assignees: z.array(z.looseObject({ login: z.string() })).nullable().optional(),
  comments: z.number().optional(),
  /** Present on a pull request: GitHub's issues API lists both. */
  pull_request: z.unknown().optional(),
}))
export type RestIssue = z.infer<typeof RestIssueSchema>
const RestIssuesSchema = z.lazy(() => z.array(RestIssueSchema))
const IssueSearchAnswerSchema = z.lazy(() => z.looseObject({ items: z.array(RestIssueSchema) }))

/** An issue as a list row; a pull request (the issues API lists both) is none. */
export function issueListing(raw: RestIssue): IssueListing | null {
  if (raw.pull_request !== undefined) return null
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "open",
    url: raw.html_url,
    ...(raw.user?.login && { author: raw.user.login }),
    labels: (raw.labels ?? []).filter((label): label is string => Boolean(label)),
    ...(raw.updated_at && { updatedAt: raw.updated_at }),
  }
}

/** What `IssueSearch` asks GitHub: the folder's repository, its recently updated issues, a search, and one by number. */
export interface IssueSource {
  /** `owner/name` of the repository `gh` resolves in the folder, null when it names none. Throws `gh`'s own words when it can't answer. */
  repository(cwd: string): Promise<string | null>
  /** The hundred most recently updated issues, in any state. */
  recent(cwd: string, repository: string): Promise<IssueListing[]>
  /** Issues matching a GitHub issue search (`issueSearchText`), in its order. */
  search(cwd: string, repository: string, search: string, limit: number): Promise<IssueListing[]>
  /** One issue by number; null when there is none, it's a pull request, or `gh` can't say. */
  view(cwd: string, repository: string, number: number): Promise<IssueListing | null>
}

const listed = (raws: readonly RestIssue[]) => raws.flatMap((raw) => issueListing(raw) ?? [])

/** Issues through `gh api`, or through `api` in a test. */
export function githubIssueSource(api: GitHubApi = githubApi, repository: (cwd: string) => Promise<string | null> = (cwd) => githubPullSource().repository(cwd)): IssueSource {
  return {
    repository,
    async recent(cwd, name) {
      return listed(RestIssuesSchema.parse(JSON.parse(await api(cwd, `repos/${name}/issues?state=all&sort=updated&direction=desc&per_page=100`))))
    },
    async search(cwd, _name, search, limit) {
      const found = IssueSearchAnswerSchema.parse(JSON.parse(await api(cwd, `search/issues?q=${encodeURIComponent(search)}&per_page=${limit}`)))
      return listed(found.items)
    },
    async view(cwd, name, number) {
      try {
        return issueListing(RestIssueSchema.parse(JSON.parse(await api(cwd, `repos/${name}/issues/${number}`))))
      } catch {
        return null
      }
    },
  }
}
