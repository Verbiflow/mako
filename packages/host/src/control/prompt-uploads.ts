import { constants, type Stats } from "node:fs"
import { link, lstat, mkdir, open, opendir, rm, utimes } from "node:fs/promises"
import { join } from "node:path"
import { hostClient, personalDevice } from "../base/host-client.js"
import { hostWarn } from "../base/host-log.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import { PROMPT_CHUNK, PROMPT_FILE_BYTES, PromptUploadSchema, type PromptUpload } from "../contracts/prompt-attachments.js"
import { ScratchReceiver, type Capacity } from "./device-transfer-receive.js"
import { checkParents, existing, statKey } from "./device-transfer-write.js"
import { digest, readRange } from "./device-transfer-scratch.js"
import { hashPromptFile } from "../base/prompt-file.js"

const SPACE = "The receiving device needs more space for this attachment. Free space there and try again."
const RESUME = "The attachment transfer was interrupted. Send the message again to resume it."
const DAY = 24 * 60 * 60 * 1000
type Plan = { receiver: ScratchReceiver; hashes: string[]; size: number; missing: Set<number> }

/** A prompt upload has one fixed destination under this caller's private directory. Only the completed
 * file can be linked into the owner's asset store. No name from the wire is ever used as a path. */
export class PromptUploads {
  readonly #root: string
  readonly #capacity?: Capacity
  readonly #plans = new Map<string, Plan>()
  readonly #tails = new Map<string, Promise<void>>()
  /** What `stat` said of each file whose bytes were hashed here, by path: an unchanged one isn't read again. */
  readonly #sealed = new Map<string, string>()
  #pending = 0
  #cleaned = 0
  #cleaning = false

  constructor(root: string, capacity?: Capacity) {
    this.#root = join(root, ".uploads")
    this.#capacity = capacity
  }

  async #exclusive<T>(hash: string, run: (dir: string) => Promise<T>): Promise<T> {
    const caller = hostClient()
    if (!personalDevice(caller) || !/^[a-f0-9]{64}$/.test(hash)) throw new AdmissionRefusedError(RESUME)
    const dir = join(this.#root, digest(JSON.stringify([caller, hash])))
    return this.#serial(dir, async () => {
      await checkParents(join(dir, "file"))
      return run(dir)
    })
  }

  // Queue only operations on the same private file. Bound even the waiting calls, since each can hold a part.
  async #serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.#pending >= 64) throw new AdmissionRefusedError(RESUME)
    this.#pending++
    const result = (this.#tails.get(key) ?? Promise.resolve()).then(work)
    const tail = result.then(() => undefined, () => undefined)
    this.#tails.set(key, tail)
    try {
      return await result
    } catch (error) {
      if (error instanceof AdmissionRefusedError) throw error
      throw new AdmissionRefusedError(RESUME)
    } finally {
      this.#pending--
      if (this.#tails.get(key) === tail) this.#tails.delete(key)
    }
  }

  /** Deletes what nobody came back for in a day, at most once a day. */
  async clean() {
    const now = Date.now()
    if (now - this.#cleaned < DAY) return this.#cleanLater()
    this.#cleaned = now
    for await (const item of await opendir(this.#root)) {
      if (!item.isDirectory() || !/^[a-f0-9]{64}$/.test(item.name)) continue
      const dir = join(this.#root, item.name)
      const info = await existing(dir)
      if (!info) continue
      if (now - info.mtimeMs < DAY || this.#tails.has(dir)) {
        this.#cleanLater()
        continue
      }
      await this.#serial(dir, async () => {
        this.#plans.delete(dir)
        this.#sealed.delete(join(dir, "file"))
        await rm(dir, { recursive: true, force: true })
      })
    }
  }

  /** A host that stays up takes back what was left behind without waiting for another upload. */
  #cleanLater() {
    if (this.#cleaning) return
    this.#cleaning = true
    setTimeout(() => {
      this.#cleaning = false
      this.clean().catch((error: Error) => hostWarn("uploads", "old uploads weren't cleaned", { error: error.message }))
    }, DAY + 60_000).unref()
  }

  async receive(input: PromptUpload) {
    const command = PromptUploadSchema.parse(input)
    if (command.kind === "limits") {
      if (!personalDevice()) throw new AdmissionRefusedError(RESUME)
      return { bytes: PROMPT_FILE_BYTES }
    }
    return this.#exclusive(command.digest, async dir => {
      const path = "file"
      if (command.kind === "plan") {
        const { size, hashes } = command
        if (hashes.length !== Math.max(1, Math.ceil(size / PROMPT_CHUNK))) throw new AdmissionRefusedError(RESUME)
        const current = this.#plans.get(dir)
        if (current) {
          if (size !== current.size || hashes.some((hash, index) => current.hashes[index] !== hash))
            throw new AdmissionRefusedError(RESUME)
          return { missing: [...current.missing] }
        }
        await mkdir(dir, { recursive: true, mode: 0o700 })
        await this.clean()
        const now = new Date()
        await utimes(dir, now, now)
        const receiver = new ScratchReceiver(dir, join(dir, "records"),
          { select: [path], preview: false, overwrite: false }, new Set(), this.#capacity, PROMPT_CHUNK)
        const { compare } = await receiver.prepare([{ kind: "file", path, size, version: command.digest }])
        const offsets = hashes.map((_, i) => i * PROMPT_CHUNK)
        if (compare[0]) {
          const ranges = offsets.map(offset => ({ path, offset, size: Math.min(PROMPT_CHUNK, size - offset) }))
          for (let i = 0; i < ranges.length; i += 128)
            await receiver.verify(ranges.slice(i, i + 128), hashes.slice(i, i + 128))
        }
        const [file] = (await receiver.estimate()).files
        if (!file?.fit) throw new AdmissionRefusedError(SPACE)
        if (file.reuse.includes(-1)) {
          // Retention changes the inode's timestamps. Close the verified plan before another message can link it.
          await receiver.commit(async () => {}).write()
          return { missing: [] }
        }
        const missing = new Set(offsets.filter(offset => !file.reuse.includes(offset)))
        this.#plans.set(dir, { receiver, hashes, size, missing })
        if (this.#plans.size > 32) this.#plans.delete(this.#plans.keys().next().value!)
        return { missing: [...missing] }
      }
      const plan = this.#plans.get(dir)
      if (command.kind === "drop") {
        // A finished file may already be named by another message waiting to go, so it stays for the daily cleaning.
        if (!await existing(join(dir, path))) {
          this.#plans.delete(dir)
          await rm(dir, { recursive: true, force: true })
        }
        return { dropped: command.digest }
      }
      if (command.kind === "part") {
        const { offset, data } = command
        if (!plan) {
          // A delayed duplicate can follow another sender's finish. Acknowledge only the identical stored range.
          const file = join(dir, path)
          const info = await lstat(file)
          const size = Math.min(PROMPT_CHUNK, info.size - offset)
          if (offset % PROMPT_CHUNK || size <= 0 || !info.isFile() ||
              (await readRange(file, statKey(info), { path, size, offset })).toString("base64") !== data)
            throw new AdmissionRefusedError(RESUME)
          return { received: offset }
        }
        if (offset % PROMPT_CHUNK || offset >= Math.max(1, plan.size)) throw new AdmissionRefusedError(RESUME)
        if (!plan.missing.has(offset)) return { received: offset }
        const size = Math.min(PROMPT_CHUNK, plan.size - offset)
        try {
          const result = await plan.receiver.stage([{ path, offset, size }], [plan.hashes[offset / PROMPT_CHUNK]!], [data], async () => {})
          if (result.skipped.length) throw new AdmissionRefusedError(SPACE)
        } catch (error) {
          this.#plans.delete(dir)
          throw error
        }
        plan.missing.delete(offset)
        return { received: offset }
      }
      if (plan) {
        if (plan.missing.size) throw new AdmissionRefusedError(RESUME)
        this.#plans.delete(dir)
        await plan.receiver.commit(async () => {}).write()
      }
      // A caller can send individually valid pieces under an incorrect whole-file hash. Keep a
      // subsequent honest plan for that hash usable without waiting for the cleanup pass.
      try { await this.#verified(join(dir, path), command.digest) }
      catch (error) {
        if (plan) await rm(join(dir, path), { force: true })
        throw error
      }
      const now = new Date()
      await utimes(dir, now, now)
      return { ready: command.digest }
    })
  }

  async #verified(path: string, hash: string) {
    const info = await lstat(path)
    if (!info.isFile() || info.size > PROMPT_FILE_BYTES) throw new AdmissionRefusedError(RESUME)
    if (this.#sealed.get(path) === hash + statKey(info)) return info
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (statKey(await handle.stat()) !== statKey(info) || (await hashPromptFile(handle, info.size)).digest !== hash ||
          statKey(await handle.stat()) !== statKey(info)) throw new AdmissionRefusedError(RESUME)
    } finally { await handle.close() }
    this.#seal(path, hash, info)
    return info
  }

  /** Any write, rename or link to the file changes what `stat` says of it, so the next check hashes it again. */
  #seal(path: string, hash: string, info: Stats) {
    this.#sealed.delete(path)
    this.#sealed.set(path, hash + statKey(info))
    if (this.#sealed.size > 256) this.#sealed.delete(this.#sealed.keys().next().value!)
  }

  /** Publication and admission may be separated by a restart. Recheck the caller, and the bytes unless this run did. */
  async retain(hash: string, size: number, dest: string) {
    // Different authorized senders can publish the same asset name. Verify each one's own source first.
    return this.#serial(dest, () => this.#exclusive(hash, async dir => {
      const file = join(dir, "file")
      const info = await this.#verified(file, hash)
      if (info.size !== size) throw new AdmissionRefusedError(RESUME)
      const current = await existing(dest)
      if (!current) await link(file, dest)
      const saved = await lstat(dest)
      if (!saved.isFile()) throw new AdmissionRefusedError(RESUME)
      const linked = saved.ino === info.ino && saved.dev === info.dev
      if (!linked) await this.#verified(dest, hash)
      const now = new Date()
      await utimes(dest, now, now)
      // Linking and touching moved its times, never its bytes: another message with this file needn't read it again.
      if (linked && saved.mtimeMs === info.mtimeMs) {
        this.#seal(dest, hash, await lstat(dest))
        this.#seal(file, hash, await lstat(file))
      }
      return dest
    }))
  }
}
