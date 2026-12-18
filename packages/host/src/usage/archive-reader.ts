import { isDeepStrictEqual } from "node:util"
import { zstdDecompressSync } from "node:zlib"
import { CHUNK_MAX_BYTES } from "@mako/protocol/records"
import { recordsOverHttp } from "@mako/protocol/records-http"
import { ArchiveItemSchema, type ArchiveItem, type ArchiveQuery } from "@mako/protocol/session-history"
import { CopyReader, type CopyScan } from "@mako/sessions/copy-reader"
import type { Entry } from "@mako/sessions/entries"
import type { CloudAccounts } from "./cloud-account.js"

type ArchiveAccount = Pick<CloudAccounts, "accountId" | "signInEnrollment" | "deviceId" | "archivePage" | "deviceRecords">

export interface ArchiveSlice {
  entries: Entry[]
  earlier?: () => Promise<ArchiveSlice | null>
}

/** A desktop reads a display copy one bounded slice at a time. Keep the scan cursor in the host.
 * A later page must still be the same authorized selection and the same archive head. */
export function readArchive(cloud: ArchiveAccount, { account, device }: Pick<ArchiveQuery, "account" | "device">, selection: ArchiveItem) {
  const enrollment = cloud.signInEnrollment()
  const item = ArchiveItemSchema.parse(selection)
  const current = () => enrollment && cloud.signInEnrollment() === enrollment && cloud.accountId() === account
  const permitted = async () => {
    if (!current() || await cloud.deviceId() !== device || !current()) return false
    const answer = await cloud.archivePage({ account, device, session: item.session })
    return current() && answer?.rows.length === 1 && !answer.partial && isDeepStrictEqual(answer.rows[0], item)
  }
  async function read(cursor?: CopyScan): Promise<ArchiveSlice | null> {
    if (!await permitted()) return null
    const link = await cloud.deviceRecords(item.device)
    if (!current()) return null
    const remote = recordsOverHttp({ id: link.id, base: link.base, authorization: () => {
      if (!current()) throw new Error("The account changed during the read.")
      return link.authorization
    } })
    const reader = new CopyReader({
      remote: () => remote,
      decode: frame => zstdDecompressSync(frame, { maxOutputLength: CHUNK_MAX_BYTES }),
    })
    const page = await reader.scan(item.device, item.harness, item.nativeId, cursor, item.through)
    if (!page || !await permitted()) return null
    return { entries: page.entries, ...page.next && { earlier: () => read(page.next) } }
  }
  return read()
}
