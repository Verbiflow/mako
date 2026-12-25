import { mkdir, readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"

/**
 * An answer to another device's or cloud Thread's approval or question, as this host was sending it: what it called
 * (`channel`, `args`), as which operation (`operationId`, logged under `correlationId`), to which runtime or cloud
 * Thread (`owner`), for which account and device. `key` is what `HeldAnswers` names it by.
 */
const KeptAnswerSchema = z.lazy(() => z.object({
  key: z.string(),
  owner: z.string(),
  account: z.string(),
  device: z.string(),
  conversationId: z.string(),
  channel: z.string(),
  args: z.array(z.unknown()),
  correlationId: z.string(),
  operationId: z.string(),
}))

export type KeptAnswer = z.infer<typeof KeptAnswerSchema>

const KeptFileSchema = z.lazy(() => z.object({ version: z.literal(1), answers: z.array(KeptAnswerSchema) }))

type KeptLog = (message: string, fields: Record<string, string | number>) => void

/**
 * The answers this host is sending, kept on disk from the first try until the owner settles each, so a host that
 * stops (the person quits Mako, it updates, or it crashes) sends them again as it starts, under the same operation id.
 * The owner settles an answer by its own id (an approval keeps one answer by its digest, a question's answer goes as
 * that question's request), so one sent again after a restart is taken once, or refused when what it answered is gone.
 * Before, a held answer lived only in the host's memory: an answer waiting hours for an asleep device went with the
 * host, and the card asked again on the device that gave it as though the person never had.
 *
 * A message needs none of this: the desk's outbox keeps it and follows it by its receipt after a restart.
 *
 * Every change rewrites the whole file, in the order the changes were made. It holds a few hundred bytes for each
 * answer on its way, and nothing once none is, so it's never worth a database.
 */
export class KeptAnswers {
  readonly #file: string
  readonly #log: KeptLog
  readonly #kept = new Map<string, KeptAnswer>()
  /** What the file held as this host started, read once. */
  readonly #loaded: Promise<KeptAnswer[]>
  #writing: Promise<void>

  constructor(file: string, log: KeptLog) {
    this.#file = file
    this.#log = log
    this.#loaded = this.#read()
    this.#writing = this.#loaded.then((answers) => {
      for (const answer of answers) this.#kept.set(answer.key, answer)
    })
  }

  /** What a host that stopped was still sending. */
  left(): Promise<KeptAnswer[]> {
    return this.#loaded
  }

  /** Settles once every change made so far is on disk (or failed, which was logged). */
  written(): Promise<void> {
    return this.#writing
  }

  /** `answer` is on its way: kept until `forget`. The send doesn't wait for the write, as the owner dedupes a repeat. */
  keep(answer: KeptAnswer): Promise<void> {
    return this.#change(() => {
      const kept = this.#kept.get(answer.key)
      if (kept && JSON.stringify(kept) === JSON.stringify(answer)) return false
      this.#kept.set(answer.key, answer)
      return true
    })
  }

  /** The answer `key` was settled, taken back or let go: it isn't sent again. */
  forget(key: string): Promise<void> {
    return this.#change(() => this.#kept.delete(key))
  }

  /** Each change after the one before it, so the file never goes back to an older list; written only when it changed. */
  #change(change: () => boolean): Promise<void> {
    const next = this.#writing.then(async () => {
      if (!change()) return
      await mkdir(dirname(this.#file), { recursive: true })
      await writeFileAtomically(this.#file, JSON.stringify({ version: 1, answers: [...this.#kept.values()] }), { mode: 0o600, durable: true })
    })
    this.#writing = next.catch(() => {
      this.#log("the answers on their way couldn't be kept on disk; they'd go with this host if it stopped", { stage: "save", outcome: "failed" })
    })
    return this.#writing
  }

  async #read(): Promise<KeptAnswer[]> {
    const text = await readFile(this.#file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") this.#log("the answers kept on disk couldn't be read", { stage: "restore", outcome: "failed" })
      return undefined
    })
    if (text === undefined) return []
    try {
      return KeptFileSchema.parse(JSON.parse(text)).answers
    } catch {
      this.#log("the answers kept on disk were unreadable, so none is sent again", { stage: "restore", outcome: "failed" })
      return []
    }
  }
}
