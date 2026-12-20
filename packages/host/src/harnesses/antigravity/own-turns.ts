import { z } from "zod"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { AGY_CANCELED, AGY_STEP, agyExecutionId, agyOwnMessage, agyStepError, agyStepFailedWith, agyStoredCalls, type ProviderTurnCause } from "@mako/sessions"
import type { TokenCounts } from "../../contracts/providers-acp.js"
import type { AcpProviderTurnObserver, AcpStoredTurnEnd, AcpStoredTurns } from "../acp-source.js"
import { agyStepFailure } from "./store-steps.js"

/**
 * The turns agy starts itself, read from its store. agy 1.5.22 runs its model by itself on a message it gives it (a
 * system step, 101): a standing `schedule` firing, a timer, a background task or subagent finishing after the turn
 * that started it, and the notice that its background tasks were stopped when a conversation opens after agy died
 * mid-turn (`antigravityResume`). It says nothing of that run over ACP but its output, and nothing of its end, and its
 * prompt reply's spend is all ACP counts. Checked 2026-12-02 against a scripted Gemini endpoint in a scratch home
 * (`scripts/prove-antigravity-own-turns-live.ts`):
 * - Every step of a run carries the run's execution id (metadata 12). A prompt's run opens on the prompt's own step
 *   (14); one agy starts itself opens on its message (101). So a run whose first step is a message is agy's own.
 * - agy writes a run's execution row (`executor_metadata`, its id in 9, its last step in 3) as the run ends, in the
 *   write that holds its last steps: the end. The summary row's status says nothing reliable meanwhile (it read idle
 *   throughout a run, and flaps after a restart).
 * - agy writes the message before it calls the model for a schedule's firing, ahead of any output; after a
 *   `session/load` it wrote the run's steps only as the run ended, 10 ms after its first output. So output that comes
 *   while no turn runs waits, at most `CAUSE_WAIT_MS`, for the store to show the run it belongs to.
 * - Its steps' metadata keep each model call's usage, which saved history reads the same way: the run's spend.
 */
export function antigravityOwnTurns(options: AgyOwnTurnsOptions = {}): AcpProviderTurnObserver {
  return { cause: () => undefined, ended: () => undefined, stored: new AgyOwnTurns(options) }
}

/** What a test shortens. */
export interface AgyOwnTurnsOptions {
  /** How long output with no turn running waits for agy to write the run it came from. */
  causeWaitMs?: number
}

const StepRow = z.lazy(() => z.object({ idx: z.number(), step_type: z.number(), metadata: z.instanceof(Uint8Array).nullable() }))
const Payload = z.lazy(() => z.object({ step_payload: z.instanceof(Uint8Array).nullable() }))
const ExecutorRow = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
const LastStep = z.lazy(() => z.object({ idx: z.number().nullable() }))

/** How long output with no turn running waits for agy to write the run it came from. */
const CAUSE_WAIT_MS = 5_000
/** How often the store is read while output waits for its run, and while a run of agy's own runs. */
const READ_MS = 50
const END_READ_MS = 250
const SPENT = ["input", "output", "cacheRead", "cacheWrite", "reasoning"] as const

interface Run {
  /** The first step of the run this observer saw. */
  first: number
  /** A run agy started itself: the message that opened it. */
  own?: ProviderTurnCause
}

class AgyOwnTurns implements AcpStoredTurns {
  private readonly options: AgyOwnTurnsOptions
  private locate: () => string | undefined = () => undefined
  /** The last step read: what's after it is new. */
  private mark = -1
  /** Each run seen, by execution id, with how it opened. */
  private readonly runs = new Map<string, Run>()
  /** The run of agy's own the last cause opened, until its end is read. */
  private current: string | undefined
  /** The store as it stood when output last waited for a run and found none: no new reading, no new wait. */
  private unexplained: string | undefined

  constructor(options: AgyOwnTurnsOptions) {
    this.options = options
  }

  opened(locate: () => string | undefined): void {
    this.locate = locate
    const last = this.read((database) => LastStep.parse(database.prepare("SELECT MAX(idx) AS idx FROM steps").get()).idx)
    this.mark = last ?? -1
    // The run the last step was written in, which a prompt may still be writing: anything else after it is new.
    const step = last === null || last === undefined ? undefined : this.read((database) => StepRow.parse(database.prepare("SELECT idx, step_type, metadata FROM steps WHERE idx = ?").get(last)))
    const execution = step?.metadata ? agyExecutionId(step.metadata) : undefined
    if (execution && step) this.runs.set(execution, { first: step.idx })
  }

  async unannounced(): Promise<ProviderTurnCause | undefined> {
    const until = Date.now() + (this.options.causeWaitMs ?? CAUSE_WAIT_MS)
    for (;;) {
      const found = this.newRuns()
      if (found) return found
      const standing = this.standing()
      if (standing === this.unexplained || Date.now() >= until) {
        this.unexplained = standing
        return undefined
      }
      await new Promise((resolve) => setTimeout(resolve, READ_MS))
    }
  }

  watch(ended: (end: AcpStoredTurnEnd) => void): () => void {
    const execution = this.current
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const look = () => {
      timer = undefined
      if (stopped || !execution) return
      const end = this.endOf(execution)
      if (end) {
        stopped = true
        if (this.current === execution) this.current = undefined
        ended(end)
        return
      }
      timer = setTimeout(look, END_READ_MS)
      timer.unref()
    }
    look()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }

  /** The cause of the first run of agy's own the store shows that no cause has named yet, reading every step it hasn't. */
  private newRuns(): ProviderTurnCause | undefined {
    const rows = this.read((database) => StepRow.array().parse(database.prepare("SELECT idx, step_type, metadata FROM steps WHERE idx > ? ORDER BY idx").all(this.mark))) ?? []
    let found: ProviderTurnCause | undefined
    for (const row of rows) {
      this.mark = Math.max(this.mark, row.idx)
      const execution = row.metadata ? agyExecutionId(row.metadata) : undefined
      if (!execution || this.runs.has(execution)) continue
      const run: Run = { first: row.idx }
      this.runs.set(execution, run)
      if (row.step_type !== AGY_STEP.systemMessage) continue
      const payload = this.read((database) => Payload.parse(database.prepare("SELECT step_payload FROM steps WHERE idx = ?").get(row.idx)).step_payload)
      run.own = agyOwnMessage(payload ?? null)?.turn ?? { reason: "Antigravity ran its model on its own", cause: { kind: "task", outcome: "finished" } }
      if (!found) {
        found = run.own
        this.current = execution
      }
    }
    if (this.runs.size > 512) this.runs.delete(this.runs.keys().next().value!)
    return found
  }

  /** The run's end, once its execution row is written: how it ended and what its model calls spent. */
  private endOf(execution: string): AcpStoredTurnEnd | undefined {
    const done = this.read((database) => ExecutorRow.array().parse(database.prepare("SELECT data FROM executor_metadata").all())
      .some(({ data }) => executionOf(data) === execution))
    if (!done) return undefined
    const first = this.runs.get(execution)?.first ?? 0
    const steps = this.read((database) => StepRow.array().parse(database.prepare("SELECT idx, step_type, metadata FROM steps WHERE idx >= ? ORDER BY idx").all(first)))
    if (!steps) return undefined
    const own = steps.filter((step) => step.metadata && agyExecutionId(step.metadata) === execution)
    const spent: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
    const seen = new Set<string>()
    for (const step of own) for (const { ids, tokens } of step.metadata ? agyStoredCalls(step.metadata, "step") : []) {
      if (ids[0] && seen.has(ids[0])) continue
      if (ids[0]) seen.add(ids[0])
      for (const field of SPENT) spent[field] = (spent[field] ?? 0) + (tokens[field] ?? 0)
    }
    const last = own.at(-1)
    const payload = last?.step_type === AGY_STEP.errorMessage || last?.step_type === AGY_STEP.plannerResponse
      ? this.read((database) => Payload.parse(database.prepare("SELECT step_payload FROM steps WHERE idx = ?").get(last.idx)).step_payload) ?? null
      : undefined
    // A cancel (Stop) ends the run on a failed attempt of its model request, `context canceled by user`: an error step
    // after the reply, or from agy 1.5.32 the reply itself, failed with those words.
    const interrupted = payload !== undefined && [agyStepError(payload), agyStepFailedWith(payload)].some((words) => words?.includes(AGY_CANCELED))
    const failure = payload !== undefined && last?.step_type === AGY_STEP.errorMessage && !interrupted ? agyStepFailure(payload) : undefined
    return { interrupted, ...failure && { failure }, spent: SPENT.some((field) => spent[field]) ? [spent] : [] }
  }

  /** What the store holds now, enough to tell whether a write came since: its last step and its count of runs ended. */
  private standing(): string {
    return this.read((database) => JSON.stringify([
      LastStep.parse(database.prepare("SELECT MAX(idx) AS idx FROM steps").get()).idx,
      database.prepare("SELECT COUNT(*) AS count FROM executor_metadata").get(),
    ])) ?? ""
  }

  private read<T>(query: (database: ReturnType<typeof openReadOnly>["database"]) => T): T | undefined {
    const path = this.locate()
    if (!path) return undefined
    try {
      const { database } = openReadOnly(path, { timeout: 150 })
      try { return query(database) } finally { database.close() }
    } catch {
      // A store agy is writing reads next time.
      return undefined
    }
  }
}


/** An execution row's id (9). */
function executionOf(data: Uint8Array): string | undefined {
  return agyExecutionId(data, 9)
}
