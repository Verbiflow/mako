import { mkdir, readFile, stat } from "node:fs/promises"
import { dirname } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { HELD_ON_LOSS } from "./held-answers.js"

/**
 * An answer to another device's or cloud Thread's approval or question, as this host was sending it: what it called
 * (`channel`, one held on loss, and `args`), as which operation (`operationId`, logged under `correlationId`), to which
 * runtime or cloud Thread (`owner`), for which account and device, and for a Fin, where it's opened from (`fin`: its
 * parent's conversation and its own Thread). What `HeldAnswers` names it by is made from these (`answerKey`), so the
 * person's words are kept once.
 */
const KeptAnswerSchema = z.lazy(() => z.object({
  owner: z.string(),
  account: z.string(),
  device: z.string(),
  conversationId: z.string(),
  channel: z.enum(HELD_ON_LOSS),
  args: z.array(z.unknown()),
  correlationId: z.string(),
  operationId: z.string(),
  fin: z.object({ parent: z.string(), thread: z.string() }).optional(),
}))

export type KeptAnswer = z.infer<typeof KeptAnswerSchema>

/** What `HeldAnswers` names an answer by: what it sends, and to whom, so the same answer given again joins the first. */
export function answerKey(owner: string, channel: string, args: readonly unknown[]): string {
  return JSON.stringify([owner, channel, args])
}

/**
 * At most this much is kept on disk: an answer that would take the file past it goes unkept, and with this host if it
 * stops. A question's answers and an approval's feedback are the person's own words, with no length of their own.
 */
export const KEPT_BYTES = 1024 * 1024

/** What the file holds besides its answers, in bytes: `{"version":1,"answers":[]}`, and a comma between each two. */
const FILE_BYTES = 26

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
 * answer on its way, and nothing once none is, so it's never worth a database; it never holds more than `KEPT_BYTES`.
 */
export class KeptAnswers {
  readonly #file: string
  readonly #log: KeptLog
  /** By `answerKey`, each with its size as written, in UTF-8 bytes. */
  readonly #kept = new Map<string, { answer: KeptAnswer; bytes: number }>()
  /** What the file held as this host started, read once. */
  readonly #loaded: Promise<KeptAnswer[]>
  #writing: Promise<void>

  constructor(file: string, log: KeptLog) {
    this.#file = file
    this.#log = log
    this.#loaded = this.#read()
    this.#writing = this.#loaded.then((answers) => {
      for (const answer of answers) this.#kept.set(keyOf(answer), { answer, bytes: Buffer.byteLength(JSON.stringify(answer)) })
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

  /**
   * `answer` is on its way: kept until `forget`, unless the file would grow past `KEPT_BYTES`. The send doesn't wait
   * for the write, as the owner dedupes a repeat.
   */
  keep(answer: KeptAnswer): Promise<void> {
    return this.#change(() => {
      const key = keyOf(answer)
      const text = JSON.stringify(answer)
      const kept = this.#kept.get(key)
      if (kept && JSON.stringify(kept.answer) === text) return false
      // Counted as the file is written, in UTF-8: the person's words may take up to four bytes a character.
      const bytes = Buffer.byteLength(text)
      let file = FILE_BYTES + bytes
      for (const [other, { bytes: size }] of this.#kept) if (other !== key) file += size + 1
      if (file > KEPT_BYTES) {
        this.#log("an answer on its way is too large to keep on disk; it'd go with this host if it stopped", { stage: "save", outcome: "skipped", bytes })
        return false
      }
      this.#kept.set(key, { answer, bytes })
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
      await writeFileAtomically(this.#file, JSON.stringify({ version: 1, answers: [...this.#kept.values()].map(({ answer }) => answer) }), { mode: 0o600, durable: true })
    })
    this.#writing = next.catch(() => {
      this.#log("the answers on their way couldn't be kept on disk; they'd go with this host if it stopped", { stage: "save", outcome: "failed" })
    })
    return this.#writing
  }

  async #read(): Promise<KeptAnswer[]> {
    const unread = (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") this.#log("the answers kept on disk couldn't be read", { stage: "restore", outcome: "failed" })
      return undefined
    }
    const size = await stat(this.#file).then((file) => file.size, unread)
    if (size === undefined) return []
    // This host never writes more, so a larger file isn't one it kept, and isn't read at all.
    if (size > KEPT_BYTES) {
      this.#log("the answers kept on disk are more than this host keeps, so none is sent again", { stage: "restore", outcome: "failed", bytes: size })
      return []
    }
    const text = await readFile(this.#file, "utf8").catch(unread)
    if (text === undefined) return []
    try {
      return KeptFileSchema.parse(JSON.parse(text)).answers
    } catch {
      this.#log("the answers kept on disk were unreadable, so none is sent again", { stage: "restore", outcome: "failed" })
      return []
    }
  }
}

function keyOf(answer: KeptAnswer): string {
  return answerKey(answer.owner, answer.channel, answer.args)
}
