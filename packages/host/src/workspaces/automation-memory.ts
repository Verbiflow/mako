import { createHash, randomUUID } from "node:crypto"
import { type BigIntStats, lstatSync } from "node:fs"
import { lstat, mkdir, open, rename } from "node:fs/promises"
import { join } from "node:path"
import { withFileLock } from "../base/file-lock.js"
import { clearStaged, publishFile } from "../base/published-files.js"
import type { AutomationMemoryPage, AutomationRunInput } from "../contracts/thread-tools.js"

const PAGE = 8192
const PRIVATE = { dirMode: 0o700, mode: 0o600 }
const conflict = "Memory changed. Read memory again and reapply the edit to the new revision."

/** Lengths, offsets and literal matches all use JavaScript string indices. */
function boundary(text: string, offset: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= text.length && !(text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff)
}

function stamp(info: BigIntStats): string {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/")
}

async function infoOf(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

export async function readPrivate(path: string, recover = false) {
  let info = await infoOf(path)
  if (!info) return undefined
  // An exclusive publish links the staged file into place before removing its staging name.
  if (recover && info.nlink > 1n) {
    await clearStaged(path)
    info = await lstat(path, { bigint: true })
  }
  if (!info.isFile() || info.nlink !== 1n) throw new Error("Automation memory needs a private regular file.")
  const handle = await open(path, "r")
  try {
    const before = stamp(info)
    if (before !== stamp(await handle.stat({ bigint: true }))) throw new Error(conflict)
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await handle.readFile())
    if (before !== stamp(await lstat(path, { bigint: true }))) throw new Error(conflict)
    return { text, at: Number(info.mtimeMs), stamp: before }
  } finally {
    await handle.close()
  }
}

/** No input from an automation becomes a path component, including Windows device names. */
export function memoryPath(folder: string, project: string, id: string): string {
  const key = createHash("sha256").update(JSON.stringify([project, id])).digest("hex")
  return join(folder, "memory-v1", key + ".md")
}

async function directory(folder: string, create: boolean) {
  const dir = join(folder, "memory-v1")
  if (create) await mkdir(dir, { mode: 0o700, recursive: true })
  const info = await infoOf(dir)
  if (!info) return false
  if (!info.isDirectory()) throw new Error("Automation memory needs a private directory.")
  return true
}

/** Diagnostics run without a host and must also see a downgrade's inline notes. */
export async function remembered(folder: string, project: string, id: string, legacy?: string): Promise<string> {
  const file = await directory(folder, false) ? await readPrivate(memoryPath(folder, project, id)) : undefined
  if (!file) return legacy ?? ""
  return legacy && legacy !== file.text ? file.text + "\n" + legacy : file.text
}

/** Keep removed notes privately, under a name no automation ID resolves to. */
export async function archiveMemory(folder: string, project: string, id: string) {
  if (!await directory(folder, false)) return
  const path = memoryPath(folder, project, id)
  await withFileLock(path + ".lock", async () => {
    if (await infoOf(path)) await rename(path, path + "." + randomUUID() + ".retired.md")
  })
}

export function edit(current: string, find: string | undefined, text: string) {
  if (find === "") return current + text
  if (find === undefined) {
    if (current.length > PAGE) throw new Error("For multi-page memory supply find, or an empty find to append.")
    return text
  }
  const at = current.indexOf(find)
  if (at < 0 || current.lastIndexOf(find) !== at) throw new Error("Use a find string that occurs exactly once in memory.")
  return current.slice(0, at) + text + current.slice(at + find.length)
}

export interface MemoryOwner {
  folder: string
  project: string
  id: string
  request: string
  check?(): void
  legacy(): { text: string; at: number } | undefined
  retireLegacy(): Promise<void>
}

/** The Markdown must be durable before state drops its inline copy, and state durable before any edit. */
export async function automationMemory(owner: MemoryOwner, input: AutomationRunInput): Promise<AutomationMemoryPage> {
  const { folder, project, id, request } = owner
  const path = memoryPath(folder, project, id)
  if (!await directory(folder, true)) throw new Error(conflict)
  return withFileLock(path + ".lock", async () => {
    owner.check?.()
    let file = await readPrivate(path, true)
    owner.check?.()
    const legacy = owner.legacy()
    if (legacy !== undefined) {
      if (file && file.text !== legacy.text) throw new Error("An older host changed inline notes. Reconcile state.json with the Markdown file before continuing.")
      if (!file) {
        await publishFile(path, valid(legacy.text), { ...PRIVATE, exclusive: true, modified: new Date(legacy.at), beforePlace: owner.check })
        file = await readPrivate(path)
        if (file?.text !== legacy.text) throw new Error(conflict)
      }
      owner.check?.()
      await owner.retireLegacy()
      owner.check?.()
    }
    const revision = () => createHash("sha256").update(JSON.stringify([path, request, file?.stamp])).update(file?.text ?? "").digest("hex")
    const offset = input.offset ?? 0
    if ((input.action === "memory_edit" || offset !== 0 || input.revision !== undefined) && input.revision !== revision()) throw new Error(conflict)
    if (input.action === "memory_edit") {
      if (input.text === undefined || input.offset !== undefined) throw new Error("Supply text and revision to edit memory. Offset is for reads.")
      const next = valid(edit(file?.text ?? "", input.find, input.text))
      const before = file?.stamp
      await publishFile(path, next, {
        ...PRIVATE,
        exclusive: !file,
        beforePlace: () => {
          owner.check?.()
          if (before && stamp(lstatSync(path, { bigint: true })) !== before) throw new Error(conflict)
        },
      })
      file = await readPrivate(path)
      if (file?.text !== next) throw new Error(conflict)
    } else if (input.text !== undefined || input.find !== undefined) {
      throw new Error("Read memory first. Use memory_edit with its revision to write.")
    }
    const text = file?.text ?? ""
    return memoryPage(text, offset, revision(), file?.at)
  })
}

function valid(text: string): string {
  if (Buffer.from(text).toString() !== text) throw new Error("Automation memory requires valid Unicode.")
  return text
}

export function memoryPage(text: string, offset: number, revision: string, at?: number): AutomationMemoryPage {
  if (!boundary(text, offset)) throw new Error("Use the next offset returned by memory.")
  let end = Math.min(offset + PAGE, text.length)
  if (!boundary(text, end)) end--
  return { text: text.slice(offset, end), revision, total: text.length, ...(end < text.length && { next: end }), ...(at !== undefined && { at }) }
}
