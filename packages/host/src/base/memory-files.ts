import { createHash } from "node:crypto"
import { lstatSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import { MEMORY_SCOPES, MemorySchema, type Memory, type MemoryScope } from "../contracts/memory.js"
import { withFileLockSync } from "./file-lock.js"
import { publishFileSync } from "./published-files.js"

/** Keep sync identity and provenance outside the editable document. Only Markdown has the active text. */
export const MemoryFilesSchema = z.lazy(() => z.array(z.object({
  scope: z.enum(MEMORY_SCOPES),
  folder: z.string().min(1).optional(),
  entries: z.record(z.string(), z.object({ digest: z.string(), metadata: z.record(z.string(), z.unknown()) })),
})))
type Document = z.infer<typeof MemoryFilesSchema>[number]
type Home = { scope: MemoryScope; folder?: string }
const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const privateFile = { mode: 0o600, dirMode: 0o700 }

export function memoryPath(root: string, home: Home): string {
  if (home.scope === "you") return join(root, "memory", "you", "MEMORY.md")
  if (!home.folder) throw new Error("A project memory needs a folder.")
  return join(root, "memory", home.scope, hash(home.folder), "MEMORY.md")
}

/** A missing or linked file is never a request to erase or import another scope. */
function readDocument(root: string, path: string) {
  for (let folder = dirname(path); folder !== root; folder = dirname(folder)) {
    if (dirname(folder) === folder) throw new Error("Invalid memory folder.")
    const info = lstatSync(folder, { throwIfNoEntry: false })
    if (info && !info.isDirectory()) throw new Error("Use a private directory for MEMORY.md.")
  }
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile() || info.nlink !== 1) throw new Error("Use a regular private file for MEMORY.md.")
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)), at: Math.floor(info.mtimeMs) }
}

function section(memory: Memory): string {
  const topic = memory.topic.replaceAll("\\", "\\\\").replaceAll("\n", "\\n")
  const body = memory.lesson.replace(/^(\\*## )/gm, "\\$1")
  return `## ${topic}\n\n${body}\n`
}

function parseDocument(doc: Document, text: string, at: number): Memory[] {
  if (!text.trim()) return []
  const [before = "", ...sections] = text.replaceAll("\r\n", "\n").split(/^## /m)
  if (before.trim()) throw new Error("Use a ## topic heading above each lesson in MEMORY.md.")
  const seen = new Set<string>()
  return sections.map(block => {
    const [heading = "", ...lines] = block.split("\n")
    const topic = heading.trim().replace(/\\([n\\])/g, (_, char: string) => char === "n" ? "\n" : "\\")
    const lesson = lines.join("\n").trim().replace(/^\\(\\*## )/gm, "$1")
    const key = hash(topic.toLowerCase())
    if (seen.has(key)) throw new Error("Each MEMORY.md topic needs a unique heading.")
    seen.add(key)
    const prior = doc.entries[key]
    const home = { scope: doc.scope, ...(doc.folder && { folder: doc.folder }) }
    const id = hash(JSON.stringify([doc.scope, doc.folder, key]))
    const original = prior && MemorySchema.parse({ ...prior.metadata, ...home, topic, lesson })
    if (original && prior?.digest === hash(lesson)) return original
    // An editor changed the words. A quote or attribution for the former text must not follow them.
    return MemorySchema.parse({ ...home, topic, lesson, id: original?.id ?? id, savedAt: original?.savedAt ?? at, confirmedAt: at })
  })
}

interface Layers {
  version: 1 | 2
  memories: unknown[]
  memoryFiles?: Document[]
}

/** One read of the account's index and files. A later write must still be based on those exact bytes. */
export class MemoryFiles {
  readonly #root: string
  readonly #index: string | undefined
  readonly #read = new Map<string, string>()
  readonly #rendered = new Map<string, string>()
  readonly #homes = new Map<string, Home>()
  #original?: string

  constructor(root: string, index: string | undefined) {
    this.#root = resolve(root)
    this.#index = index
  }

  read(file: Pick<Layers, "memories" | "memoryFiles">): unknown[] {
    const memories = [...file.memories]
    // A partially understood legacy row must never disappear through a later rewrite.
    for (const row of memories) MemorySchema.parse(row)
    for (const doc of file.memoryFiles ?? []) {
      const path = memoryPath(this.#root, doc)
      const disk = readDocument(this.#root, path)
      if (!disk || this.#read.has(path)) throw new Error("Missing or duplicate MEMORY.md. Restore the file before editing memories.")
      this.#read.set(path, disk.text)
      this.#homes.set(path, { scope: doc.scope, folder: doc.folder })
      const items = parseDocument(doc, disk.text, disk.at)
      this.#rendered.set(path, items.map(section).join("\n"))
      memories.push(...items)
    }
    this.#original = JSON.stringify(memories)
    return memories
  }

  write(file: Layers): void {
    const path = join(this.#root, "rule-layers.json")
    withFileLockSync(path + ".lock", () => {
      const current = lstatSync(path, { throwIfNoEntry: false }) ? readFileSync(path, "utf8") : undefined
      if (current !== this.#index) throw new Error("Saved rules changed. Read them again before editing.")
      if (this.#original === JSON.stringify(file.memories)) {
        // A rules-only edit must not migrate, reformat or overwrite any memory.
        const saved = file.memoryFiles ? { ...file, memories: file.memories.filter(raw => MemorySchema.parse(raw).supersededBy) } : file
        publishFileSync(path, JSON.stringify(saved, null, 2) + "\n", privateFile)
        return
      }
      this.publish(file, path)
    })
  }

  private publish(file: Layers, path: string): void {
    const groups = new Map([...this.#homes].map(([path, home]) => [path, { home, items: new Array<Memory>() }]))
    const history: unknown[] = []
    for (const raw of file.memories) {
      const memory = MemorySchema.parse(raw)
      if (memory.supersededBy) {
        history.push(raw)
        continue
      }
      const path = memoryPath(this.#root, memory)
      const group = groups.get(path) ?? { home: { scope: memory.scope, folder: memory.folder }, items: [] }
      group.items.push(memory)
      groups.set(path, group)
    }
    const documents: Document[] = []
    const writes = new Map<string, string>()
    for (const [path, { home, items }] of groups) {
      const entries: Document["entries"] = {}
      for (const { topic, lesson, ...metadata } of items) {
        const key = hash(topic.toLowerCase())
        if (entries[key]) throw new Error("Resolve duplicate memory topics before editing.")
        entries[key] = { digest: hash(lesson), metadata }
      }
      documents.push({ ...home, entries })
      const text = items.map(section).join("\n")
      if (text !== this.#rendered.get(path)) writes.set(path, text)
    }
    // Version one readers must refuse to write instead of syncing a spurious mass deletion.
    const next = documents.length ? { ...file, version: 2, memories: history, memoryFiles: documents } : file
    for (const target of new Set([...this.#read.keys(), ...writes.keys()])) {
      if (readDocument(this.#root, target)?.text !== this.#read.get(target)) throw new Error("MEMORY.md changed. Read it again before editing.")
    }
    const published: string[] = []
    try {
      for (const [target, text] of writes) {
        publishFileSync(target, text, { ...privateFile, exclusive: !this.#read.has(target) })
        published.push(target)
      }
      publishFileSync(path, JSON.stringify(next, null, 2) + "\n", privateFile)
    } catch (error) {
      for (const target of published) {
        if (readDocument(this.#root, target)?.text !== writes.get(target)) continue
        const prior = this.#read.get(target)
        if (prior === undefined) rmSync(target)
        else publishFileSync(target, prior, privateFile)
      }
      throw error
    }
  }
}
