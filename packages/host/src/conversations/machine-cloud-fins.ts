import { type CloudFinAnswer, CloudFinAnswerSchema, type CloudFinPlace, type CloudFinPlaced, CloudFinPlacedSchema, type CloudFinStart, type CloudFinStatus, CloudFinStatusSchema, machineCloudFinsPath } from "@mako/protocol/cloud-fins"
import type { z } from "zod"
import { hostLog } from "../base/host-log.js"
import { type CloudHarnesses, CloudHarnessesSchema } from "../contracts/cloud-harnesses.js"
import { callAccount, readAnswer } from "./apex-cloud.js"
import type { NoticeLink } from "./notice-post.js"

/** How long a reading of the account's cloud Fin limits stands before the next look reads them again. */
const LIMITS_FRESH_MS = 30_000

/**
 * A cloud machine's Fins in the cloud, each on a machine of its own, through the account on the machine's credential
 * (`machineCloudFinsPath`), as a device's go through the account it's signed in to: the same reserve, start and cancel,
 * and the account's limits held as a device holds them (`held`), read again once they're old or a start changed them.
 * Whether the account starts one is its own word (its plan, a key that doesn't allow the cloud, a cloud that keeps
 * them closed), said in each answer.
 */
export class MachineCloudFins {
  readonly #link: () => NoticeLink | null
  readonly #fetch: typeof fetch
  readonly #now: () => number
  #limits: { status: CloudFinStatus; at: number } | undefined
  #reading: Promise<void> | undefined

  constructor(link: () => NoticeLink | null, options: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.#link = link
    this.#fetch = options.fetch ?? fetch
    this.#now = options.now ?? Date.now
  }

  /** The account's limits as last read; a reading older than `LIMITS_FRESH_MS` is read again behind it. */
  held(): CloudFinStatus | undefined {
    if (!this.#limits || this.#now() - this.#limits.at > LIMITS_FRESH_MS) void this.read()
    return this.#limits?.status
  }

  /** The account's limits read now; a failed read keeps the last. */
  read(): Promise<void> {
    this.#reading ??= (async () => {
      const called = await callAccount(this.#link, machineCloudFinsPath, "GET", undefined, this.#fetch)
      const status = "failed" in called || called.status !== 200 ? undefined : readAnswer(CloudFinStatusSchema, called.text)
      if (status) this.#limits = { status, at: this.#now() }
      else hostLog("agents", "the account's cloud Fin limits weren't read on this machine", { why: "failed" in called ? called.failed : `HTTP ${called.status}` })
    })().finally(() => (this.#reading = undefined))
    return this.#reading
  }

  async cloudHarnesses(): Promise<CloudHarnesses | null> {
    const called = await callAccount(this.#link, (machine) => `${machineCloudFinsPath(machine)}/harnesses`, "GET", undefined, this.#fetch)
    if ("failed" in called) throw new Error(`the account's cloud harnesses weren't read: ${called.failed}`)
    if (called.status === 404) return null
    const harnesses = readAnswer(CloudHarnessesSchema, called.text)
    if (!harnesses) throw new Error(`the account's cloud harnesses weren't read (HTTP ${called.status})`)
    return harnesses
  }

  reserveCloudFin(input: CloudFinStart): Promise<CloudFinAnswer> {
    return this.#post("reserve", input, CloudFinAnswerSchema)
  }

  startCloudFin(input: CloudFinPlace): Promise<CloudFinPlaced> {
    return this.#post("start", input, CloudFinPlacedSchema)
  }

  cancelCloudFin(input: CloudFinStart): Promise<CloudFinAnswer> {
    return this.#post("cancel", input, CloudFinAnswerSchema)
  }

  async #post<Answer>(step: "reserve" | "start" | "cancel", input: CloudFinStart | CloudFinPlace, schema: z.ZodType<Answer>): Promise<Answer> {
    const called = await callAccount(this.#link, (machine) => `${machineCloudFinsPath(machine)}/${step}`, "POST", JSON.stringify(input), this.#fetch)
    // What it holds changes with every step: the next look reads it again.
    this.#limits = undefined
    void this.read()
    if ("failed" in called) throw new Error(`the account didn't answer this machine's cloud Fin ${step}: ${called.failed}`)
    const answer = called.status === 200 ? readAnswer(schema, called.text) : undefined
    if (answer === undefined) throw new Error(`the account refused this machine's cloud Fin ${step} (HTTP ${called.status})${called.text ? `: ${called.text.slice(0, 300)}` : ""}`)
    return answer
  }
}
