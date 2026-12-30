import { z } from "zod"

/** The fields of a call that say whether it's a read-only mode (`readsOnly`), as a hook or permission request carries them. */
export const ReadModeFieldsSchema = z.lazy(() => z.looseObject({
  action: z.json().optional(),
  guide: z.json().optional(),
  recipe: z.json().optional(),
  version: z.json().optional(),
  theme: z.json().optional(),
  custom: z.json().optional(),
  background: z.json().optional(),
  sidebar: z.json().optional(),
  look: z.json().optional(),
  save: z.json().optional(),
}))
export type ReadModeFields = z.infer<typeof ReadModeFieldsSchema>

/**
 * Whether a call of one of these tools only reads, in the mode of it that does what a merged read-only tool did: it
 * asks nobody, at any access, as the read-only tool it replaced never did (`asksNobody`, `readOnlyMakoOption`).
 */
export function readsOnly(tool: string, call: ReadModeFields): boolean {
  if (tool === "wait") return call.action === "hold"
  if (tool === "recipe_save") return call.guide !== undefined && call.recipe === undefined && call.version === undefined
  if (tool === "appearance_set") return [call.theme, call.custom, call.background, call.sidebar, call.look, call.save].every((field) => field === undefined)
  return false
}
