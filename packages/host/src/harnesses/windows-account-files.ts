import { randomUUID } from "node:crypto"
import type { BigIntStats } from "node:fs"
import { link, readFile, readlink, rename, unlink } from "node:fs/promises"
import { dirname, relative, resolve } from "node:path"
import { stageFile } from "@mako/lazy/atomic-file"
import { withQueuedFileLock } from "../base/file-lock.js"
import { entryAt, pointsTo } from "../base/links.js"
import { publishFile } from "../base/published-files.js"

/** Windows can deny an open while another process replaces the name. Each retry
 * opens the name afresh. A persistent denial is never evidence that settings are absent. */
export async function readAccountFile(path: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try { return await readFile(path, "utf8") }
    catch (error) {
      const reason = error instanceof Error && "code" in error ? error.code : undefined
      if (reason === "ENOENT") return null
      if (attempt >= 2 || (reason !== "EPERM" && reason !== "EBUSY")) throw error
    }
  }
}

// No contents or digest of a possibly private file in the receipt. A save in place
// changes the write time, and an atomic save changes the file identity.
function stamp(file: BigIntStats) {
  return [file.dev, file.ino, file.birthtimeNs, file.mtimeNs, file.size].join(":")
}

/** A private snapshot on Windows. A hard link to the original would let a named
 * login write into the default profile and would detach at the next atomic save.
 * Only the declared text files participate. The launch and identity check take
 * the same lock so neither observes the gap while retiring an old snapshot. */
export async function windowsAccountFile(
  source: string,
  at: string,
  options: { inspect: true } | { check?: (text: string) => void },
): Promise<string | null> {
  const receipt = `${at}.mako-shared`
  return withQueuedFileLock(`${receipt}.lock`, async () => {
    const own = await entryAt(at)
    if (own?.isSymbolicLink()) {
      // An older build's link can outlive an optional file. Only a missing
      // source permits comparing names instead of following both paths.
      const expected = await entryAt(source)
        ? await pointsTo(at, source)
        : relative(resolve(dirname(at), await readlink(at)), source) === ""
      if (!expected) throw new Error(`Check the account link at ${at} before continuing.`)
      return readAccountFile(at)
    }
    if (own && (!own.isFile() || stamp(own) !== await readAccountFile(receipt))) return readAccountFile(at)
    const text = await readAccountFile(source)
    if ("inspect" in options) return text
    if (text !== null) options.check?.(text)
    if (own && text !== null && text === await readAccountFile(at)) return text

    const next = text === null ? null : await stageFile(at, text)
    try {
      // Claim free names only. If an editor replaced the file between inspection
      // and rename, put its file back instead of overwriting it.
      if (own) {
        const previous = `${at}.mako-previous-${randomUUID()}`
        await rename(at, previous)
        const moved = await entryAt(previous)
        if (!moved || !moved.isFile() || stamp(moved) !== stamp(own)) {
          await link(previous, at)
          await unlink(previous)
          return readAccountFile(at)
        }
        await unlink(previous)
      }
      if (!next) return null
      const staged = await entryAt(next.temporary)
      if (!staged) throw new Error("The staged account file disappeared.")
      await publishFile(receipt, stamp(staged), { foreignFolder: true, mode: 0o600 })
      try { await next.commit({ exclusive: true }) }
      catch (error) { if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error }
      return readAccountFile(at)
    } finally {
      await next?.discard()
    }
  })
}
