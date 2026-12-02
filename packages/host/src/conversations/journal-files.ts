import { mkdirSync, readdirSync } from "node:fs"
import { z } from "zod"

const UuidSchema = z.string().uuid()

/** Every conversation whose journal is saved under `root`, by its ID (`<id>.sqlite`). */
export function journalIds(root: string): string[] {
  mkdirSync(root, { recursive: true })
  return readdirSync(root).flatMap((name) => {
    if (!name.endsWith(".sqlite")) return []
    const id = UuidSchema.safeParse(name.slice(0, -7))
    return id.success ? [id.data] : []
  })
}
