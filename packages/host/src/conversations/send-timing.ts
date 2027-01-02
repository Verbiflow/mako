import { hostLog } from "../base/host-log.js"

type InstructionStage = "notices" | "projectMail" | "projectFiles" | "skills"

type InstructionEnd = "" | "Failed" | "Timeout" | "Stopped"
type InstructionGroup = "noticeGroup" | "instructionSources"
type InstructionField = `${InstructionStage}${InstructionEnd}Ms` | `${InstructionGroup}Ms`

function elapsed(start: number): number {
  return Math.min(2_147_483_647, Math.max(0, Math.round(performance.now() - start)))
}

/** The two pairs of concurrent waits in a note. Observe each promise without replacing it or waiting for a sibling
 * after the pair has failed. A late settlement can't change what the send says or hold the send itself. */
export class InstructionTiming {
  readonly fields: Partial<Record<InstructionField, number>> = {}
  private readonly pending = new Map<InstructionStage, number>()
  private began?: number

  watch<T>(stage: InstructionStage, work: () => Promise<T>): Promise<T> {
    const start = performance.now()
    this.began ??= start
    this.pending.set(stage, start)
    try {
      const result = work()
      void result.then(() => this.end(stage, ""), () => this.end(stage, "Failed"))
      return result
    } catch (error) {
      this.end(stage, "Failed")
      throw error
    }
  }

  private end(stage: InstructionStage, reason: InstructionEnd): void {
    const start = this.pending.get(stage)
    if (start === undefined) return
    this.pending.delete(stage)
    this.fields[`${stage}${reason}Ms`] = elapsed(start)
  }

  timeout(): void {
    for (const stage of this.pending.keys()) this.end(stage, "Timeout")
  }

  finish(group: InstructionGroup): void {
    for (const stage of this.pending.keys()) this.end(stage, "Stopped")
    if (this.began !== undefined) this.fields[`${group}Ms`] = elapsed(this.began)
    this.began = undefined
  }
}

/** Where a message stood when its send ended: the harness said it took it, its driver handed it over, or neither. */
type SendOutcome = "accepted" | "submitted" | "unsent"

/**
 * One host log line per message sent, so a slow send is read from the logs with nobody measuring: from its admission
 * (`admittedAt`) to leaving the queue (`queuedMs`: a turn ahead, a wake, a gate of `drain`), then from leaving it
 * (`dispatching`), until the workspace was known to be checkpointable (`checkpointMs`), each wait on the way (`<name>Ms`),
 * until its driver handed the prompt over (`submittedMs`) and until the harness said it took it (`acceptedMs`).
 */
export class SendTiming {
  readonly instructions = new InstructionTiming()
  private readonly dispatchedAt = Date.now()
  private readonly fields: { conversation: string; request: string; harness: string; admittedAt?: number }
  private readonly waits: Record<string, number> = {}
  private gateAt?: number
  private submittedAt?: number
  private acceptedAt?: number
  private said = false

  constructor(fields: { conversation: string; request: string; harness: string; admittedAt?: number }) {
    this.fields = fields
  }

  /** The workspace is known to be checkpointable and the prompt is put together now. */
  gate(): void {
    this.gateAt ??= Date.now()
  }

  /** `work`, timed as the wait `name`, said as `<name>Ms`. */
  async wait<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    const began = Date.now()
    try {
      return await work()
    } finally {
      this.waits[name] = (this.waits[name] ?? 0) + Date.now() - began
    }
  }

  /** What its driver said of the send (`PromptDeliveryEvidence`). */
  delivery(evidence: string): void {
    if (evidence === "submitted") this.submittedAt ??= Date.now()
    if (evidence === "accepted") this.acceptedAt ??= Date.now()
  }

  /** The send ended, sent or not: said once. */
  done(): void {
    if (this.said) return
    this.said = true
    const since = (at: number | undefined) => (at === undefined ? null : at - this.dispatchedAt)
    const outcome: SendOutcome = this.acceptedAt !== undefined ? "accepted" : this.submittedAt !== undefined ? "submitted" : "unsent"
    const { admittedAt, ...fields } = this.fields
    hostLog("live", "a message's send ended", {
      ...fields,
      outcome,
      queuedMs: admittedAt === undefined ? null : this.dispatchedAt - admittedAt,
      checkpointMs: since(this.gateAt),
      ...Object.fromEntries(Object.entries(this.waits).map(([name, ms]) => [`${name}Ms`, ms])),
      ...this.instructions.fields,
      submittedMs: since(this.submittedAt),
      acceptedMs: since(this.acceptedAt),
    })
  }
}
