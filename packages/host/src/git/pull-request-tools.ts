import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { readFile } from "node:fs/promises"
import { basename, join, relative, resolve, sep } from "node:path"
import { z } from "zod"
import { MERGE_METHODS, PULL_REQUEST_WRITING, type MergeMethod } from "../contracts/git-actions.js"
import { mergePullRequest, namedLog, openedSentence, openPullRequest, pullRequestByNumber, pullRequestReport, rerunFailedChecks, type Landing, type PersonOf, type PullRequestDraft, type PullRequestReport } from "./pull-requests.js"
import { mergeQueueRequired } from "./github.js"
import { landing, LandLeases, type LandBook } from "./land-lease.js"
import { authorWords, MAKO_GITHUB_APP } from "../contracts/github-person.js"
import { PULL_REQUESTS_AS, PULL_REQUESTS_FALLBACK_SENTENCE, type PullRequestsAs } from "../contracts/github-authorship.js"
import { MACHINE_IDENTITY_DIR } from "../contracts/machine-agent.js"
import { toolText } from "../base/tool-text.js"
import { hostLog } from "../base/host-log.js"
import { PollAnswers } from "../base/poll-answers.js"
import { afterChecksPending, unchangedNext } from "../contracts/poll-words.js"
import type { Git } from "@mako/git"

/** A repository the calling Session can reach: its name in the project folder, its root, and where its worktree branch started. */
export interface ReachableRepository {
  /** Its folder relative to the project folder (`api`, `services/web`); the repository's own folder name when it stands alone. */
  name: string
  root: string
  /**
   * The branch this Thread's work goes into: the target it named (`worktree_update {base}`), else where its worktree
   * branch started (`origin/main`); null outside one of Mako's worktrees.
   */
  startedFrom: string | null
}

/**
 * Where the calling Session edits, as the pull request tools see it: one
 * repository, or a project folder holding several, each with a pull
 * request of its own.
 */
export interface RepositoryPlace {
  /** The repository, or the project folder holding the repositories. */
  folder: string
  repositories: ReachableRepository[]
  /** The repository the Session's folder is inside, when it's inside one. */
  here?: ReachableRepository
}

interface Deps {
  git: Git
  /** A body an agent wrote, as it goes to GitHub: no harness's credit, and Mako's line while the setting is on (`creditedBody`). */
  credit?(body: string): string
  /** Where the conversation edits; throws when Mako isn't running it or the folder holds no repository. */
  place(conversationId: string): Promise<RepositoryPlace>
  /** A pull request changed: cached pull requests are forgotten and windows read GitHub again. */
  changed(): void
  /** On a cloud machine: whether its pull requests go as its person, asked before each write; undefined elsewhere. */
  person?: PersonOf
  /** On a cloud machine: who its pull requests go as, as its agent last wrote it (`machinePullRequestsAs`); undefined elsewhere. */
  pullRequestsAs?(): Promise<PullRequestsAs | undefined>
  /** The Thread a conversation belongs to, so what's said once per Thread is said once across its Sessions. */
  threadOf?(conversationId: string): string | undefined
  /** The request the conversation's turn runs now, so a read repeated in one turn is told so (`PollAnswers`). */
  turnOf?(conversationId: string): string | undefined
  /** Which reads repeat the caller's last answer; one of the tools' own when absent. */
  polls?: PollAnswers
  /** The person's name for a conversation's Thread, as a waiting lander reads who holds its base. */
  title?(conversationId: string): string | undefined
  /** The turns at each base (`AccountLandLeases`, the account's where it holds them); the tools' own when absent. */
  land?: LandBook
  /** A title or body as it goes to GitHub: with the values the host holds hidden as their names. */
  hidden?(text: string): string
  now?(): number
}

/** What a status read says of a pull request it read: where it is, whether it's open, and its checks. */
type ReadPull = Pick<NonNullable<PullRequestReport["pullRequest"]>, "url" | "state" | "checks">
/** A status read, with its one pull request or each repository's. */
interface StatusRead {
  pullRequest?: ReadPull
  repositories?: readonly { pullRequest?: ReadPull }[]
}

/** The open pull requests a status read names whose head's checks still run, each as `owner/name#412`. */
function pendingPulls(read: StatusRead): string[] {
  return [read.pullRequest, ...(read.repositories ?? []).map((each) => each.pullRequest)].flatMap((pull) => {
    if (!pull || (pull.state !== "open" && pull.state !== "draft") || pull.checks === "none reported") return []
    const running = Array.isArray(pull.checks) ? pull.checks.some((check) => check.state === "running") : /\brunning\b/.test(pull.checks.totals)
    const ref = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(pull.url)
    return running && ref ? [`${ref[1]}#${ref[2]}`] : []
  })
}

/** On a cloud machine, who its pull requests go as (`pull-requests` in `MACHINE_IDENTITY_DIR`); undefined before the agent wrote it. */
export async function machinePullRequestsAs(dir = MACHINE_IDENTITY_DIR): Promise<PullRequestsAs | undefined> {
  const said = await readFile(join(dir, "pull-requests"), "utf8").then((text) => text.trim(), () => undefined)
  return PULL_REQUESTS_AS.find((value) => value === said)
}

/** What `pull_request_status` reads: this branch's pull request, or another of its repository by number, or one job's or run's log. */
export interface StatusOptions {
  logs?: boolean
  repository?: string
  checks?: "all"
  /** Another pull request of the same repository, read only. */
  number?: number
  /** One GitHub Actions job's log, by the id its check's link ends with. */
  job?: number
  /** One GitHub Actions run's failed log. */
  run?: number
}

export interface PullRequestTools {
  status(conversationId: string, options?: StatusOptions): Promise<string>
  open(conversationId: string, draft: PullRequestDraft & { repository?: string }): Promise<string>
  merge(conversationId: string, options?: { method?: MergeMethod; repository?: string; as?: "app" }): Promise<string>
  rerun(conversationId: string, options?: { repository?: string }): Promise<string>
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

/** The repository `wanted` names: its name in the project, its folder from the project or as an absolute path, or its folder's own name when only one has it. */
function named(place: RepositoryPlace, wanted: string): ReachableRepository {
  const path = resolve(place.folder, wanted.trim())
  const name = relative(place.folder, path)
  const found = place.repositories.find((repository) => repository.name === name || repository.root === path)
  if (found) return found
  const byFolder = name.includes(sep) ? [] : place.repositories.filter((repository) => basename(repository.root) === name)
  if (byFolder.length === 1) return byFolder[0]!
  const names = place.repositories.map((repository) => repository.name).join(", ")
  throw new Error(`${place.folder} has no repository named ${JSON.stringify(wanted)}. Pass one of: ${names}.`)
}

/** The one repository a call means: the one named, the one the Session's folder is inside, or the only one. Undefined in a project folder of several. */
function meant(place: RepositoryPlace, repository: string | undefined): ReachableRepository | undefined {
  if (repository !== undefined) return named(place, repository)
  return place.here ?? (place.repositories.length === 1 ? place.repositories[0] : undefined)
}

/** One line for where a repository's pull request stands, for a refusal that lists each of a project's repositories. */
function standing(report: PullRequestReport): string {
  if (report.github) return report.github
  if (!report.branch) return "not on a branch"
  const pull = report.pullRequest
  if (pull) {
    const unpushed = pull.unpushedCommits ? `, ${plural(pull.unpushedCommits, "commit")} to push` : ""
    return `#${pull.number} is open${unpushed}; ${pull.merge.startsWith("GitHub would merge it now") ? "GitHub would merge it now" : pull.merge.toLowerCase()}`
  }
  const opening = report.opening
  if (!opening) return `${report.branch} has no pull request`
  if (opening.blocked) return opening.blocked
  return `${plural(opening.commits.length + (opening.moreCommits ?? 0), "commit")} to carry into ${opening.base}`
}

/** The pull request tools for the calling conversation: the same operations as the Git sidebar's, one repository at a time. */
/** How an agent reads GitHub without tripping its limits: Mako's tools and waits first, and slow, shared polling only when it must. */
const GITHUB_POLLING = "Use this and waitingOn, so Mako wakes you, instead of gh --watch. If you must poll gh yourself, no faster than once per 60 seconds per repository, reusing the answer, with no polling loop of your own; a state-changing operation may have one readback. On a secondary 403 or 429, stop GitHub requests across your work until Retry-After or the rate-limit reset allows them (at least 60 seconds without a header, longer after repeated limits). Fetch a terminal failure's log once."

export function pullRequestTools(deps: Deps): PullRequestTools {
  const report = (repository: ReachableRepository, logs = false, checks?: "all") => pullRequestReport(deps.git, repository.root, { startedFrom: repository.startedFrom, logs, checks })
  const toldFallback = new Set<string>()
  const polls = deps.polls ?? new PollAnswers()
  /**
   * A status read whose checks still run says to wait on them and end the turn. The same read again in that turn, with
   * nothing changed, says so; the time after, it's only that.
   */
  const answered = async <Read extends StatusRead>(conversationId: string, options: StatusOptions, value: Read): Promise<string> => {
    const pending = pendingPulls(value)
    if (!pending.length) return toolText(value)
    const text = await toolText(value)
    const reading = polls.read(conversationId, `pull_request_status ${JSON.stringify(options)}`, text, deps.turnOf?.(conversationId), deps.now?.() ?? Date.now())
    const wait = afterChecksPending(pending[0]!)
    if (reading.since === undefined) return toolText({ ...value, next: wait })
    hostLog("agents", "poll answered unchanged", { conversation: conversationId, tool: "pull_request_status", repeats: reading.repeats, since: reading.since })
    const next = unchangedNext("pull_request_status", reading.since, [], wait)
    return reading.repeats >= 2 ? toolText({ unchangedSince: reading.since, next }) : toolText({ ...value, next })
  }
  /** The fallback sentence for a Thread's first pull request that went as the App only for want of a token; empty after. */
  const fallbackNote = async (conversationId: string): Promise<string> => {
    const thread = deps.threadOf?.(conversationId) ?? conversationId
    if (toldFallback.has(thread) || !deps.pullRequestsAs) return ""
    const as = await deps.pullRequestsAs()
    if (as !== "mako-fallback" || toldFallback.has(thread)) return ""
    toldFallback.add(thread)
    return ` ${PULL_REQUESTS_FALLBACK_SENTENCE}`
  }
  /**
   * In a project folder of several repositories with none named: the one
   * that `wanted` fits. `work` is commits to push or a pull request to open;
   * `edit` is that, else, when none has any, an open pull request whose title
   * or body is to change with nothing to push. Several or none is refused with
   * where each one stands, before anything is pushed or merged.
   */
  const onlyOne = async (place: RepositoryPlace, wanted: "work" | "edit" | "pull"): Promise<ReachableRepository> => {
    const reports = await Promise.all(place.repositories.map(async (repository) => ({ repository, report: await report(repository) })))
    const working = reports.filter(({ report: read }) => read.pullRequest?.unpushedCommits || (read.opening && !read.opening.blocked))
    const fits = wanted === "pull" || (wanted === "edit" && !working.length)
      ? reports.filter(({ report: read }) => read.pullRequest)
      : working
    if (fits.length === 1) return fits[0]!.repository
    const lines = reports.map(({ repository, report: read }) => `- ${repository.name}: ${standing(read)}`).join("\n")
    if (wanted !== "pull") {
      throw new Error(fits.length
        ? `Several of this project's repositories have work to open, and each takes its own pull request. Nothing was pushed. Call pull_request_open once for each, passing repository and a title and body for that repository's own change:\n${lines}`
        : `None of this project's repositories has work to open a pull request for:\n${lines}`)
    }
    throw new Error(fits.length
      ? `Several of this project's repositories have an open pull request; nothing was merged. Pass repository to merge one at a time, the one the others depend on first:\n${lines}`
      : `None of this project's repositories has an open pull request:\n${lines}`)
  }
  const leases = deps.land ?? new LandLeases(deps.now)
  const landingFor = (conversationId: string, root: string): Landing =>
    landing({ git: deps.git, leases, conversation: conversationId, label: deps.title?.(conversationId) ?? "another Thread", root, queue: mergeQueueRequired })
  return {
    async status(conversationId, options = {}) {
      const { logs = false, repository, checks, number, job, run } = options
      const place = await deps.place(conversationId)
      if (number !== undefined || job !== undefined || run !== undefined) {
        const one = meant(place, repository)
        if (!one) throw new Error(`${place.folder} holds several repositories: pass repository to say whose ${number !== undefined ? "pull request" : "log"} to read. Pass one of: ${place.repositories.map((each) => each.name).join(", ")}.`)
        const named = place.repositories.length > 1 ? { repository: one.name } : {}
        const log = job !== undefined ? await namedLog(one.root, { job }) : run !== undefined ? await namedLog(one.root, { run }) : undefined
        if (number === undefined) return toolText({ ...named, ...log })
        return answered(conversationId, options, { ...named, ...await pullRequestByNumber(one.root, number, { logs: logs && !log, checks }), ...log && { log } })
      }
      const one = meant(place, repository)
      if (one && place.repositories.length === 1) return answered(conversationId, options, await report(one, logs, checks))
      if (one) {
        const others = place.repositories.filter((other) => other !== one).map((other) => other.name)
        return answered(conversationId, options, { repository: one.name, ...await report(one, logs, checks), otherRepositories: others })
      }
      const reports = await Promise.all(place.repositories.map(async (each) => ({ repository: each.name, ...await report(each, logs, checks) })))
      return answered(conversationId, options, { projectFolder: place.folder, repositories: reports })
    },
    async open(conversationId, { repository, ...draft }) {
      const place = await deps.place(conversationId)
      // A title or body to change is work of its own on an open pull request, whether or not there are commits to push.
      const editing = Boolean(draft.title?.trim()) || draft.body !== undefined
      const one = meant(place, repository) ?? await onlyOne(place, editing ? "edit" : "work")
      const hide = deps.hidden ?? ((text: string) => text)
      const body = draft.body === undefined ? undefined : hide(draft.body)
      const title = draft.title === undefined ? undefined : hide(draft.title)
      const result = await openPullRequest(deps.git, one.root, { ...draft, ...title !== undefined && { title }, ...body !== undefined && { body } }, one.startedFrom, deps.person, deps.credit)
      deps.changed()
      const left = result.uncommitted
        ? ` ${plural(result.uncommitted, "file")} with uncommitted changes stayed behind; commit what belongs in it and call again to push.`
        : ""
      const fallback = result.author?.as === "person" ? "" : await fallbackNote(conversationId)
      return `${place.repositories.length > 1 ? `${one.name}: ` : ""}${openedSentence(result)}.${fallback}${left}`
    },
    async merge(conversationId, { method, repository, as } = {}) {
      const place = await deps.place(conversationId)
      const one = meant(place, repository) ?? await onlyOne(place, "pull")
      const { pull, method: used, author, queued } = await mergePullRequest(one.root, method, deps.person, as === "app", landingFor(conversationId, one.root))
      deps.changed()
      const named = place.repositories.length > 1 ? `${one.name}: ` : ""
      if (queued) return `${named}Added #${pull.number} to ${pull.base}'s merge queue: GitHub lines it up with other landers, runs its checks against what lands first, and merges it. The branch is kept.`
      return `${named}${pull.state === "merged" ? "Merged" : "Asked GitHub to merge"} #${pull.number} into ${pull.base} (${used}${author ? `, ${authorWords(author)}` : ""}). The branch is kept.`
    },
    async rerun(conversationId, { repository } = {}) {
      const place = await deps.place(conversationId)
      const one = meant(place, repository) ?? await onlyOne(place, "pull")
      const runs = await rerunFailedChecks(deps.git, one.root)
      if (runs) deps.changed()
      const named = place.repositories.length > 1 ? `${one.name}: ` : ""
      return runs
        ? `${named}Re-running the failed jobs of ${plural(runs, "GitHub Actions run")} on the pushed commit. pull_request_status shows them as they go.`
        : `${named}No GitHub Actions run on the pushed commit has failed, so nothing was re-run.`
    },
  }
}

async function reply(work: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work() }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
  }
}

const REPOSITORY = z
  .string()
  .min(1)
  .max(512)
  .optional()
  .describe("In a project folder holding several repositories, the one to act on: its folder there, as worktree_status lists it (such as `api`). Leave it out in a single repository.")

const AS_APP = z
  .literal("app")
  .optional()
  .describe(`Only after a refusal of the person's own GitHub token, and only when the person has chosen it: go as ${MAKO_GITHUB_APP} this once. Never on your own.`)

/** How every pull request tool picks its repository, said once in each description. */
const ONE_PER_REPOSITORY =
  "A project folder holding several repositories has one pull request per repository, each on the Thread's branch: pass repository to pick one. Without it, the tool acts on the repository this Session's folder is inside, or on the only one there is;"

/**
 * The pull request tools on a conversation's `mako` server, for the branch
 * the calling conversation edits on, one repository at a time. GitHub is
 * reached through the user's own `gh` login, as the Git sidebar reaches it.
 */
export function registerPullRequestTools(server: McpServer, tools: PullRequestTools, conversationId: () => string, fullAccess: (conversation: string) => boolean): void {
  // The person's access mode is the grant for merging: on full access a Thread merges as the next step of its work, without asking.
  const full = (() => {
    try {
      return fullAccess(conversationId())
    } catch {
      return false
    }
  })()
  // Opening, pushing and re-running this branch's own checks are the Thread's own work at every access; merging isn't.
  const openWhen = "Call when this branch's work is ready for review, when the user asks to open a pull request, or to push to or update the open one; do it yourself rather than asking the user to."
  const mergeWhen = full
    ? "Call when the user asks to merge this branch's pull request on GitHub, or when merging it is the next step of the work you were given: this Thread is on full access, so it merges without asking first."
    : "Call only when the user asks to merge this branch's pull request on GitHub: on this Thread's access, merging is the user's call, and only full access lets a Thread merge on its own."
  server.registerTool(
    "pull_request_status",
    {
      description:
        `Call before opening, updating or merging this branch's pull request, and when the user asks about its checks or reviews. Reads the pull request of the branch this Session edits on: check counts by state, each check not passed or skipped with its link, reviews, unresolved review comments by file and line, whether GitHub would merge it, and with logs: true the end of each failed GitHub Actions job's output. With none open, what opening one would do: its base and commits, the repository's PR template, and what's in the way. With number, reads another pull request of the same repository the same way, such as a Fin's, instead of \`gh pr view\` or \`gh api .../pulls/<n>\`. With job or run, the end of that GitHub Actions job's or run's log, instead of \`gh run view\` or \`gh api .../actions/jobs/<id>/logs\`; a check's link ends with them (\`.../actions/runs/<run>/job/<job>\`). ${ONE_PER_REPOSITORY} in the project folder itself it reports every repository, each under its name. Changes nothing. While its checks run, don't call it again to wait: wait on them and end your turn. ${GITHUB_POLLING}`,
      inputSchema: z.object({
        logs: z.boolean().optional().describe("Include the end of each failed GitHub Actions job's log."),
        checks: z.literal("all").optional().describe("List every check, passed ones too."),
        number: z.number().int().positive().optional().describe("Another pull request of this repository to read, by its number; this branch's own when left out."),
        job: z.number().int().positive().optional().describe("A GitHub Actions job of this repository whose log to read: the last number of its check's link."),
        run: z.number().int().positive().optional().describe("A GitHub Actions run of this repository whose failed jobs' log to read."),
        repository: REPOSITORY,
      }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ logs, checks, number, job, run, repository }) => reply(() => tools.status(conversationId(), { logs, checks, number, job, run, repository }))
  )
  server.registerTool(
    "pull_request_open",
    {
      description:
        `${openWhen} Pushes the branch this Session edits on, never forcing, and opens its pull request; when one is open already it pushes the new commits instead, and edits its title or body only when you pass them. Commit what belongs in it first: uncommitted files stay behind, and the reply says how many. The base defaults to this Thread's target (worktree_update base), else the branch its worktree started from, when origin has it, else the repository's default. Refused on the default branch, with no commits to carry, or when origin has commits the branch lacks. ${ONE_PER_REPOSITORY} in the project folder itself it acts on the only repository with work, and when several have work it lists where each stands and pushes nothing, so call it once per repository, each with a title and body for that repository's own change. When one repository's change needs another's, say so in both bodies, with a link to the other pull request. In a cloud Thread whose person opens pull requests as themselves, it pushes and opens with their own GitHub token; when theirs can't be used it refuses with what happened and pushes nothing, so tell the person and let them choose. Use this instead of \`gh pr create\`, so the base and the push follow the same rules as the Git sidebar and the user sees it there at once.\n\nWrite the title and body from what the branch does and why, by these rules:\n\n${PULL_REQUEST_WRITING}`,
      inputSchema: z.object({
        title: z.string().max(256).optional().describe("Required for a new pull request; for an open one, only to change it."),
        body: z.string().max(60_000).optional().describe("Markdown; for an open one, only to change it."),
        base: z.string().max(256).optional().describe("The branch to merge into, when not the default."),
        draft: z.boolean().optional().describe("Open it as a draft. Applies only when opening."),
        repository: REPOSITORY,
        as: AS_APP,
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (draft) => reply(() => tools.open(conversationId(), draft))
  )
  server.registerTool(
    "pull_request_merge",
    {
      description:
        `${mergeWhen} Merges it with the method given, or the first the repository allows of squash, merge and rebase. Refused while it conflicts, a check fails or is still running, or changes are requested; the reply says which. The branch is kept, since this Thread's worktree may still be on it. On this device one Thread lands into a base at a time: while another lands it says who and to call again, and after another Thread's land it asks you to bring the base in first; a base that uses GitHub's merge queue gets it queued instead. ${ONE_PER_REPOSITORY} in the project folder itself it merges the only open one, and when several are open it lists them and merges none. Merge a project's pull requests one at a time, the one the others depend on first, and use method merge for a repository whose commits another one pins by hash: a squash or rebase puts different commits on its default branch, and the pinned one is left off it.`,
      inputSchema: z.object({ method: z.enum(MERGE_METHODS).optional(), repository: REPOSITORY, as: AS_APP }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ method, repository, as }) => reply(() => tools.merge(conversationId(), { method, repository, as }))
  )
  server.registerTool(
    "pull_request_rerun",
    {
      description: `Call when a check failed for a reason outside the branch's change, such as a flaky test or a runner that went away, or when the user asks to re-run this branch's failed checks: Re-run in the Git sidebar. Re-runs the failed jobs of each failed GitHub Actions run on the pushed commit; fix a failure the change caused instead. ${ONE_PER_REPOSITORY} in the project folder itself it re-runs the only open one's.`,
      inputSchema: z.object({ repository: REPOSITORY }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ repository }) => reply(() => tools.rerun(conversationId(), { repository }))
  )
}
