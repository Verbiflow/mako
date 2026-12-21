import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { writeChildInput } from "@mako/sessions/child-input"
import { MAX_EXCLUDED, type DropReason, type WatchEvent } from "../contracts/watcher-child.js"

/*
 * A Mac's file events through Mako's own helper (`native/file-events-macos/main.c`, `build/mako-file-events` in a
 * checkout and beside the executable in a packaged app), which the watcher child runs. @parcel/watcher reads FSEvents'
 * buffer with the same thread that matches every ignore glob, looks at each path on the disk and walks what it knows
 * of a deleted folder; a burst fills the buffer meanwhile and the system drops the rest. The helper's reader only
 * copies.
 */

export const FILE_EVENTS_HELPER = "mako-file-events"

/** Where the helper is: beside a packaged app's executable, or where a checkout built it. Undefined where there is none. */
export function fileEventsHelper(here = fileURLToPath(import.meta.url)): string | undefined {
  if (process.platform !== "darwin") return undefined
  const resources = here.indexOf("/Contents/Resources/")
  // A checkout's child runs from `packages/host/dist/workspaces` or, under tsx, `packages/host/src/workspaces`.
  const helper = resources >= 0 ? join(here.slice(0, resources), "Contents", "MacOS", FILE_EVENTS_HELPER) : join(here, "..", "..", "..", "..", "..", "build", FILE_EVENTS_HELPER)
  return existsSync(helper) ? helper : undefined
}

export interface FolderListener {
  events(events: WatchEvent[]): void
  /** Events were dropped, by whom where the system says; no reason when the folder was replaced by another. */
  dropped(reason?: DropReason): void
  /** The folder is gone, and its watch with it. */
  gone(): void
}

/** What a watch leaves out: folders by path, there now or not, and folder names at any depth. */
export interface Quiet {
  folders: string[]
  names: string[]
}

const NAMED_FOLDERS = /^\*\*\/(?:\{([^{}*?[\]]+)\}|([^{}*?[\]/]+))(?:\/\*\*)?$/

/** Watch ignores (paths, and globs that name folders at any depth) as the helper takes them; undefined when one says more than that. */
export function quietOf(ignore: readonly string[]): Quiet | undefined {
  const names = new Set<string>()
  const folders: string[] = []
  for (const item of ignore) {
    if (item.startsWith("/") && !/[*?{}[\]]/.test(item)) folders.push(item)
    else {
      const named = NAMED_FOLDERS.exec(item)
      if (!named) return undefined
      for (const name of (named[1] ?? named[2] ?? "").split(",")) names.add(name)
    }
  }
  // Past what the system leaves out, a folder would have to be matched here: no watch asks for that many.
  return folders.length > MAX_EXCLUDED ? undefined : { folders, names: [...names] }
}

const KINDS = new Map<number, WatchEvent["type"]>([[0x63, "create"], [0x75, "update"], [0x64, "delete"]])
const REASONS = new Map<number, DropReason>([[0x63, "client"], [0x6b, "kernel"], [0x65, "coalesced"]])

/** A request's frame, as `main.c` reads it. */
type Part = { text: string } | { texts: readonly string[] }
function frame(kind: string, id: number, ...parts: readonly Part[]): Buffer {
  const pieces: Buffer[] = []
  const number = (value: number) => {
    const bytes = Buffer.alloc(4)
    bytes.writeUInt32LE(value)
    pieces.push(bytes)
  }
  const text = (value: string) => {
    const bytes = Buffer.from(value)
    number(bytes.byteLength)
    pieces.push(bytes)
  }
  for (const part of parts) {
    if ("text" in part) text(part.text)
    else {
      number(part.texts.length)
      part.texts.forEach(text)
    }
  }
  const body = Buffer.concat(pieces)
  const head = Buffer.alloc(9)
  head.writeUInt32LE(body.byteLength + 5)
  head.write(kind, 4, "latin1")
  head.writeUInt32LE(id, 5)
  return Buffer.concat([head, body])
}

/** One reply's fields, read in order. */
class Fields {
  private at = 5
  private readonly bytes: Buffer
  constructor(bytes: Buffer) {
    this.bytes = bytes
  }
  byte(): number {
    return this.bytes.readUInt8(this.at++)
  }
  number(): number {
    const value = this.bytes.readUInt32LE(this.at)
    this.at += 4
    return value
  }
  text(): string {
    const length = this.number()
    this.at += length
    return this.bytes.toString("utf8", this.at - length, this.at)
  }
}

interface Shared {
  id: number
  listeners: Set<FolderListener>
  ready: Promise<void>
  settle: { resolve(): void; reject(error: Error): void }
}
interface HistoryRead {
  paths: string[]
  resolve(found: { paths: string[]; complete: boolean }): void
  reject(error: Error): void
}

/** Started here rather than through the host's scope: it belongs to the watcher child, and goes when the child's end closes its input. */
function startHelper(helper: string): ChildProcessWithoutNullStreams {
  return spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"] })
}

/** The helper, running: every watch and read of history of one watcher child. */
export class MacFileEvents {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly watches = new Map<string, Shared>()
  private readonly byId = new Map<number, { key: string; shared: Shared }>()
  private readonly marks = new Map<number, { resolve(event: string): void; reject(error: Error): void }>()
  private readonly reads = new Map<number, HistoryRead>()
  private next = 0
  private unread: Buffer[] = []
  private unreadBytes = 0
  private failed: Error | undefined

  /** `ended`: the helper stopped by itself, so nothing here is heard any more. */
  constructor(helper: string, ended: () => void) {
    this.child = startHelper(helper)
    this.child.stdout.on("data", (chunk: Buffer) => this.received(chunk))
    this.child.stderr.pipe(process.stderr)
    const stop = (error: Error) => {
      if (this.failed) return
      this.failed = error
      for (const { shared } of this.byId.values()) shared.settle.reject(error)
      for (const asked of [...this.marks.values(), ...this.reads.values()]) asked.reject(error)
      ended()
    }
    this.child.once("error", stop)
    this.child.once("exit", (code, signal) => stop(new Error(`The file events helper stopped (${signal ?? code})`)))
  }

  /** Hears changes under `folder`; watches of one folder that leave out the same share one stream. */
  async subscribe(folder: string, listener: FolderListener, quiet: Quiet): Promise<{ unsubscribe(): void }> {
    const key = JSON.stringify([folder, quiet.folders, quiet.names])
    let shared = this.watches.get(key)
    if (!shared) {
      if (this.failed) throw this.failed
      let settle: Shared["settle"] = { resolve: () => {}, reject: () => {} }
      const ready = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
      shared = { id: ++this.next, listeners: new Set(), ready, settle }
      this.watches.set(key, shared)
      this.byId.set(shared.id, { key, shared })
      this.send(frame("S", shared.id, { text: folder }, { texts: quiet.folders }, { texts: quiet.names }))
    }
    const watch = shared
    watch.listeners.add(listener)
    const unsubscribe = () => {
      if (!watch.listeners.delete(listener) || watch.listeners.size || !this.byId.has(watch.id)) return
      this.forget(watch.id)
      this.send(frame("U", watch.id))
    }
    try {
      await watch.ready
    } catch (error) {
      unsubscribe()
      throw error
    }
    return { unsubscribe }
  }

  /** The newest event the system's history holds. */
  mark(): Promise<string> {
    return this.ask((id, resolve, reject) => {
      this.marks.set(id, { resolve, reject })
      return frame("M", id)
    })
  }

  /**
   * Every path under `folder` changed after `event`; `complete` when the system dropped nothing on the way. A read still
   * going after `withinMs` is ended, incomplete: what the system spends on it ends with its stream.
   */
  since(folder: string, event: string, excluded: readonly string[], withinMs: number): Promise<{ paths: string[]; complete: boolean }> {
    let timer: NodeJS.Timeout | undefined
    return this.ask<{ paths: string[]; complete: boolean }>((id, resolve, reject) => {
      this.reads.set(id, { paths: [], resolve, reject })
      timer = setTimeout(() => this.send(frame("X", id)), withinMs)
      return frame("H", id, { text: folder }, { text: event }, { texts: excluded })
    }).finally(() => clearTimeout(timer))
  }

  /** A helper that's gone fails what waits on it by its exit, not by each write. */
  private send(request: Buffer): void {
    void writeChildInput(this.child, request).catch(() => {})
  }

  private ask<T>(request: (id: number, resolve: (value: T) => void, reject: (error: Error) => void) => Buffer): Promise<T> {
    if (this.failed) return Promise.reject(this.failed)
    return new Promise((resolve, reject) => this.send(request(++this.next, resolve, reject)))
  }

  private forget(id: number): void {
    const known = this.byId.get(id)
    this.byId.delete(id)
    if (known && this.watches.get(known.key) === known.shared) this.watches.delete(known.key)
  }

  /** Whole frames of what came so far; a frame still coming waits as the pieces it came in, joined once it's whole. */
  private received(chunk: Buffer): void {
    this.unread.push(chunk)
    this.unreadBytes += chunk.byteLength
    let bytes: Buffer | undefined
    let at = 0
    for (;;) {
      const head = bytes ?? (this.unread[0]!.byteLength >= 4 ? this.unread[0]! : Buffer.concat(this.unread))
      if (this.unreadBytes - at < 4) break
      const length = head.readUInt32LE(at)
      if (this.unreadBytes - at < 4 + length) break
      bytes ??= this.unread.length === 1 ? head : Buffer.concat(this.unread)
      this.reply(bytes.subarray(at + 4, at + 4 + length))
      at += 4 + length
    }
    if (!bytes) return
    this.unread = at < bytes.byteLength ? [bytes.subarray(at)] : []
    this.unreadBytes = bytes.byteLength - at
  }

  private reply(bytes: Buffer): void {
    const id = bytes.readUInt32LE(1)
    const fields = new Fields(bytes)
    const watch = this.byId.get(id)?.shared
    switch (String.fromCharCode(bytes[0]!)) {
      case "R":
        watch?.settle.resolve()
        return
      case "F":
        this.forget(id)
        watch?.settle.reject(new Error(fields.text()))
        return
      case "E": {
        if (!watch) return
        const events = Array.from({ length: fields.number() }, (): WatchEvent => ({ type: KINDS.get(fields.byte()) ?? "update", path: fields.text() }))
        for (const listener of watch.listeners) listener.events(events)
        return
      }
      case "D": {
        const reason = REASONS.get(fields.byte())
        for (const listener of watch?.listeners ?? []) listener.dropped(reason)
        return
      }
      case "G":
        this.forget(id)
        for (const listener of watch?.listeners ?? []) listener.gone()
        return
      case "M": {
        const asked = this.marks.get(id)
        this.marks.delete(id)
        asked?.resolve(fields.text())
        return
      }
      case "P": {
        const read = this.reads.get(id)
        if (read) for (let left = fields.number(); left > 0; left--) read.paths.push(fields.text())
        return
      }
      case "Q": {
        const read = this.reads.get(id)
        this.reads.delete(id)
        read?.resolve({ paths: read.paths, complete: fields.byte() === 1 })
      }
    }
  }
}
