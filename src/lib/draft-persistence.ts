import { z } from "zod"
import { toast } from "sonner"
import type { Attachment } from "./attachments"
import { ContextDetailSchema, FeedbackSchema } from "./context-detail"

export const SavedAttachmentSchema = z.object({
  id: z.string(),
  index: z.number(),
  name: z.string(),
  reference: z.string().optional(),
  contextLabel: z.string().optional(),
  origin: z.enum(["terminal", "git-conflicts", "pull-request", "window"]).optional(),
  window: z.object({ app: z.string(), title: z.string(), icon: z.string().max(32_000).optional() }).optional(),
  mimeType: z.string(),
  size: z.number().nonnegative().optional(),
  kind: z.enum(["image", "text", "binary"]),
  stagedPath: z.string().optional(),
  contextPath: z.string().optional(),
  error: z.string().optional(),
  detail: ContextDetailSchema.optional(),
  feedback: FeedbackSchema.optional(),
})
let warned = false
const unsaved = new Map<string, string>()

/** Writers that hold changes back for a moment (`drafts-writer.ts`): quitting and updating write what they hold first. */
const flushers = new Set<() => void>()
export function onDraftsFlush(flush: () => void): void {
  flushers.add(flush)
}

export function assertDraftsSaved(): void {
  for (const flush of flushers) flush()
  for (const [key, value] of unsaved) {
    try {
      if (!globalThis.localStorage) throw new Error("Draft storage is unavailable")
      globalThis.localStorage.setItem(key, value)
      unsaved.delete(key)
    } catch { throw new Error("A draft could not be saved. Mako stayed open. Copy your draft somewhere safe or free local storage before closing.") }
  }
}
/** Where `key` is kept: a side-by-side preview keeps its own. */
export function storageKey(key: string): string {
  const preview = new URLSearchParams(globalThis.location?.search).get("preview")
  return preview ? `mako.preview.${preview}.${key}` : key
}
export function writeDraftStorage(key: string, value: string): boolean {
  const target = storageKey(key)
  unsaved.set(target, value)
  try {
    if (!globalThis.localStorage) return false
    globalThis.localStorage.setItem(target, value)
    unsaved.delete(target)
    return true
  } catch {
    if (!warned) {
      warned = true
      toast.error(
        "This draft is kept in memory, but could not be saved for reopening"
      )
    }
    return false
  }
}
export function readDraftStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(storageKey(key)) ?? null
  } catch {
    return null
  }
}
export function savedAttachment(item: Attachment) {
  const saved = SavedAttachmentSchema.parse(item)
  if (item.pending || (!item.stagedPath && !(item.kind === "text" && item.detail)))
    saved.error =
      "This file was not fully staged before closing. Attach it again."
  return saved
}

const KEY = "mako.attachment-drafts.v1"
export function readAttachmentDrafts(): Record<string, Attachment[]> {
  const raw = readDraftStorage(KEY)
  if (!raw) return {}
  try {
    return z
      .record(z.string(), z.array(SavedAttachmentSchema))
      .parse(JSON.parse(raw))
  } catch {
    return {}
  }
}
/** The keys holding attached files, read again only when storage changed: a restart asks once per listed Session. */
let keysOf: { raw: string | null; keys: ReadonlySet<string> } | undefined
export function attachmentDraftKeys(): ReadonlySet<string> {
  const raw = readDraftStorage(KEY)
  if (keysOf?.raw !== raw) {
    const buckets = raw ? readAttachmentDrafts() : {}
    keysOf = { raw, keys: new Set(Object.keys(buckets).filter((key) => buckets[key]?.length)) }
  }
  return keysOf.keys
}
export function writeAttachmentDrafts(
  buckets: Record<string, Attachment[]>
): void {
  writeDraftStorage(
    KEY,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(buckets).map(([key, items]) => [
          key,
          items.map(savedAttachment),
        ])
      )
    )
  )
}
