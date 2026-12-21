import { asked, databaseOpener, done } from "./indexed-db"
import type { FileHashes } from "./file-upload"

/** One file this browser keeps until the message it goes with is sent: what the person picked, whole, and what's known of it. */
export interface StoredFile {
  id: string
  account: string
  /** Where it's attached: a draft's key, or `messageFilesKey` once its message left the field. */
  place: string
  name: string
  mimeType: string
  blob: Blob
  /** A small picture of it, for a video: a frame, as a data URL. */
  frame?: string
  hashes?: FileHashes
  at: number
}

const FILES = "files"

/**
 * The files a phone is sending, kept by this browser so a reload, or iOS ending the page while it was away, loses none
 * of them. The browser copies each into its own storage; one it has no room for is kept only as long as the page.
 */
const open = databaseOpener("mako-files", 1, (db) => {
  db.createObjectStore(FILES, { keyPath: "id" })
})

/** Keeps a file; false when this browser won't (a private window, no room). */
export async function storeFile(file: StoredFile): Promise<boolean> {
  try {
    const db = await open()
    if (!db) return false
    const write = db.transaction(FILES, "readwrite")
    write.objectStore(FILES).put(file)
    await done(write)
    return true
  } catch {
    return false
  }
}

/** Changes what's known of a stored file; one already let go stays gone. */
export async function changeFile(id: string, change: Partial<Pick<StoredFile, "place" | "frame" | "hashes">>): Promise<void> {
  const db = await open()
  if (!db) return
  const write = db.transaction(FILES, "readwrite")
  const files = write.objectStore(FILES)
  const request: IDBRequest<StoredFile | undefined> = files.get(id)
  request.onsuccess = () => {
    if (request.result) files.put({ ...request.result, ...change })
  }
  await done(write)
}

export async function forgetFiles(ids: readonly string[]): Promise<void> {
  const db = ids.length ? await open() : null
  if (!db) return
  const write = db.transaction(FILES, "readwrite")
  for (const id of ids) write.objectStore(FILES).delete(id)
  await done(write)
}

/** Every file this browser keeps, oldest first. */
export async function storedFiles(): Promise<StoredFile[]> {
  const db = await open()
  if (!db) return []
  const all: StoredFile[] = await asked(db.transaction(FILES).objectStore(FILES).getAll())
  return all.sort((left, right) => left.at - right.at)
}
