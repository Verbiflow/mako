import { readFile } from "node:fs/promises"
import { z } from "zod"
import { findExecutable } from "../base/executable.js"
import { hostCommand } from "../base/host-command.js"
import { publishFile } from "../base/published-files.js"

/*
 * Loose ends' read of GitHub: the pull requests this device's Threads opened that wait on the person or their Thread.
 * A review comment nobody on the pull request's side answered, changes a reviewer requested with nothing pushed since,
 * and a merge conflict with the base.
 *
 * The installed host's pull request list already spends most of the login's GraphQL room, so this reads each pull
 * request over REST, conditionally (`If-None-Match` with the ETag it kept): an unchanged pull request answers 304, which
 * costs none of the login's limit. Only a pull request whose answer changed (its `updated_at`, head or mergeability) is
 * read again for its review threads, all of them in one GraphQL query a run, since only GraphQL says whether a thread
 * was resolved. What it read is kept in `<dataRoot>/automations/loose-ends-github.json` by pull request, with the
 * `updated_at` and head its reviews were read at, so a second run with nothing changed asks GitHub for nothing but
 * 304s. A day's reads are capped (`READS_A_DAY`, 304s not counted); a 403 or 429 stops every read until GitHub's
 * reset or a doubling backoff, kept across runs; and a login whose room runs low (`REST_FLOOR`, `GRAPHQL_FLOOR`) is
 * left alone for that run. Whatever wasn't read this run is answered from what was kept.
 */

/** Requests a day that count against the login's limit: REST answers other than 304, and GraphQL queries. */
export const READS_A_DAY = 60
/** Pull requests read in one run; the rest are answered from what was kept, least recently read first next time. */
export const PULLS_A_RUN = 30
/** Pull requests in the one GraphQL query a run makes. */
export const GRAPHQL_PULLS = 10
/** Below this much of the login's REST room, this run reads no more: the person's own work needs it. */
export const REST_FLOOR = 500
/** Below this much of the login's GraphQL room, whose pull request list already spends most of it, no query is sent. */
export const GRAPHQL_FLOOR = 1500
/** How long a refused read keeps every read away, doubling with each refusal in a row, up to a day. */
const BACKOFF_MS = 15 * 60_000
const BACKOFF_MAX_MS = 24 * 3_600_000
/** A pull request with waiting comments has them read again after this long even when it says nothing changed: resolving a thread doesn't move `updated_at`. */
const REVIEWS_RECHECK_MS = 20 * 3_600_000
/** A reviewer's comment this new may be answered by a Thread at work on it. */
export const WAITING_SETTLE_MS = 10 * 60_000
/** GitHub works out mergeability after it's asked: a pull request that says null is asked again, at most this often in a run. */
const MERGEABLE_TRIES = 2
const MERGEABLE_WAIT_MS = 2_000
/** Kept entries of pull requests not seen this long are dropped. */
const KEPT_MS = 30 * 24 * 3_600_000

export interface GitHubAnswer {
  status: number
  headers: ReadonlyMap<string, string>
  body: string
}

/** A GraphQL variable: its text, sent typed as an integer when `int`. */
export interface GraphVariable {
  name: string
  text: string
  int?: true
}

/** GitHub as Loose ends reads it; `gh` by default (`ghLooseEndsGitHub`), a stand-in in tests. */
export interface LooseEndsGitHub {
  /** A REST GET on `host`, conditional on `etag` when there is one. */
  get(host: string, path: string, etag?: string): Promise<GitHubAnswer>
  graphql(host: string, query: string, variables: readonly GraphVariable[]): Promise<GitHubAnswer>
}

/** One GraphQL query and its variables. */
export interface GraphQuery {
  query: string
  variables: GraphVariable[]
}

/** A pull request one of this device's Threads opened, as the worktree summaries last held it. */
export interface PullCandidate {
  url: string
  number: number
}

export type PullWaitKind = "pull-comments" | "pull-changes" | "pull-conflict"

/** Something on a pull request waiting on the person's side. */
export interface PullWait {
  kind: PullWaitKind
  url: string
  number: number
  /** What makes it new: a new comment, review or head makes a new item, which memory hasn't seen. */
  mark: string
  since: number
  detail: string
}

export interface PullWaitsReading {
  waits: PullWait[]
  /** What the run asked GitHub: REST reads that counted (not 304s), 304s, GraphQL queries, and pull requests answered from what was kept. */
  asked: { counted: number; unchanged: number; graphql: number; kept: number }
  unread: string[]
}

const CommentSchema = z.lazy(() => z.object({ id: z.number(), by: z.string(), at: z.number(), url: z.string() }))
const ReviewSchema = z.lazy(() => z.object({ id: z.number(), by: z.string(), at: z.number() }))
const PullEntrySchema = z.lazy(() => z.object({
  etag: z.string().optional(),
  readAt: z.number(),
  seenAt: z.number(),
  updatedAt: z.string(),
  head: z.string(),
  author: z.string(),
  state: z.string(),
  mergeable: z.boolean().nullable(),
  /** Since when it has conflicted, for its item's age. */
  conflictSince: z.number().optional(),
  /** `updated_at@head` its review threads were read at, and when. */
  reviewedFor: z.string().optional(),
  reviewedAt: z.number().optional(),
  waiting: z.array(CommentSchema).default([]),
  requested: z.array(ReviewSchema).default([]),
}))
const CacheSchema = z.lazy(() => z.object({
  version: z.literal(1),
  /** The UTC day `spent` counts. */
  day: z.string().default(""),
  spent: z.number().default(0),
  blockedUntil: z.number().default(0),
  failures: z.number().default(0),
  /** The GraphQL room GitHub last said the login had, and when it resets. */
  graphql: z.object({ remaining: z.number(), reset: z.number() }).optional(),
  pulls: z.record(z.string(), PullEntrySchema).default({}),
}))
type Cache = z.infer<typeof CacheSchema>

const RestPull = z.lazy(() => z.looseObject({
  state: z.string(),
  merged: z.boolean().optional(),
  updated_at: z.string(),
  mergeable: z.boolean().nullable().optional(),
  head: z.looseObject({ sha: z.string() }),
  user: z.looseObject({ login: z.string() }).nullable(),
}))
const Login = z.lazy(() => z.object({ login: z.string() }).nullable())
const GraphPullSchema = z.lazy(() => z.object({
  reviewThreads: z.object({ nodes: z.array(z.object({
    isResolved: z.boolean(),
    isOutdated: z.boolean(),
    comments: z.object({ nodes: z.array(z.object({ databaseId: z.number().nullable(), author: Login, createdAt: z.string(), url: z.string() })) }),
  }).nullable()) }),
  latestOpinionatedReviews: z.object({ nodes: z.array(z.object({ databaseId: z.number().nullable(), state: z.string(), author: Login, submittedAt: z.string().nullable(), commit: z.object({ oid: z.string() }).nullable() }).nullable()) }).nullable(),
}).nullable())
const GraphRepository = z.lazy(() => z.object({ pullRequest: GraphPullSchema }).nullable())
const GraphAnswer = z.lazy(() => z.object({ data: z.record(z.string(), z.unknown()).nullable().optional(), errors: z.array(z.unknown()).optional() }))

/** `host`, `owner/name` and number from a pull request's address. */
export function pullAddress(url: string): { host: string; repository: string; number: number } | undefined {
  const match = /^https:\/\/([^/]+)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url)
  return match ? { host: match[1]!, repository: match[2]!, number: Number(match[3]) } : undefined
}

function day(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** Whether GitHub refused for its limits, or refused outright: either way, every read waits. */
function refused(answer: GitHubAnswer): boolean {
  return answer.status === 403 || answer.status === 429
}

/** When a refused read may be tried again: GitHub's `retry-after` or reset when it says, a doubling backoff at least. */
function retryAt(answer: GitHubAnswer, now: number, failures: number): number {
  const after = answer.headers.get("retry-after")
  const retry = after && /^\d+$/.test(after) ? Number(after) * 1000 : 0
  const reset = answer.headers.get("x-ratelimit-remaining") === "0" ? Number(answer.headers.get("x-ratelimit-reset")) * 1000 - now : 0
  const backoff = Math.min(BACKOFF_MS * 2 ** failures, BACKOFF_MAX_MS)
  return now + Math.max(backoff, Number.isFinite(retry) ? retry : 0, Number.isFinite(reset) ? reset : 0)
}

function remaining(answer: GitHubAnswer): number | undefined {
  const said = answer.headers.get("x-ratelimit-remaining")
  return said !== undefined && /^\d+$/.test(said) ? Number(said) : undefined
}

async function readCache(path: string): Promise<Cache> {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text !== undefined) {
    try {
      return CacheSchema.parse(JSON.parse(text))
    } catch {
      // A kept file this build can't read starts afresh: it only saves requests.
    }
  }
  return { version: 1, day: "", spent: 0, blockedUntil: 0, failures: 0, pulls: {} }
}

const REVIEWS_SELECTION = `reviewThreads(first:100) { nodes { isResolved isOutdated comments(last:1) { nodes { databaseId author { login } createdAt url } } } }
 latestOpinionatedReviews(first:30) { nodes { databaseId state author { login } submittedAt commit { oid } } }`

/** One query for several pull requests' review threads and reviews, and who the login is. */
export function reviewsQuery(pulls: ReadonlyArray<{ repository: string; number: number }>): GraphQuery {
  const variables: GraphVariable[] = []
  const declared: string[] = []
  const selected = pulls.map((pull, at) => {
    const [owner = "", name = ""] = pull.repository.split("/")
    variables.push({ name: `o${at}`, text: owner }, { name: `n${at}`, text: name }, { name: `k${at}`, text: String(pull.number), int: true })
    declared.push(`$o${at}:String!,$n${at}:String!,$k${at}:Int!`)
    return `p${at}: repository(owner:$o${at},name:$n${at}) { pullRequest(number:$k${at}) { ${REVIEWS_SELECTION} } }`
  })
  return { query: `query(${declared.join(",")}) { viewer { login } ${selected.join(" ")} }`, variables }
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * What waits on the person's side of each pull request, from GitHub within the day's reads and what was kept. Never
 * throws for GitHub: what it couldn't read is said in `unread`, and the rest still counts.
 */
export async function readPullWaits(input: {
  pulls: readonly PullCandidate[]
  github: LooseEndsGitHub
  /** `<dataRoot>/automations/loose-ends-github.json`. */
  path: string
  now: number
  readsADay?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<PullWaitsReading> {
  const { github, now } = input
  const readsADay = input.readsADay ?? READS_A_DAY
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const cache = await readCache(input.path)
  const before = JSON.stringify(cache)
  if (cache.day !== day(now)) {
    cache.day = day(now)
    cache.spent = 0
  }
  const asked = { counted: 0, unchanged: 0, graphql: 0, kept: 0 }
  const unread: string[] = []
  let stopped = now < cache.blockedUntil ? `GitHub asked for a pause until ${new Date(cache.blockedUntil).toISOString()}, so pull requests were read from what was kept` : undefined
  let spentSaid = false
  const refuse = (answer: GitHubAnswer) => {
    cache.blockedUntil = retryAt(answer, now, cache.failures)
    cache.failures += 1
    stopped = `GitHub refused a read (${answer.status}), so reads wait until ${new Date(cache.blockedUntil).toISOString()}`
  }
  const room = () => {
    if (cache.spent < readsADay) return true
    if (!spentSaid) unread.push(`Loose ends' ${readsADay} GitHub reads for today are spent, so some pull requests were read from what was kept`)
    spentSaid = true
    return false
  }

  const candidates = input.pulls.flatMap((pull) => {
    const address = pullAddress(pull.url)
    return address ? [{ ...address, url: pull.url, key: `${address.host}/${address.repository}#${address.number}`.toLowerCase() }] : []
  })
  // Least recently read first, so a capped run reaches the rest next time.
  const order = [...candidates].sort((a, b) => (cache.pulls[a.key]?.readAt ?? 0) - (cache.pulls[b.key]?.readAt ?? 0))
  const fresh = new Set<string>()
  for (const candidate of order.slice(0, PULLS_A_RUN)) {
    if (stopped || !room()) break
    let entry = cache.pulls[candidate.key]
    const path = `repos/${candidate.repository}/pulls/${candidate.number}`
    let answer: GitHubAnswer
    try {
      answer = await github.get(candidate.host, path, entry?.etag)
    } catch (error) {
      unread.push(`GitHub couldn't be asked about #${candidate.number}: ${error instanceof Error ? error.message : String(error)}`)
      break
    }
    let tries = 0
    for (;;) {
      if (answer.status === 304 && entry) {
        asked.unchanged += 1
        entry.readAt = now
      } else if (answer.status === 200) {
        asked.counted += 1
        cache.spent += 1
        cache.failures = 0
        const pull = RestPull.safeParse(JSON.parse(answer.body)).data
        if (!pull) {
          unread.push(`GitHub's answer about #${candidate.number} couldn't be read`)
          break
        }
        const mergeable = pull.mergeable ?? null
        const etag = answer.headers.get("etag") ?? entry?.etag
        entry = {
          ...entry,
          readAt: now,
          seenAt: now,
          updatedAt: pull.updated_at,
          head: pull.head.sha,
          author: pull.user?.login ?? "",
          state: pull.merged ? "merged" : pull.state,
          mergeable,
          waiting: entry?.waiting ?? [],
          requested: entry?.requested ?? [],
        }
        if (etag) entry.etag = etag
        else delete entry.etag
        if (mergeable === false) entry.conflictSince ??= now
        else delete entry.conflictSince
        cache.pulls[candidate.key] = entry
        // GitHub works out mergeability once asked: asked again shortly, conditionally, so an unchanged answer is free.
        if (mergeable === null && pull.state === "open" && tries < MERGEABLE_TRIES && room()) {
          tries += 1
          await sleep(MERGEABLE_WAIT_MS)
          answer = await github.get(candidate.host, path, entry.etag).catch(() => answer)
          if (answer.status === 304) {
            asked.unchanged += 1
            break
          }
          continue
        }
      } else if (refused(answer)) {
        refuse(answer)
      } else if (answer.status === 404 || answer.status === 410) {
        delete cache.pulls[candidate.key]
      } else {
        unread.push(`GitHub answered ${answer.status || "nothing"} about #${candidate.number}`)
      }
      break
    }
    const left = remaining(answer)
    if (!stopped && left !== undefined && left < REST_FLOOR) {
      stopped = `the GitHub login has ${left} requests left this hour, so Loose ends left the rest to the person's work`
    }
    if (cache.pulls[candidate.key]) fresh.add(candidate.key)
  }
  if (stopped) unread.push(stopped)

  // Review threads, for open pull requests whose answer moved since they were last read: one query.
  const stale = candidates.filter((candidate) => {
    const entry = cache.pulls[candidate.key]
    if (!entry || entry.state !== "open") return false
    if (entry.reviewedFor !== `${entry.updatedAt}@${entry.head}`) return true
    return entry.waiting.length > 0 && now - (entry.reviewedAt ?? 0) > REVIEWS_RECHECK_MS
  }).slice(0, GRAPHQL_PULLS)
  const graphRoom = !cache.graphql || cache.graphql.remaining >= GRAPHQL_FLOOR || now >= cache.graphql.reset
  if (stale.length && !stopped && !graphRoom) unread.push(`the GitHub login's GraphQL room is low, so review comments were read from what was kept`)
  if (stale.length && !stopped && graphRoom && room()) {
    const { query, variables } = reviewsQuery(stale)
    let answer: GitHubAnswer | undefined
    try {
      answer = await github.graphql(stale[0]!.host, query, variables)
    } catch (error) {
      unread.push(`GitHub couldn't be asked about review comments: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (answer) {
      asked.graphql += 1
      cache.spent += 1
      const left = remaining(answer)
      const reset = Number(answer.headers.get("x-ratelimit-reset"))
      if (left !== undefined) cache.graphql = { remaining: left, reset: Number.isFinite(reset) ? reset * 1000 : now + 3_600_000 }
      if (refused(answer)) {
        refuse(answer)
        unread.push(stopped!)
      } else if (answer.status === 200) {
        cache.failures = 0
        const parsed = GraphAnswer.safeParse(JSON.parse(answer.body)).data
        const viewer = Login.safeParse((parsed?.data?.viewer ?? null)).data?.login
        stale.forEach((candidate, at) => {
          const entry = cache.pulls[candidate.key]!
          const node = GraphRepository.safeParse(parsed?.data?.[`p${at}`] ?? null).data?.pullRequest
          if (!node) {
            unread.push(`GitHub didn't say how #${candidate.number}'s review comments stand`)
            return
          }
          // The pull request's side: its author, and the login its Thread speaks as.
          const own = new Set([entry.author.toLowerCase(), ...(viewer ? [viewer.toLowerCase()] : [])])
          entry.waiting = node.reviewThreads.nodes.flatMap((thread) => {
            const last = thread?.comments.nodes.at(-1)
            if (!thread || thread.isResolved || thread.isOutdated || !last || last.databaseId === null) return []
            const by = last.author?.login ?? "ghost"
            return own.has(by.toLowerCase()) ? [] : [{ id: last.databaseId, by, at: Date.parse(last.createdAt), url: last.url }]
          })
          entry.requested = (node.latestOpinionatedReviews?.nodes ?? []).flatMap((review) => {
            // Changes asked of the head as it still is: nothing was pushed since.
            if (review?.state !== "CHANGES_REQUESTED" || review.databaseId === null || review.commit?.oid !== entry.head) return []
            return [{ id: review.databaseId, by: review.author?.login ?? "ghost", at: Date.parse(review.submittedAt ?? "") || now }]
          })
          entry.reviewedFor = `${entry.updatedAt}@${entry.head}`
          entry.reviewedAt = now
        })
      } else {
        unread.push(`GitHub answered ${answer.status || "nothing"} about review comments`)
      }
    }
  }

  const waits: PullWait[] = []
  for (const candidate of candidates) {
    const entry = cache.pulls[candidate.key]
    if (!entry) continue
    entry.seenAt = now
    if (!fresh.has(candidate.key)) asked.kept += 1
    if (entry.state !== "open") continue
    const waiting = entry.waiting.filter((comment) => now - comment.at >= WAITING_SETTLE_MS)
    if (waiting.length) {
      const newest = waiting.reduce((a, b) => (b.at > a.at ? b : a))
      const people = [...new Set(waiting.map((comment) => comment.by))]
      waits.push({ kind: "pull-comments", url: candidate.url, number: candidate.number, mark: String(newest.id), since: newest.at, detail: `#${candidate.number} has ${plural(waiting.length, "review comment")} waiting on an answer, from ${people.slice(0, 3).join(", ")}` })
    }
    if (entry.requested.length) {
      const first = entry.requested.reduce((a, b) => (b.at < a.at ? b : a))
      const people = [...new Set(entry.requested.map((review) => review.by))]
      waits.push({ kind: "pull-changes", url: candidate.url, number: candidate.number, mark: entry.head.slice(0, 12), since: first.at, detail: `${people.slice(0, 3).join(", ")} requested changes on #${candidate.number}; nothing was pushed since` })
    }
    if (entry.mergeable === false) {
      waits.push({ kind: "pull-conflict", url: candidate.url, number: candidate.number, mark: entry.head.slice(0, 12), since: entry.conflictSince ?? entry.readAt, detail: `#${candidate.number} has merge conflicts with its base` })
    }
  }
  for (const [key, entry] of Object.entries(cache.pulls)) if (now - entry.seenAt > KEPT_MS) delete cache.pulls[key]
  if (JSON.stringify(cache) !== before) {
    await publishFile(input.path, `${JSON.stringify(cache)}\n`, { mode: 0o600, dirMode: 0o700 }).catch((error: Error) => {
      unread.push(`what Loose ends read of GitHub couldn't be kept: ${error.message}`)
    })
  }
  return { waits, asked, unread }
}

/** `gh api --include`'s status line and headers, apart from its body. */
export function ghAnswer(output: string): GitHubAnswer {
  const end = output.search(/\r?\n\r?\n/)
  const head = end >= 0 ? output.slice(0, end) : ""
  const headers = new Map<string, string>()
  for (const line of head.split(/\r?\n/).slice(1)) {
    const at = line.indexOf(":")
    if (at > 0) headers.set(line.slice(0, at).toLowerCase(), line.slice(at + 1).trim())
  }
  return { status: Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1] ?? 0), headers, body: end < 0 ? output : output.slice(end).replace(/^\r?\n\r?\n/, "") }
}

const Failed = z.lazy(() => z.object({ stdout: z.string() }))
type GhRun = (args: readonly string[]) => Promise<string>

/**
 * GitHub through the person's own `gh` login, as the rest of Mako reads it. `gh api` exits 1 on a 304 or a refusal
 * with the response on standard output, which is the answer, not a failure.
 */
export function ghLooseEndsGitHub(run?: GhRun): LooseEndsGitHub {
  const send: GhRun = run ?? (async (args) => {
    const gh = await findExecutable(process.env.GH_PATH ?? "gh")
    if (!gh) throw new Error("the GitHub CLI isn't installed")
    return (await hostCommand(gh, args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })).stdout
  })
  const answer = async (args: readonly string[]): Promise<GitHubAnswer> => {
    try {
      return ghAnswer(await send(args))
    } catch (error) {
      const failed = Failed.safeParse(error)
      if (failed.success && /^HTTP\/\S+ \d+/.test(failed.data.stdout)) return ghAnswer(failed.data.stdout)
      throw error
    }
  }
  return {
    get: (host, path, etag) => answer(["api", "--hostname", host, "--include", ...(etag ? ["-H", `If-None-Match: ${etag}`] : []), path]),
    graphql: (host, query, variables) => answer(["api", "graphql", "--hostname", host, "--include", "-f", `query=${query}`, ...variables.flatMap((variable) => [variable.int ? "-F" : "-f", `${variable.name}=${variable.text}`])]),
  }
}
