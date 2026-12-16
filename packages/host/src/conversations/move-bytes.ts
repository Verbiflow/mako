import { createHash } from "node:crypto"
import { join } from "node:path"
import { copyFile, mkdir, rm, statfs, stat, readdir } from "node:fs/promises"
import { z } from "zod"
import { MOVE_LIMIT_MESSAGE, MOVE_TEMP_BYTES, MOVE_RECORD_BASE, moveFolder, type RecordsLink } from "@mako/sessions/record-sync"
import type { Git } from "@mako/git"
import type { DesktopGitAccess } from "./placed-checkouts.js"
import type { JsonValue } from "../contracts/json.js"
import { ExecutionOwnerSchema } from "../contracts/thread-execution.js"
import { SessionIdSchema } from "../contracts/thread-identity.js"

const Commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const MoveBases = z.lazy(() => z.array(Commit.nullable()).min(1).max(32))
const History = z.lazy(() => z.object({
  commits: z.array(Commit).min(1).max(64),
  published: Commit.optional(),
}).strict())
type History = z.infer<typeof History>

/** Offer only ancestors of this checkout. Never ask the peer to enumerate its refs. */
export async function moveHistory(git: Git, cwd: string): Promise<History> {
  const commits = (await git.output(cwd, ["rev-list", "--first-parent", "--max-count=64", "HEAD"])).trim().split("\n")
  const ahead = await git.output(cwd, ["rev-list", "--first-parent", "--max-count=64", "--count", "HEAD", "--not", "--remotes=origin"])
  return History.parse({ commits, published: commits[Number(ahead)] })
}

/** A move can exclude only commits its receiver actually holds. Fetching a published base must
 * change neither the destination's branch nor its remote tracking refs. */
export async function moveBase(git: Git, folder: string, remote: string, history: History, access?: DesktopGitAccess) {
  const held = async () => {
    const result = await git.run({ cwd: folder, args: ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      input: history.commits.join("\n") + "\n", env: { GIT_NO_LAZY_FETCH: "1" }, timeoutMs: 20_000 })
    const lines = result.stdout.toString("utf8").split("\n")
    return history.commits.find((id, i) => lines[i] === id + " commit")
  }
  const local = await held()
  const commit = history.published
  if (!commit || !history.commits.includes(commit) || local && history.commits.indexOf(local) <= history.commits.indexOf(commit)) return local ?? null
  const fetched = await git.run({ cwd: folder, args: ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--", "origin", commit],
    env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 20_000 }).then(() => true, () => false)
  if (!fetched) await access?.read({ operation: "fetch", folder, remote, commit })
  return await held() ?? null
}

export const TransferScope = z.lazy(() => z.object({
  account: z.string().regex(/^[0-9a-f]{64}$/), sender: z.uuid(), receiver: z.uuid(),
  history: z.array(History).min(1).max(32),
  desktopRead: z.literal(true).optional(),
  project: z.string().regex(/^[0-9a-f]{64}$/),
  source: ExecutionOwnerSchema,
  generations: z.array(z.object({ id: SessionIdSchema, generation: z.number().int().nonnegative() }).strict()).min(1).max(256),
  sessions: z.array(z.object({ harness: z.string().min(1), nativeId: z.string().min(1), conversationId: z.uuid() }).strict()).min(1).max(256),
}).strict())
export type TransferScope = z.infer<typeof TransferScope>

const moveDigest = (value: JsonValue) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

/** Both catalogs derive their own root. The wire carries no filesystem address or record credential. */
export function temporaryMove(root: string, move: string, thread: string, transfer: TransferScope) {
  const id = moveDigest([move, thread, TransferScope.parse(transfer)])
  const link: RecordsLink = { id, base: MOVE_RECORD_BASE, authorization: "local" }
  const folder = moveFolder(root, id)
  const required = join(folder, "required")
  const bundle = (hash: string) => join(required, hash + ".bundle")
  return {
    link, folder, bundle,
    async save(hash: string, file: string) {
      await mkdir(required, { recursive: true, mode: 0o700 })
      const { bavail, bsize } = await statfs(required)
      const size = (await stat(file)).size
      let used = 0
      for (const name of await readdir(required)) used += (await stat(join(required, name))).size
      if (used + size > MOVE_TEMP_BYTES) throw new Error(MOVE_LIMIT_MESSAGE)
      if (bavail * bsize < size + 64 * 1024 ** 2)
        throw new Error("The required checkouts need more temporary space. Push large changes or free space before moving.")
      await copyFile(file, bundle(hash))
    },
    clear: () => rm(folder, { recursive: true, force: true }),
  }
}

export function moveAccount(account: { accountId?(): string | undefined; gateway(): URL | undefined }) {
  const id = account.accountId?.()
  const origin = account.gateway()?.origin
  if (!id || !origin) throw new Error("Reconnect the account that started this move.")
  return moveDigest([origin, id])
}

export function moveProject(folder: string, url: string, project: string | undefined, others: readonly { path: string; url: string }[]) {
  return moveDigest([folder, url, project ?? null, others.map(each => [each.path, each.url])])
}
