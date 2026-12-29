import { createHash } from "node:crypto"
import { z } from "zod"
import type { Memory } from "../contracts/memory.js"

export const WritersSchema = z.lazy(() => z.record(z.string(), z.object({
  original: z.string().optional(),
  editor: z.string().optional(),
  // A synced editor can be displayed but never proves this device made another edit.
  accountEditor: z.string().optional(),
  revision: z.string().optional(),
})))
export type Writers = z.infer<typeof WritersSchema>

/** Private comparisons only. A changed enrollment, a machine snapshot or a manual edit proves no device identity. */
export function writerKey(memory: Memory, device?: string, edit = false): string {
  return createHash("sha256").update(JSON.stringify([
    memory.id, memory.scope, memory.folder, memory.savedAt, device, ...(edit ? [memory.topic, memory.lesson, memory.confirmedAt] : []),
  ])).digest("hex")
}
