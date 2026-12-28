import { createHash, randomUUID } from "node:crypto"
import { lstatSync, readFileSync, renameSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import { MEMORY_SCOPES, MemorySchema, type Memory, type MemoryScope } from "../contracts/memory.js"
import { withFileLockSync } from "./file-lock.js"
import { publishFileSync, syncFolderSync } from "./published-files.js"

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
  return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path)), at: Math.floor(info.mtimeMs) }
}

const WriteSchema = z.lazy(() => z.object({
  scope: z.enum(MEMORY_SCOPES), folder: z.string().optional(),
  previous: z.string().optional(), digest: z.string(),
}))
type Write = z.infer<typeof WriteSchema>

// Older hosts must stop on a new journal. They would replace the editor's file during rollback.
const PendingSchema = z.lazy(() => {
  const index = { before: z.string(), after: z.string() }
  return z.union([
    z.object({ ...index, writes: z.array(WriteSchema) }),
    z.object({ ...index, transaction: z.uuid(), changes: z.array(WriteSchema.and(z.object({ next: z.string() }))) }),
  ])
})

const exclusive = { ...privateFile, exclusive: true }
const conflict = () => new Error("Compare MEMORY.md with memory-pending.json and the captured copies before resuming memory edits.")

// The index lock serializes Mako, but an editor can replace a document at any instant.
// Move the actual entry aside before inspecting it. Only ever fill a vacant public name.
function capture(root: string, target: string, saved: string): string {
  if (lstatSync(saved, { throwIfNoEntry: false })) throw conflict()
  renameSync(target, saved)
  syncFolderSync(dirname(target))
  const copy = readDocument(root, saved)
  if (!copy) throw conflict()
  return copy.text
}

function restore(root: string, target: string, text: string) {
  if (readDocument(root, target) === undefined) publishFileSync(target, text, exclusive)
  if (readDocument(root, target)?.text !== text) throw conflict()
}

function rollback(root: string, target: string, item: Write, saved: string | undefined, removed: string) {
  const previous = saved && readDocument(root, saved)
  const displaced = readDocument(root, removed)
  const current = readDocument(root, target)
  if (displaced) {
    // We died after taking the unpublished document away, possibly after restoring its predecessor.
    if (hash(displaced.text) !== item.digest) restore(root, target, displaced.text)
    else if (item.previous !== undefined) restore(root, target, item.previous)
    return
  }
  if (previous && previous.text !== item.previous) {
    restore(root, target, previous.text)
    return
  }
  if (current?.text === item.previous) return
  if (!current) {
    // A missing name can also mean an editor deleted our publication. Never undo that by guessing.
    throw conflict()
  }
  if (hash(current.text) !== item.digest || (saved && item.previous !== undefined && !previous)) return
  const text = capture(root, target, removed)
  if (hash(text) !== item.digest) restore(root, target, text)
  else if (item.previous !== undefined) restore(root, target, item.previous)
}

/** Keep the entire journal until every scope has recovered. A retry can resume after any capture. */
function recover(root: string): void {
  const pending = join(root, "memory-pending.json")
  const info = lstatSync(pending, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid memory journal.")
  const record = PendingSchema.parse(JSON.parse(readFileSync(pending, "utf8")))
  const current = hash(readFileSync(join(root, "rule-layers.json"), "utf8"))
  if (current !== record.after && current !== record.before) throw conflict()
  const cleanup: string[] = []
  for (const item of "changes" in record ? record.changes : record.writes) {
    const target = memoryPath(root, item)
    const saved = "transaction" in record ? target + "." + record.transaction : undefined
    const removed = (saved ?? target + "." + hash(record.before)) + ".rollback"
    if (current !== record.after) rollback(root, target, item, saved, removed)
    if (saved) {
      const prior = readDocument(root, saved)
      if (prior && prior.text !== item.previous && readDocument(root, target)?.text !== prior.text) throw conflict()
      if (prior) cleanup.push(saved)
    }
    const displaced = readDocument(root, removed)
    if (displaced && hash(displaced.text) !== item.digest && readDocument(root, target)?.text !== displaced.text) throw conflict()
    if (displaced) cleanup.push(removed)
  }
  for (const file of cleanup) rmSync(file)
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
    const transaction = randomUUID()
    if (writes.size) {
      const before = this.#index ?? JSON.stringify({ version: 1, folders: {}, memories: [] })
      if (this.#index === undefined) publishFileSync(path, before, exclusive)
      const journal = {
        before: hash(before), after: hash(output),
        transaction,
        changes: [...writes].map(([target, text]) => ({ ...groups.get(target)!.home, previous: this.#read.get(target), next: text, digest: hash(text) })),
      }
      publishFileSync(pending, JSON.stringify(journal), exclusive)
    }
    try {
      for (const [target, text] of writes) {
        if (readDocument(this.#root, target)?.text !== this.#read.get(target)) throw new Error("MEMORY.md changed while saving.")
        if (this.#read.has(target) && capture(this.#root, target, target + "." + transaction) !== this.#read.get(target)) {
          throw new Error("MEMORY.md changed while saving.")
        }
        publishFileSync(target, text, exclusive)
      }
      for (const [target, text] of new Map([...this.#read, ...writes])) {
        if (writes.has(target) && this.#read.has(target) && readDocument(this.#root, target + "." + transaction)?.text !== this.#read.get(target)) throw conflict()
        if (readDocument(this.#root, target)?.text !== text) throw new Error("Check the edited MEMORY.md before saving.")
      }
      publishFileSync(path, output, privateFile)
    } finally {
      if (writes.size) recover(this.#root)
    }
  }
}
