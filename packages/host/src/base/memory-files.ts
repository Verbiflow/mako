import { createHash, randomUUID } from "node:crypto"
import { lstatSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import { MEMORY_SCOPES, MemorySchema, type Memory, type MemoryScope } from "../contracts/memory.js"
import { withFileLockSync } from "./file-lock.js"
import { publishFileSync } from "./published-files.js"

/** Keep sync identity and provenance outside the editable document. A digest distinguishes an older host’s edits from the generated copy. */
export const MemoryFilesSchema = z.lazy(() => z.array(z.object({
  scope: z.enum(MEMORY_SCOPES),
  folder: z.string().min(1).optional(),
  digest: z.string(),
  generation: z.uuid(),
})))
type Document = z.infer<typeof MemoryFilesSchema>[number]
type Home = { scope: MemoryScope; folder?: string }
const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const privateFile = { mode: 0o600, dirMode: 0o700 }

/** A new profile may have neither file. Existing documents without their index need recovery. */
export function memoryIndexPath(root: string): string | undefined {
  const path = join(root, "rule-layers.json")
  const index = lstatSync(path, { throwIfNoEntry: false })
  if (index && !index.isFile()) throw new Error("Use a regular rule-layers.json file.")
  if (!index && lstatSync(join(root, "memory"), { throwIfNoEntry: false })) throw new Error("Restore the missing memory index.")
  return index ? path : undefined
}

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

const PendingSchema = z.lazy(() => z.object({
  before: z.string(), after: z.string(),
  writes: z.array(z.object({
    scope: z.enum(MEMORY_SCOPES), folder: z.string().optional(),
    previous: z.string().optional(), digest: z.string(),
  })),
}))

/** The index is committed last. Roll back only our exact unpublished bytes, never another editor's work. */
function recover(root: string): void {
  const pending = join(root, "memory-pending.json")
  const info = lstatSync(pending, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid memory journal.")
  const record = PendingSchema.parse(JSON.parse(readFileSync(pending, "utf8")))
  const current = hash(readFileSync(join(root, "rule-layers.json"), "utf8"))
  if (current !== record.after) {
    if (current !== record.before) throw new Error("Resolve interrupted memory changes before syncing.")
    for (const item of record.writes) {
      const target = memoryPath(root, item)
      const text = readDocument(root, target)?.text
      if (text === item.previous) continue
      if (text === undefined || hash(text) !== item.digest) throw new Error("MEMORY.md changed during recovery.")
      if (item.previous === undefined) rmSync(target)
      else publishFileSync(target, item.previous, privateFile)
    }
  }
  rmSync(pending)
}

export function recoverMemoryWrite(root: string): void {
  if (lstatSync(join(root, "memory-pending.json"), { throwIfNoEntry: false })) {
    withFileLockSync(join(root, "rule-layers.json.lock"), () => recover(resolve(root)))
  }
}

function lineEndings(value: string): string {
  return value.replaceAll("\r\n", "\n")
}

function section(memory: Memory): string {
  // Topic identity includes the exact line break on older hosts. Escape both characters independently.
  const topic = memory.topic.replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\n", "\\n")
  const body = lineEndings(memory.lesson).replace(/^(\\*## )/gm, "\\$1")
  return `## ${topic}\n\n${body}\n`
}

function parseDocument(doc: Document, text: string, at: number, previous: Memory[]): Memory[] {
  const entries = new Map(previous.map(item => [item.topic.toLowerCase(), item]))
  if (!text.trim()) return []
  const [before = "", ...sections] = lineEndings(text).split(/^## /m)
  if (before.trim()) throw new Error("Use a ## topic heading above each lesson in MEMORY.md.")
  const seen = new Set<string>()
  return sections.map(block => {
    const [heading = "", ...lines] = block.split("\n")
    const topic = heading.trim().replace(/\\([rn\\])/g, (_, char: string) => char === "n" ? "\n" : char === "r" ? "\r" : "\\")
    const lesson = lines.join("\n").trim().replace(/^\\(\\*## )/gm, "$1")
    const key = topic.toLowerCase()
    if (seen.has(key)) throw new Error("Each MEMORY.md topic needs a unique heading.")
    seen.add(key)
    const original = entries.get(key)
    const home = { scope: doc.scope, ...(doc.folder && { folder: doc.folder }) }
    const id = hash(JSON.stringify([doc.generation, key]))
    if (original && lineEndings(original.lesson) === lesson && original.topic === topic) return original
    // An editor changed the words. A quote or attribution for the former text must not follow them.
    return MemorySchema.parse({ ...home, topic, lesson, id: original?.id ?? id, savedAt: original?.savedAt ?? at, confirmedAt: at })
  })
}

export interface Layers {
  memories: unknown[]
  memoryFiles?: Document[]
}

/** Only a profile from before Markdown may omit its list. A damaged index must never imply deletion. */
export function memoryProjection<T extends Partial<Layers>>(file: T, context: z.RefinementCtx): T & Layers {
  if (file.memoryFiles && !file.memories) {
    context.addIssue({ code: "custom", message: "Restore the missing memory list." })
    return z.NEVER
  }
  return { ...file, memories: file.memories ?? [] }
}

/** One read of the account's index and files. A later write must still be based on those exact bytes. */
export class MemoryFiles {
  readonly #root: string
  readonly #index: string | undefined
  readonly #read = new Map<string, string>()
  readonly #rendered = new Map<string, string>()
  readonly #homes = new Map<string, Home>()
  #original?: string
  needsProjection = false

  constructor(root: string, index: string | undefined) {
    this.#root = resolve(root)
    this.#index = index
  }

  read(file: Layers): Memory[] {
    if (lstatSync(join(this.#root, "memory-pending.json"), { throwIfNoEntry: false })) throw new Error("Memory publication in progress.")
    const memories: Memory[] = []
    const pending = new Map<string, Memory[]>()
    for (const raw of file.memories) {
      const item = MemorySchema.parse(raw)
      if (item.supersededBy) {
        memories.push(item)
        continue
      }
      const path = memoryPath(this.#root, item)
      const group = pending.get(path) ?? []
      group.push(item)
      pending.set(path, group)
    }
    for (const doc of file.memoryFiles ?? []) {
      const path = memoryPath(this.#root, doc)
      const disk = readDocument(this.#root, path)
      if (!disk || this.#read.has(path)) throw new Error("Missing or duplicate MEMORY.md. Restore the file before editing memories.")
      this.#read.set(path, disk.text)
      this.#homes.set(path, { scope: doc.scope, folder: doc.folder })
      const prior = pending.get(path) ?? []
      pending.delete(path)
      const copy = prior.map(section).join("\n")
      // A matching generation proves that no editor touched the document. This also recovers
      // older renderings where distinct line breaks produced identical headings.
      const olderEdited = hash(copy) !== doc.digest
      if (olderEdited && hash(disk.text) === doc.digest) {
        this.#rendered.set(path, disk.text)
        this.needsProjection = true
        memories.push(...prior)
        continue
      }
      const items = parseDocument(doc, disk.text, disk.at, prior)
      const rendered = items.map(section).join("\n")
      this.#rendered.set(path, rendered)
      const edited = hash(rendered) !== doc.digest
      if (olderEdited && edited && copy !== rendered) throw new Error("Both MEMORY.md and an older Mako changed this scope. Resolve the conflicting edits first.")
      this.needsProjection ||= olderEdited || edited
      memories.push(...(olderEdited ? prior : items))
    }
    if (file.memoryFiles && pending.size) this.needsProjection = true
    for (const items of pending.values()) memories.push(...items)
    this.#original = JSON.stringify(memories)
    return memories
  }

  write(file: Layers): void {
    const path = join(this.#root, "rule-layers.json")
    withFileLockSync(path + ".lock", () => {
      recover(this.#root)
      const current = lstatSync(path, { throwIfNoEntry: false }) ? readFileSync(path, "utf8") : undefined
      if (current !== this.#index) throw new Error("Saved rules changed. Read them again before editing.")
      if (!this.needsProjection && this.#original === JSON.stringify(file.memories)) {
        // A rules-only edit must not migrate, reformat or overwrite any memory.
        publishFileSync(path, JSON.stringify(file, null, 2) + "\n", privateFile)
        return
      }
      this.publish(file, path)
    })
  }

  private publish(file: Layers, path: string): void {
    const groups = new Map([...this.#homes].map(([path, home]) => [path, { home, items: new Array<Memory>() }]))
    for (const raw of file.memories) {
      const memory = MemorySchema.parse(raw)
      if (memory.supersededBy) continue
      const path = memoryPath(this.#root, memory)
      const group = groups.get(path) ?? { home: { scope: memory.scope, folder: memory.folder }, items: [] }
      group.items.push(memory)
      groups.set(path, group)
    }
    const documents: Document[] = []
    const writes = new Map<string, string>()
    for (const [path, { home, items }] of groups) {
      const text = items.map(section).join("\n")
      // Existing entries keep their IDs. Newly typed topics must never reuse IDs from a detached project.
      const doc = { ...home, generation: randomUUID(), digest: hash(text) }
      // Verify every section and its identity before publishing any file in this save.
      const checked = parseDocument(doc, text, 0, items)
      if (checked.length !== items.length || checked.some((item, index) => item !== items[index])) {
        throw new Error("A lesson cannot be stored without changing its text.")
      }
      documents.push(doc)
      if (text !== this.#rendered.get(path)) writes.set(path, text)
    }
    const next = { ...file, memoryFiles: documents }
    for (const target of new Set([...this.#read.keys(), ...writes.keys()])) {
      if (readDocument(this.#root, target)?.text !== this.#read.get(target)) throw new Error("MEMORY.md changed. Read it again before editing.")
    }
    const output = JSON.stringify(next, null, 2) + "\n"
    const pending = join(this.#root, "memory-pending.json")
    if (writes.size) {
      const before = this.#index ?? JSON.stringify({ version: 1, folders: {}, memories: [] })
      if (this.#index === undefined) publishFileSync(path, before, { ...privateFile, exclusive: true })
      const journal = {
        before: hash(before), after: hash(output),
        writes: [...writes].map(([target, text]) => ({ ...groups.get(target)!.home, previous: this.#read.get(target), digest: hash(text) })),
      }
      publishFileSync(pending, JSON.stringify(journal), { ...privateFile, exclusive: true })
    }
    try {
      for (const [target, text] of writes) {
        if (readDocument(this.#root, target)?.text !== this.#read.get(target)) throw new Error("MEMORY.md changed while saving.")
        publishFileSync(target, text, { ...privateFile, exclusive: !this.#read.has(target) })
      }
      for (const [target, text] of writes) {
        if (readDocument(this.#root, target)?.text !== text) throw new Error("Check the edited MEMORY.md before saving.")
      }
      publishFileSync(path, output, privateFile)
    } finally {
      if (writes.size) recover(this.#root)
    }
  }
}
