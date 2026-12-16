import { createHash } from "node:crypto"
import { join } from "node:path"
import { copyFile, mkdir, rm, statfs, stat, readdir } from "node:fs/promises"
import { z } from "zod"
import { MOVE_LIMIT_MESSAGE, MOVE_TEMP_BYTES, MOVE_RECORD_BASE, moveFolder, type RecordsLink } from "@mako/sessions/record-sync"
import type { JsonValue } from "../contracts/json.js"
import { ExecutionOwnerSchema } from "../contracts/thread-execution.js"
import { SessionIdSchema } from "../contracts/thread-identity.js"

export const TransferScope = z.lazy(() => z.object({
  account: z.string().regex(/^[0-9a-f]{64}$/), sender: z.uuid(), receiver: z.uuid(),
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
