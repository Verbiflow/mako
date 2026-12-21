import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { MoveOutcomeSchema } from "./worktree-move.js"

/*
 * A receipt says what a conversation's worktree start made, and what moving its source checkout's changes there did:
 * one file per conversation under `<worktrees root>/receipts`, saved `creating` before anything is made and `ready`
 * once the checkout is whole.
 */

/** Built once: every list checks every receipt's name, and building a schema costs more than using one. */
export const ConversationIdSchema = z.string().uuid()

export const ReceiptSchema = z.lazy(() => z.object({
  conversation: ConversationIdSchema,
  /** The folder the Thread was started from, resolved. */
  source: z.string(),
  repoRoot: z.string(),
  path: z.string(),
  cwd: z.string(),
  branch: z.string(),
  base: z.string(),
  state: z.enum(["creating", "ready"]),
  copied: z.number().optional(),
  tookMs: z.number().optional(),
  /** Taken from a checkout made ahead of time. */
  spare: z.boolean().optional(),
  /**
   * What moving the source checkout's uncommitted changes here did, so a
   * repeated request answers the same: the move's id, whose plan stays while
   * what stayed can still be brought, and what came and stayed. `stash` is a
   * move by an earlier version that left its changes in a stash.
   */
  moved: z.union([z.object({ files: z.number(), id: z.string().uuid().optional(), outcome: MoveOutcomeSchema.optional() }), z.object({ stash: z.string() })]).optional(),
  /**
   * Written before a move plans anything, so a start cut short finds it: its
   * saved plan finishes or undoes it, and with no plan nothing was written.
   * `stash` is an earlier version's move through a stash.
   */
  moving: z.union([z.object({ id: z.string().uuid() }), z.object({ stash: z.string(), files: z.number() })]).optional(),
  /** Why a move left the Thread's changes in its source checkout, until one brings them (`WorktreeChangeMoves.finishMove`). */
  unmoved: z.string().optional(),
  /** What the person changed in the worktree since its agent last heard, in sentences its next turn opens with. */
  untold: z.array(z.string()).optional(),
  /** The branch existed before the Thread: it works on it, and nothing Mako does deletes it. */
  adopted: z.literal(true).optional(),
  /** Where a new branch started, as a person reads it: `main`, `origin/main`, a short commit. */
  from: z.string().optional(),
  /**
   * Made from a commit its start or move named (`WorktreeFrom` "from"), not the commit its source checkout is on: a
   * move into it carries none of that checkout's changes, which were made on another commit (`wantBranch`).
   */
  based: z.literal(true).optional(),
  /**
   * A project folder holding several repositories, no repository itself:
   * `repoRoot` is the project folder, `path` the folder mirroring it, and
   * each repository has its worktree here, at the same place inside, on
   * `branch`. `base` and `from` are each repository's own.
   */
  members: z.array(z.object({
    repoRoot: z.string(),
    path: z.string(),
    base: z.string(),
    from: z.string(),
    /** The repository had the named branch before the Thread, as `adopted` says of a whole receipt. */
    adopted: z.literal(true).optional(),
  })).min(1).optional(),
}))
export type Receipt = z.infer<typeof ReceiptSchema>
/** One repository's worktree in a Thread's checkout. */
export type Member = { repoRoot: string; path: string; base: string; from?: string; adopted?: true }

/** The worktrees a receipt made: one, or one per repository of a project folder. */
export const membersOf = (receipt: Receipt): Member[] =>
  receipt.members ?? [{ repoRoot: receipt.repoRoot, path: receipt.path, base: receipt.base, from: receipt.from, ...(receipt.adopted && { adopted: true as const }) }]

/** The receipts on disk, each parsed once while its file stands unchanged. */
export class WorktreeReceipts {
  private readonly folder: string
  /** Each receipt as last parsed, by the file's modification time and size then (`get`). */
  private readonly parsed = new Map<string, { stamp: string; receipt: Receipt }>()

  constructor(root: string) {
    this.folder = join(root, "receipts")
  }

  async get(conversationId: string): Promise<Receipt | undefined> {
    if (!ConversationIdSchema.safeParse(conversationId).success) return undefined
    const file = this.file(conversationId)
    // Every list reads every receipt; one unchanged since it was parsed (another host may write one) is taken as read.
    const stamp = await stat(file).then(({ mtimeMs, size }) => `${mtimeMs}:${size}`, () => null)
    if (stamp === null) {
      this.parsed.delete(conversationId)
      return undefined
    }
    const known = this.parsed.get(conversationId)
    if (known?.stamp === stamp) return known.receipt
    const text = await readFile(file, "utf8").catch(() => null)
    if (text === null) return undefined
    const receipt = ReceiptSchema.parse(JSON.parse(text))
    this.parsed.set(conversationId, { stamp, receipt })
    return receipt
  }

  /** Their folder: a save or a drop, this host's or another's, renames or removes a file in it and so moves its stamp. */
  get place(): string {
    return this.folder
  }

  /** The receipts as last read, without looking at the disk. */
  read(): Receipt[] {
    return [...this.parsed.values()].map(({ receipt }) => receipt)
  }

  async save(receipt: Receipt): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.file(receipt.conversation), JSON.stringify(receipt), { mode: 0o600 })
  }

  async drop(conversationId: string): Promise<void> {
    await rm(this.file(conversationId), { force: true })
  }

  /** The conversations with a receipt file, by its name. */
  async ids(): Promise<string[]> {
    return (await readdir(this.folder).catch(() => []))
      .map((file) => file.endsWith(".json") ? file.slice(0, -5) : "")
      .filter((id) => ConversationIdSchema.safeParse(id).success)
  }

  /** Every receipt, with when its file was made and last saved. */
  async list(): Promise<{ id: string; receipt: Receipt; createdAt: number; savedAt: number }[]> {
    const found: { id: string; receipt: Receipt; createdAt: number; savedAt: number }[] = []
    for (const file of await readdir(this.folder).catch(() => [])) {
      const id = file.endsWith(".json") ? file.slice(0, -5) : ""
      const receipt = await this.get(id).catch(() => undefined)
      if (!receipt) continue
      const now = Date.now()
      const { createdAt, savedAt } = await stat(join(this.folder, file)).then(
        ({ birthtimeMs, mtimeMs }) => ({ createdAt: Math.round(birthtimeMs || mtimeMs), savedAt: Math.round(mtimeMs) }),
        () => ({ createdAt: now, savedAt: now }),
      )
      found.push({ id, receipt, createdAt, savedAt })
    }
    return found
  }

  private file(conversationId: string): string {
    return join(this.folder, `${conversationId}.json`)
  }
}
