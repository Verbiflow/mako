import { copyFile, readFile } from "node:fs/promises"
import { z } from "zod"
import { hostWarn } from "./host-log.js"
import { publishFile } from "./published-files.js"
import type { ProposalCore } from "../contracts/config-proposals.js"
import type { ProposalStore } from "./config-proposals.js"

/** Decided proposals kept for their rows, besides every pending one. */
const DECIDED_KEPT = 200

const FileSchema = z.lazy(() => z.object({ version: z.literal(1), proposals: z.array(z.unknown()) }))

/**
 * One kind's proposals in a file of its own (`<data root>/proposals/<kind>.json`), for each kind but automations, whose
 * proposals stay in their state file. Read once, record by record: one that doesn't read is passed over, the file
 * copied aside first.
 */
export class ProposalFile<P extends ProposalCore> implements ProposalStore<P> {
  readonly #path: string
  readonly #schema: z.ZodType<P>
  #proposals: P[] = []
  #read: Promise<void> | undefined
  #saving: Promise<void> = Promise.resolve()

  constructor(path: string, schema: z.ZodType<P>) {
    this.#path = path
    this.#schema = schema
  }

  /** Reads the file, once; every other call reads what's held. */
  load(): Promise<void> {
    this.#read ??= this.#load()
    return this.#read
  }

  async #load(): Promise<void> {
    const text = await readFile(this.#path, "utf8").catch(() => undefined)
    if (text === undefined) return
    let top: z.infer<typeof FileSchema> | undefined
    try {
      top = FileSchema.safeParse(JSON.parse(text)).data
    } catch {
      top = undefined
    }
    const read = (top?.proposals ?? []).flatMap((each) => this.#schema.safeParse(each).data ?? [])
    if (!top || read.length < top.proposals.length) {
      await copyFile(this.#path, `${this.#path}.unread-${Date.now()}`).catch(() => {})
      hostWarn("proposals", "proposals that didn't read were passed over", { file: this.#path, read: read.length })
    }
    this.#proposals = read
  }

  proposal(id: string): P | undefined {
    return this.#proposals.find((proposal) => proposal.id === id)
  }

  proposals(): readonly P[] {
    return this.#proposals
  }

  putProposal(given: P): void {
    const proposal = this.#schema.parse(given)
    const others = this.#proposals.filter((each) => each.id !== proposal.id)
    this.#proposals = [proposal, ...others.filter((each) => each.status === "pending"), ...others.filter((each) => each.status !== "pending").slice(0, DECIDED_KEPT)]
  }

  /** Writes what's held; resolves once this and every earlier change is on disk. */
  save(): Promise<void> {
    const text = JSON.stringify({ version: 1, proposals: this.#proposals })
    this.#saving = this.#saving.catch(() => {}).then(() => publishFile(this.#path, text, { mode: 0o600, dirMode: 0o700 }))
    return this.#saving
  }
}
