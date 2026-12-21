import type { DaemonClient } from "./daemon.js"
import type { Thread, ThreadPage, ThreadPageOptions } from "./format.js"

/** Content a page of a whole read carries, so the sync daemon, in its 128 MB heap, holds one page of a session at a time and never the session. */
const WHOLE_READ_PAGE = { maxChars: 4 * 1024 * 1024 } as const satisfies ThreadPageOptions
/** A session read a page at a time that moves this often while it's read is opened whole instead. */
const WHOLE_READ_ATTEMPTS = 3

/** What a page was read from: two pages with the same stamp are of one decode. */
function pageStamp(page: ThreadPage): string {
  return JSON.stringify([page.total, page.ref.bytes, page.ref.updatedAt, page.ref.revision, page.checkpoint, page.translator])
}

/**
 * The whole session from a reader in another process, a page at a time,
 * newest first. Every page must be of the decode the newest was; a session
 * that moves while it's read is read again.
 */
export async function pagedThread(reader: Pick<DaemonClient, "page" | "open">, path: string): Promise<Thread | null> {
  for (let attempt = 0; attempt < WHOLE_READ_ATTEMPTS; attempt++) {
    const newest = await reader.page(path, undefined, Number.MAX_SAFE_INTEGER, WHOLE_READ_PAGE)
    if (!newest) return null
    const stamp = pageStamp(newest)
    const pages = [newest.entries]
    let start = newest.start
    while (start > 0) {
      const page = await reader.page(path, start, Number.MAX_SAFE_INTEGER, WHOLE_READ_PAGE)
      if (!page || page.start >= start || pageStamp(page) !== stamp) break
      pages.push(page.entries)
      start = page.start
    }
    if (start > 0) continue
    const thread: Thread = { ref: newest.ref, entries: pages.reverse().flat() }
    if (newest.checkpoint !== undefined) thread.checkpoint = newest.checkpoint
    if (newest.unread) thread.unread = newest.unread
    return thread
  }
  return reader.open(path)
}
