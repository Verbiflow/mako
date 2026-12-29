import { randomUUID } from "node:crypto"
import type { Git } from "@mako/git"
import { z } from "zod"
import { landPullRequest, type PersonOf } from "./pull-requests.js"

const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const key = z.string().min(1).max(200)
const changeSchema = z.object({
  id: key, head: oid, dependencies: z.array(key), core: z.boolean(), pull: z.number().int().positive().optional(),
})
const policySchema = z.lazy(() => z.object({
  mode: z.enum(["direct", "github"]), review: z.boolean(), batch: z.number().int().min(1).max(8), revision: key,
  repository: key.optional(),
}))
const stateSchema = z.lazy(() => z.object({
  policy: policySchema,
  attempts: z.array(z.object({
    batch: z.uuid(), base: oid, ids: z.array(key), candidate: oid.optional(), result: z.enum(["pass", "fail", "conflict"]),
  })).default([]),
  changes: z.array(changeSchema.extend({
    status: z.enum(["queued", "landed", "failed", "interaction", "blocked"]), commit: oid.optional(),
  })),
  turn: z.object({
    owner: z.uuid(), batch: z.uuid(), base: oid, ids: z.array(key), phase: z.enum(["testing", "dispatch", "platform"]), candidate: oid.optional(),
  }).optional(),
}))
type State = z.infer<typeof stateSchema>
type Change = z.infer<typeof changeSchema>
type Attempt = State["attempts"][number]
type Turn = NonNullable<State["turn"]>
export type IntegrationPolicy = z.infer<typeof policySchema>

/** Supplied by the authority, never by a submitter. A failure means a reproducible test failure. Infrastructure errors throw. */
export interface IntegrationWorker {
  authorize(change: Change, base: string): Promise<{ approved: boolean; allowed: boolean }>
  test(candidate: string, changes: readonly Change[]): Promise<"pass" | "fail">
  github?: {
    enqueue(change: Change, repository: string, base: string, review: boolean): Promise<void>
    merged(change: Change, repository: string, base: string): Promise<string | undefined>
  }
}

/** The normal account, checks and pinned-head landing path, with no route to an ordinary merge. */
export function platformEnqueue(cwd: string, person: PersonOf) {
  return async (change: Change, repository: string, base: string, review: boolean) => {
    if (!change.pull) throw new Error("A platform queue requires a pull request.")
    await landPullRequest(cwd, { number: change.pull, head: change.head }, {
      async begin(pull, repo) {
        if (repo.toLowerCase() !== repository.toLowerCase() || pull.base !== base || pull.draft || (review && pull.reviewDecision !== "approved")) throw new Error("The pull request is not ready for this destination.")
        return { queue: true }
      },
      async end() {},
    }, person)
  }
}

/** One trusted bare repository per destination. All clients submit here, even if their checkouts are elsewhere. */
export class IntegrationQueue {
  readonly #git: Git
  readonly #root: string
  readonly #branch: string
  readonly #journal: string
  readonly #policy: IntegrationPolicy

  constructor(git: Git, root: string, branch: string, policy: IntegrationPolicy) {
    this.#git = git
    this.#root = root
    this.#branch = `refs/heads/${branch}`
    this.#journal = `refs/mako/integration/${branch}`
    this.#policy = policySchema.parse(policy)
    if ((policy.mode === "github") !== Boolean(policy.repository)) throw new Error("Pin the platform repository.")
  }

  #output(...args: string[]) {
    return this.#git.output(this.#root, args)
  }

  async #base() {
    return oid.parse(await this.#output("rev-parse", "--verify", this.#branch))
  }

  async initialize() {
    await this.#output("check-ref-format", this.#branch)
    if (await this.#output("rev-parse", "--is-bare-repository") !== "true") throw new Error("Queue authority requires a bare repository.")
    const base = await this.#base()
    const first = await this.#record({ changes: [], attempts: [], policy: this.#policy }, [base])
    await this.#output("update-ref", this.#journal, first, "0".repeat(base.length))
  }

  async read() {
    await this.#output("check-ref-format", this.#branch)
    const revision = oid.parse(await this.#output("rev-parse", "--verify", this.#journal))
    const state = stateSchema.parse(JSON.parse(await this.#output("show", "-s", "--format=%B", revision)))
    if (JSON.stringify(state.policy) !== JSON.stringify(this.#policy)) throw new Error("The destination policy changed.")
    return { ...state, revision }
  }

  // Each journal commit retains new input objects, including candidates whose publication is uncertain.
  async #record(state: State, parents: string[]) {
    const tree = await this.#output("rev-parse", `${parents[0]}^{tree}`)
    const result = await this.#git.run({
      cwd: this.#root, args: ["commit-tree", tree, ...parents.flatMap(parent => ["-p", parent])],
      input: JSON.stringify(stateSchema.parse(state)),
    })
    return oid.parse(result.stdout.toString().trim())
  }

  async #save(state: State & { revision: string }, pins: string[] = []) {
    const next = await this.#record(state, [state.revision, ...pins])
    try {
      await this.#output("update-ref", this.#journal, next, state.revision)
      return true
    } catch (error) {
      // Only a competing revision permits another attempt. A lost answer is not a refusal.
      const current = await this.read()
      if (current.revision === state.revision) throw error
      return false
    }
  }

  async submit(input: Change) {
    const change = changeSchema.parse(input)
    if (this.#policy.mode === "github" && !change.pull) throw new Error("Missing pull request.")
    if (await this.#output("cat-file", "-t", change.head) !== "commit") throw new Error("Expected a commit.")
    for (;;) {
      const state = await this.read()
      const existing = state.changes.find(row => row.id === change.id)
      if (existing) {
        if (JSON.stringify(changeSchema.parse(existing)) !== JSON.stringify(change)) throw new Error("Change identity reused.")
        return
      }
      if (state.changes.some(row => row.head === change.head)) throw new Error("Head already submitted.")
      if (state.turn?.phase === "dispatch" && this.#policy.mode === "direct") throw new Error("Publication is pending. Reconcile it before submitting.")
      state.changes.push({ ...change, status: "queued" })
      if (await this.#save(state, [change.head])) return
    }
  }

  /** An explicit takeover fences only testing. A dispatch cannot expire. */
  async recover(owner: string) {
    const state = await this.read()
    if (state.turn?.owner !== owner || state.turn.phase !== "testing") return false
    delete state.turn
    return this.#save(state)
  }

  async #finish(turn: Turn, status: State["changes"][number]["status"], commit?: string, attempts: Attempt[] = []) {
    for (;;) {
      const state = await this.read()
      if (state.turn?.owner !== turn.owner || state.turn.phase !== turn.phase) return "fenced"
      for (const row of state.changes) {
        if (turn.ids.includes(row.id)) {
          row.status = status
          row.commit = commit
        }
      }
      delete state.turn
      state.attempts.push(...attempts)
      if (await this.#save(state, attempts.flatMap(attempt => attempt.candidate ? [attempt.candidate] : []))) return status
    }
  }

  async #test(turn: Turn, rows: Change[], worker: IntegrationWorker, attempts: Attempt[]): Promise<string | undefined> {
    const test = { batch: turn.batch, base: turn.base, ids: rows.map(row => row.id) }
    let tip = turn.base
    for (const row of rows) {
      const merge = await this.#git.run({ cwd: this.#root, args: ["merge-tree", "--write-tree", tip, row.head], codes: [0, 1] })
      if (merge.code === 1) {
        attempts.push({ ...test, result: "conflict" })
        return undefined
      }
      const tree = oid.parse(merge.stdout.toString().trim())
      tip = oid.parse(await this.#output("commit-tree", tree, "-p", tip, "-p", row.head, "-m", "Integrate tested change"))
    }
    const result = await worker.test(tip, structuredClone(rows))
    attempts.push({ ...test, result, candidate: tip })
    return result === "pass" ? tip : undefined
  }

  async #reconcile(turn: Turn, rows: Change[], worker: IntegrationWorker) {
    if (this.#policy.repository) {
      const merged = await worker.github?.merged(rows[0], this.#policy.repository, this.#branch.slice("refs/heads/".length))
      return merged ? this.#finish(turn, "landed", oid.parse(merged)) : turn.phase === "platform" ? "platform" : "uncertain"
    }
    const base = await this.#base()
    if (!turn.candidate || await this.#output("merge-base", base, turn.candidate) !== turn.candidate) return "uncertain"
    return this.#finish(turn, "landed", turn.candidate)
  }

  async #blocked(rows: Change[], base: string, worker: IntegrationWorker) {
    for (const row of rows) {
      const decision = await worker.authorize(structuredClone(row), base)
      if (!decision.allowed || (this.#policy.review && !decision.approved)) return row.id
    }
    return undefined
  }

  async run(worker: IntegrationWorker): Promise<string> {
    const state = await this.read()
    if (state.turn) {
      const turn = state.turn
      if (turn.phase === "testing") return "busy"
      return this.#reconcile(turn, state.changes.filter(row => turn.ids.includes(row.id)), worker)
    }
    const base = await this.#base()
    const done = new Set(state.changes.filter(row => row.status === "landed").map(row => row.id))
    const rows: Change[] = []
    for (const row of state.changes) {
      if (row.status !== "queued" || !row.dependencies.every(id => done.has(id))) continue
      if (row.core && rows.length) break
      rows.push(changeSchema.parse(row))
      if (row.core || rows.length === this.#policy.batch || this.#policy.mode === "github") break
    }
    if (!rows.length) return state.changes.some(row => row.status === "queued") ? "waiting" : "idle"
    if (this.#policy.mode === "github" && !worker.github) throw new Error("No platform queue.")
    const turn: Turn = { owner: randomUUID(), batch: randomUUID(), base, ids: rows.map(row => row.id), phase: "testing" }
    state.turn = turn
    if (!await this.#save(state)) return "busy"
    try {
      const denied = await this.#blocked(rows, base, worker)
      if (denied) return await this.#finish({ ...turn, ids: [denied] }, "blocked")
      const attempts: Attempt[] = []
      if (this.#policy.mode === "direct") {
        const candidate = await this.#test(turn, rows, worker, attempts)
        if (!candidate) {
          const failed: string[] = []
          if (rows.length > 1) {
            for (const row of rows) if (!await this.#test(turn, [row], worker, attempts)) failed.push(row.id)
          }
          if (await this.#base() !== base) return await this.#finish(turn, "queued", undefined, attempts)
          if (failed.length) return await this.#finish({ ...turn, ids: failed }, "failed", undefined, attempts)
          return await this.#finish(turn, rows.length === 1 ? "failed" : "interaction", undefined, attempts)
        }
        turn.candidate = candidate
      }
      const revoked = await this.#blocked(rows, base, worker)
      if (revoked) return await this.#finish({ ...turn, ids: [revoked] }, "blocked", undefined, attempts)
      if (await this.#base() !== base) return await this.#finish(turn, "queued", undefined, attempts)
      return await this.#dispatch(turn, rows, worker, attempts)
    } catch (error) {
      await this.recover(turn.owner)
      throw error
    }
  }

  async #dispatch(turn: Turn, rows: Change[], worker: IntegrationWorker, attempts: Attempt[]) {
    const candidate = turn.candidate
    const dispatch: Turn = { ...turn, phase: "dispatch" }
    for (;;) {
      const state = await this.read()
      if (state.turn?.owner !== turn.owner || state.turn.phase !== "testing") return "fenced"
      state.attempts.push(...attempts)
      state.turn = dispatch
      if (await this.#save(state, candidate ? [candidate] : [])) break
    }
    if (!candidate) {
      if (!worker.github || !this.#policy.repository) throw new Error("No platform queue.")
      await worker.github.enqueue(rows[0], this.#policy.repository, this.#branch.slice("refs/heads/".length), this.#policy.review)
      const current = await this.read()
      if (current.turn?.owner !== turn.owner) return "fenced"
      current.turn.phase = "platform"
      return await this.#save(current) ? "platform" : "uncertain"
    }
    const pending = await this.read()
    if (pending.turn?.owner !== turn.owner) return "fenced"
    for (const row of pending.changes) {
      if (turn.ids.includes(row.id)) {
        row.status = "landed"
        row.commit = candidate
      }
    }
    delete pending.turn
    const next = await this.#record(pending, [pending.revision])
    try {
      const result = await this.#git.run({
        cwd: this.#root,
        args: ["push", "--porcelain", "--atomic", `--force-with-lease=${this.#branch}:${turn.base}`,
          `--force-with-lease=${this.#journal}:${pending.revision}`, ".", `${candidate}:${this.#branch}`, `${next}:${this.#journal}`],
        codes: [0, 1],
      })
      if (result.code === 0) return "landed"
      // A rejected ref in an atomic push proves that neither ref advanced.
      if (result.stdout.toString().split("\n").some(line => line.startsWith("!\t"))) {
        return await this.#finish(dispatch, await this.#base() === turn.base ? "blocked" : "queued")
      }
      return "uncertain"
    } catch {
      return "uncertain"
    }
  }
}
