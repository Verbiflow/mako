import { asked, databaseOpener, done } from "./indexed-db"
import type { FileHashes } from "./file-upload"

/** One file this browser keeps until the message it goes with is sent: what the person picked, whole, and what's known of it. */
export interface StoredFile {
  id: string
  account: string
  /** Where it's attached: a draft's key, or `messagePlace` once its message left the field. */
  place: string
  name: string
  mimeType: string
  blob: Blob
  /** A small picture of it, for a video: a frame, as a data URL. */
  frame?: string
  hashes?: FileHashes
  at: number
}
/** What's known of it, kept apart from the bytes: `whole` once every piece of them is here. */
type Known = Omit<StoredFile, "blob"> & { whole: boolean }

const FILES = "files"
const BYTES = "bytes"
/** As much of a file as is read into memory at a time to keep it. */
const PIECE = 8 * 1024 * 1024
/** One never whole is a page that ended while keeping it. */
const UNFINISHED_MS = 24 * 60 * 60_000

/**
 * The files a phone is sending, kept by this browser so a reload, or iOS ending the page while it was away, loses none
 * of them. One it has no room for is kept only as long as the page.
 *
 * The bytes are read and written a piece at a time. Given the picked file itself, WebKit keeps only where it is, and
 * iOS deletes a photo's picked copy before long. They're apart from the record, and written once: a record put again is
 * copied whole, and WebKit then deletes the copy the page is still reading from.
 */
const open = databaseOpener("mako-files", 1, (db) => {
  db.createObjectStore(FILES, { keyPath: "id" })
  db.createObjectStore(BYTES)
})
/** Every piece of a file: an array sorts after every number. */
const piecesOf = (id: string) => IDBKeyRange.bound([id], [id, []])

/** Keeps a file; false when this browser won't (a private window, no room), or it was let go meanwhile. */
export async function storeFile({ blob, ...known }: StoredFile): Promise<boolean> {
  try {
    const db = await open()
    if (!db) return false
    const first = db.transaction(FILES, "readwrite")
    const record: Known = { ...known, whole: false }
    first.objectStore(FILES).put(record)
    await done(first)
    for (let offset = 0; offset < blob.size; offset += PIECE) {
      const piece = new Blob([await blob.slice(offset, offset + PIECE).arrayBuffer()])
      const write = db.transaction([FILES, BYTES], "readwrite")
      const wanted = write.objectStore(FILES).getKey(known.id)
      wanted.onsuccess = () => {
        if (wanted.result) write.objectStore(BYTES).put(piece, [known.id, offset])
      }
      await done(write)
      if (!wanted.result) return false
    }
    await changeFile(known.id, { whole: true })
    return true
  } catch {
    await forgetFiles([known.id]).catch(() => undefined)
    return false
  }
}

/** Changes what's known of a stored file; one already let go stays gone. */
export async function changeFile(id: string, change: Partial<Pick<Known, "place" | "frame" | "hashes" | "whole">>): Promise<void> {
  const db = await open()
  if (!db) return
  const write = db.transaction(FILES, "readwrite")
  const files = write.objectStore(FILES)
  const request: IDBRequest<Known | undefined> = files.get(id)
  request.onsuccess = () => {
    if (request.result) files.put({ ...request.result, ...change })
  }
  await done(write)
}

export async function forgetFiles(ids: readonly string[]): Promise<void> {
  const db = ids.length ? await open() : null
  if (!db) return
  const write = db.transaction([FILES, BYTES], "readwrite")
  for (const id of ids) {
    write.objectStore(FILES).delete(id)
    write.objectStore(BYTES).delete(piecesOf(id))
  }
  await done(write)
}

/** Every file this browser keeps whole, oldest first. */
export async function storedFiles(): Promise<StoredFile[]> {
  const db = await open()
  if (!db) return []
  const all: Known[] = await asked(db.transaction(FILES).objectStore(FILES).getAll())
  void forgetFiles(all.filter((file) => !file.whole && Date.now() - file.at > UNFINISHED_MS).map((file) => file.id)).catch(() => undefined)
  const files = await Promise.all(all.filter((file) => file.whole).map(async (file) => ({ ...file, blob: await storedBytes(file.id, file.mimeType) })))
  return files.sort((left, right) => left.at - right.at)
}

/** This browser's own copy of a file's bytes: empty when it kept none. */
export async function storedBytes(id: string, type: string): Promise<Blob> {
  const db = await open()
  const pieces: Blob[] = db ? await asked(db.transaction(BYTES).objectStore(BYTES).getAll(piecesOf(id))) : []
  return new Blob(pieces, { type })
}
