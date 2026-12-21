import { errorMessage } from "@mako/host/contracts/error-message"
import { HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { PROMPT_FILE_BYTES, PromptUploadLimitsSchema, separatePromptFiles, type PromptUpload } from "@mako/host/contracts/prompt-attachments"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { LinkClosedError } from "@mako/protocol"
import { createHook, createStore } from "@/state/store"
import { base64, fileSize, smaller } from "./attachments"
import { FileGoneError, hashFile, Pace, sendFile, type FileHashes, type UploadAnswer } from "./file-upload"
import { changeFile, forgetFiles, storedBytes, storedFiles, storeFile } from "./file-store"
import { SignedOutError } from "./gateway"
import { videoFrame } from "./video-frame"
import type { Owner } from "./start"

/**
 * The files a person attached on this browser, from the pick to the message that carries them.
 *
 * - A few small ones go inside the message, as they always have. More than fits (`separatePromptFiles`) is sent ahead
 *   to the computer that will read it (`file-upload.ts`), from the moment it's picked, so Send has little left to do.
 * - Each is kept by this browser until its message went (`file-store.ts`): a reload, or a page iOS ended while the
 *   phone was locked, finds it again and carries on from the pieces that arrived.
 * - While nobody can take one (its computer is off, a cloud machine isn't made yet, there's no signal), it waits here,
 *   on the phone. The account never holds a file's bytes.
 */

/** The computer whose agent reads a file, and the name the person knows it by. */
export interface FilesTo {
  owner: Owner
  name: string
}

/** Where one file stands. `kept`: attached here, with nothing to send yet. */
export type FileStanding =
  | { kind: "kept" }
  | { kind: "preparing" }
  | { kind: "sending" }
  | { kind: "waiting"; why: "off" | "unreached" }
  | { kind: "there"; digest: string }
  | { kind: "failed"; why: string; again: boolean }

export interface HeldFile {
  id: string
  /** What it's attached to: a composer's draft, a message on its way from it (`onItsWay`), or a held message (`messagePlace`). */
  place: string
  at: number
  name: string
  mimeType: string
  size: number
  /** What its tile draws: a photo's own address, or a video's frame. */
  picture?: string
  /** Bytes read while it's being prepared, or there already while it's sent. */
  done: number
  standing: FileStanding
  /** Whether this browser keeps it past the page. */
  stored: boolean
}

const filesStore = createStore<{ files: ReadonlyMap<string, HeldFile> }>({ files: new Map() })
export const useHeldFiles = createHook(filesStore)
export const filesAt = (files: ReadonlyMap<string, HeldFile>, place: string): HeldFile[] => [...files.values()].filter((file) => file.place === place)
/** Where the files of a message leaving a draft stand until it went: back in the draft if the page goes first. */
export const onItsWay = (draft: string, message: string) => `${draft}#${message}`
export const messagePlace = (message: string) => `message:${message}`
export const heldFile = (id: string): HeldFile | undefined => filesStore.get().files.get(id)

/** What sending needs of the signed-in client. */
export interface FileLink {
  account: string
  send(owner: Owner, command: PromptUpload): Promise<UploadAnswer>
  /** Whether the account's list says this owner's computer is off. */
  off(owner: Owner): boolean
  /** Told when something a waiting file waits for may have changed: the app back in front, the network, a computer back. */
  changed(listener: () => void): () => void
  /** Nothing is being sent any more: what sending held open can close. */
  idle(): void
}

let link: FileLink | undefined
const blobs = new Map<string, Blob>()
const hashes = new Map<string, FileHashes>()
/** What the owner said the most one file may be, by owner: asked once per page. */
const limits = new Map<string, number>()
const pace = new Pace()

interface Job {
  to: FilesTo
  stop: AbortController
  /** Whether the owner may hold pieces of it. */
  begun: boolean
  /** When it was all there. */
  thereAt?: number
}
const jobs = new Map<string, Job>()

export const ownerKey = (owner: Owner) => (owner.kind === "mac" ? `d:${owner.deviceId}` : `t:${owner.threadId}`)

function set(id: string, change: Partial<HeldFile> | undefined): void {
  const files = new Map(filesStore.get().files)
  const held = files.get(id)
  if (!change) files.delete(id)
  else if (held) files.set(id, { ...held, ...change })
  else return
  filesStore.set({ files })
}

export function connectFiles(next: FileLink): () => void {
  link = next
  return () => {
    if (link !== next) return
    for (const id of filesStore.get().files.keys()) stop(id)
    link = undefined
  }
}

/** Keeps a picked file for `place`: a photo made small first, anything else exactly as it is. Refused in words when it's too large. */
export async function holdFile(file: File, place: string): Promise<HeldFile> {
  if (file.size > PROMPT_FILE_BYTES) throw new Error(`${file.name} is ${fileSize(file.size)}. A file can be up to ${fileSize(PROMPT_FILE_BYTES)}.`)
  const { blob, name, mimeType } = await smaller(file)
  const at = Date.now()
  const held: HeldFile = { id: crypto.randomUUID(), place, at, name: name || "attachment", mimeType, size: blob.size, done: 0, standing: { kind: "kept" }, stored: false }
  if (mimeType.startsWith("image/")) held.picture = URL.createObjectURL(blob)
  blobs.set(held.id, blob)
  filesStore.set((state) => ({ files: new Map(state.files).set(held.id, held) }))
  // Kept beside what's being sent, never ahead of it: a browser copies a large file into its storage for seconds.
  void storeFile({ id: held.id, account: link?.account ?? "", place, name: held.name, mimeType, blob, at }).then((kept) => {
    // Let go of while it was being copied.
    if (kept && !blobs.has(held.id)) return forgetFiles([held.id])
    if (kept) set(held.id, { stored: true })
  })
  if (mimeType.startsWith("video/"))
    void videoFrame(blob).then(async (frame) => {
      if (!frame || !blobs.has(held.id)) return
      set(held.id, { picture: frame })
      await changeFile(held.id, { frame })
    }).catch(() => undefined)
  return held
}

/** A file nobody came back to is let go after this long; one a message waits on stays until it went. */
const KEPT_MS = 7 * 24 * 60 * 60_000

/**
 * The files this browser kept, attached again where they were: read once per page. A message that was leaving when the
 * page went gives its files back to its draft, as its words go back (`openingText`), unless it's still being asked for
 * (`asking`) and so needs them no more.
 */
let restored: Promise<void> | undefined
export function restoreFiles(asking: (message: string) => boolean, holds: (message: string) => boolean): Promise<void> {
  const account = link?.account
  return (restored ??= storedFiles().then((all) => {
    const files = new Map(filesStore.get().files)
    const old: string[] = []
    const back: string[] = []
    for (const kept of all) {
      if (kept.account !== account || files.has(kept.id)) continue
      const [place = "", leaving] = kept.place.split("#")
      const message = place.startsWith("message:") ? place.slice("message:".length) : undefined
      if (message ? !holds(message) : (leaving && asking(leaving)) || Date.now() - kept.at > KEPT_MS) {
        old.push(kept.id)
        continue
      }
      if (leaving) back.push(kept.id)
      blobs.set(kept.id, kept.blob)
      if (kept.hashes) hashes.set(kept.id, kept.hashes)
      const picture = kept.mimeType.startsWith("image/") ? URL.createObjectURL(kept.blob) : kept.frame
      files.set(kept.id, { id: kept.id, place, at: kept.at, name: kept.name, mimeType: kept.mimeType, size: kept.blob.size, done: 0, standing: { kind: "kept" }, stored: true, ...(picture && { picture }) })
    }
    filesStore.set({ files })
    for (const id of back) void changeFile(id, { place: files.get(id)!.place }).catch(() => undefined)
    void forgetFiles(old).catch(() => undefined)
  }).catch(() => undefined))
}

/** Moves files to another place: with the message that took them, or back to a draft. */
export function placeFiles(ids: readonly string[], place: string): void {
  for (const id of ids) {
    set(id, { place })
    void changeFile(id, { place }).catch(() => undefined)
  }
}

/** A picture drawn on takes the place of the one it was drawn from, where it stood among the others. */
export async function redrawFile(id: string, drawn: File): Promise<void> {
  const from = heldFile(id)
  if (!from) return
  const next = await holdFile(drawn, from.place)
  const order = [...filesStore.get().files.values()].filter((file) => file.id !== next.id).flatMap((file) => (file.id === id ? [file, next] : [file]))
  filesStore.set({ files: new Map(order.map((file) => [file.id, file])) })
  releaseFiles([id])
}

/** Whether these files are more than fits inside one message, so they're sent ahead of it. */
export function sentApart(ids: readonly string[]): boolean {
  return separatePromptFiles(ids.flatMap((id) => heldFile(id) ?? []))
}

/** The receiver cleans away what no message came for after a day: a file there longer than this is asked about again. */
const THERE_MS = 12 * 60 * 60_000

/** Sends files ahead to the computer that will read them; ones on their way there already just go on. */
export function sendFiles(ids: readonly string[], to: FilesTo): void {
  for (const id of ids) {
    const held = heldFile(id)
    const job = jobs.get(id)
    if (!held || (job && ownerKey(job.to.owner) === ownerKey(to.owner) && Date.now() - (job.thereAt ?? Date.now()) < THERE_MS)) continue
    stop(id)
    const next: Job = { to, stop: new AbortController(), begun: false }
    jobs.set(id, next)
    void inOneTab(id, next.stop.signal, () => carry(held.id, next)).catch((error: Error) => {
      if (!next.stop.signal.aborted) set(id, { standing: { kind: "failed", why: errorMessage({ error }), again: true } })
    }).finally(rest)
  }
}

/** Once nothing is being sent, what sending held open can close: a file's last call may have opened it again. */
function rest(): void {
  if (![...jobs].some(([other, { stop: { signal } }]) => !signal.aborted && isGoing(heldFile(other)))) link?.idle()
}

const isGoing = (file: HeldFile | undefined) => file?.standing.kind === "preparing" || file?.standing.kind === "sending" || file?.standing.kind === "waiting"

/** The same file waiting in two tabs of this browser is sent by one of them; the other then finds it there. */
function inOneTab(id: string, signal: AbortSignal, run: () => Promise<void>): Promise<void> {
  return navigator.locks ? navigator.locks.request(`mako:file:${id}`, { signal }, run) : run()
}

/** Tries a failed file again, alone. */
export function retryFile(id: string): void {
  const job = jobs.get(id)
  if (!job || heldFile(id)?.standing.kind !== "failed") return
  jobs.delete(id)
  set(id, { standing: { kind: "preparing" } })
  sendFiles([id], job.to)
}

/** Lets a file's sending go, with what its computer holds of it. */
function stop(id: string): void {
  const job = jobs.get(id)
  if (!job) return
  jobs.delete(id)
  job.stop.abort()
  const known = hashes.get(id)
  if (known && job.begun && heldFile(id)?.standing.kind !== "there") void link?.send(job.to.owner, { kind: "drop", digest: known.digest }).catch(() => undefined).finally(rest)
}

/** The files stop where they are, still attached: what a place change does until the new one is known. */
export function holdBack(ids: readonly string[]): void {
  for (const id of ids) {
    stop(id)
    if (heldFile(id)) set(id, { standing: { kind: "kept" }, done: 0 })
  }
}

/** Lets files go: taken out by the person, or their message went. */
export function releaseFiles(ids: readonly string[]): void {
  for (const id of ids) {
    stop(id)
    const { picture } = heldFile(id) ?? {}
    if (picture?.startsWith("blob:")) URL.revokeObjectURL(picture)
    blobs.delete(id)
    hashes.delete(id)
    set(id, undefined)
  }
  void forgetFiles(ids).catch(() => undefined)
}

/** Files as they go inside a message, their bytes with them. */
export function filesInside(ids: readonly string[]): Promise<PromptAttachment[]> {
  return Promise.all(ids.map(async (id) => {
    const held = heldFile(id)
    const blob = blobs.get(id)
    if (!held || !blob) throw new Error("A file was let go before its message went. Attach it again.")
    return { name: held.name, mimeType: held.mimeType, size: held.size, data: await base64(blob) }
  }))
}

/**
 * Once every file still attached is on its computer, as the message names them. One taken out meanwhile is left out,
 * and one that failed holds the message until the person tries it again or takes it out.
 */
export function filesThere(ids: readonly string[], signal: AbortSignal): Promise<PromptAttachment[]> {
  return new Promise((resolve, reject) => {
    const look = () => {
      if (signal.aborted) return end(() => reject(signal.reason))
      const left = ids.flatMap((id) => heldFile(id) ?? [])
      const there = left.flatMap(({ name, mimeType, size, standing }) => (standing.kind === "there" ? [{ name, mimeType, size, upload: standing.digest }] : []))
      if (there.length === left.length) end(() => resolve(there))
    }
    const off = filesStore.subscribe(look)
    const end = (settle: () => void) => {
      off()
      signal.removeEventListener("abort", look)
      settle()
    }
    signal.addEventListener("abort", look)
    look()
  })
}

export const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const
/** A computer that's off is heard of from the account's list; this is for one whose going off the list missed. */
const OFF_AGAIN_MS = 60_000
/** Refusals in a row, with nothing more arriving between them, that make a file failed rather than interrupted. */
const REFUSALS = 5

/** Whether an error says only that nobody answered: the same question is asked again later. */
export function interrupted(cause: unknown): boolean {
  return cause instanceof RuntimeDisconnectedError || cause instanceof HostCallTimeoutError || cause instanceof LinkClosedError || cause instanceof SignedOutError ||
    // `fetch` for a fresh token, with no network.
    cause instanceof TypeError
}

/** What a Mako from before phones sent files answers: it doesn't know the question, or takes it from desktops alone. */
const OLDER = /invalid_union|Invalid input|no such call|own windows make this call/

/** A place's name where a sentence begins: "that computer", "the cloud machine". */
const opening = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
/** A person updates a computer's Mako; a cloud machine's isn't theirs to update. */
const olderWords = ({ owner, name }: FilesTo) =>
  owner.kind === "cloud" ? "The cloud machine's Mako is too old to take a file this large. Use a computer for this one." : `${opening(name)} runs an older Mako that can't take a file this large. Update Mako there, then try again.`

/** How often a file's progress is told: a piece can arrive every few milliseconds, and each telling draws. */
const PROGRESS_MS = 200

/** Carries one file to its computer, through every interruption, until it's there, it can't be, or it's let go. */
async function carry(id: string, job: Job): Promise<void> {
  const { signal } = job.stop
  const { owner } = job.to
  const where = opening(job.to.name)
  let tries = 0
  let refusals = 0
  let furthest = 0
  let told = 0
  /** Whether it's read from this browser's own copy, not the file as it was picked. */
  let reread = false
  const progress = (kind: "preparing" | "sending", done: number) => {
    const now = performance.now()
    if (heldFile(id)?.standing.kind === kind && now - told < PROGRESS_MS) return
    told = now
    set(id, { standing: { kind }, done })
  }
  const fail = (why: string, again: boolean) => set(id, { standing: { kind: "failed", why, again } })
  for (;;) {
    const held = heldFile(id)
    const blob = blobs.get(id)
    if (signal.aborted || !held || !blob || !link) return
    try {
      let known = hashes.get(id)
      if (!known) {
        progress("preparing", 0)
        known = await hashFile(blob, held.name, signal, (bytes) => progress("preparing", bytes))
        hashes.set(id, known)
        void changeFile(id, { hashes: known }).catch(() => undefined)
      }
      if (link.off(owner)) throw new OwnerUnavailableError(false)
      const send = link.send
      let most = limits.get(ownerKey(owner))
      if (most === undefined) {
        try {
          most = PromptUploadLimitsSchema.parse(await send(owner, { kind: "limits" })).bytes
        } catch (error) {
          if (interrupted(error) || signal.aborted) throw error
          const why = errorMessage({ error })
          return fail(OLDER.test(why) ? olderWords(job.to) : why, true)
        }
        limits.set(ownerKey(owner), most)
      }
      if (held.size > most) return fail(`${held.name} is ${fileSize(held.size)}. ${where} takes files up to ${fileSize(most)}.`, false)
      signal.throwIfAborted()
      job.begun = true
      await sendFile(blob, held.name, known, (command) => send(owner, command), pace, signal, (bytes) => {
        // More arrived than ever before: what interrupted it is over.
        if (bytes > furthest) {
          furthest = bytes
          tries = refusals = 0
        }
        progress("sending", bytes)
      })
      job.thereAt = Date.now()
      return set(id, { standing: { kind: "there", digest: known.digest }, done: held.size })
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof FileGoneError) {
        // iOS lets go of a picked file while the page is away; this browser's own copy stays.
        const kept = reread ? undefined : await storedBytes(id, held.mimeType).catch(() => undefined)
        if (kept?.size !== held.size) return fail(error.message, false)
        reread = true
        if (blobs.has(id)) blobs.set(id, kept)
        continue
      }
      const off = error instanceof OwnerUnavailableError
      if (!interrupted(error)) {
        const why = errorMessage({ error })
        if (/more space/.test(why)) return fail(`${where} has no room for ${held.name}. Free some space there, then try again.`, true)
        // The computer lost its place (its Mako restarted): asked again, it says what it has.
        if (++refusals >= REFUSALS) return fail(/was interrupted/.test(why) ? `${held.name} kept being interrupted. Try again.` : why, true)
      } else set(id, { standing: { kind: "waiting", why: off ? "off" : "unreached" } })
      // Out of reach, but not off by the list (its Mako restarting, a network's blip): back in seconds, and the list may
      // never say it went.
      await change(link?.off(owner) ? OFF_AGAIN_MS : BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)]!, signal)
    }
  }
}

/** Until something may have changed, `ms` have passed, or `signal` lets go. */
export function change(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer)
      off?.()
      signal.removeEventListener("abort", end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    const off = link?.changed(end)
    signal.addEventListener("abort", end)
  })
}

/** Whether a reload would lose a file: this browser wouldn't keep it past the page. */
export const reloadLosesFiles = () => [...filesStore.get().files.values()].some((file) => !file.stored)

/** Forgets every file this browser kept for the account: it signed out. */
export async function forgetHeldFiles(account: string): Promise<void> {
  const all = await storedFiles()
  releaseFiles([...filesStore.get().files.keys()])
  await forgetFiles(all.filter((file) => file.account === account).map((file) => file.id))
}
