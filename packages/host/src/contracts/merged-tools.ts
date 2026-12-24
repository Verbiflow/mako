import { z } from "zod"

/**
 * `mako` tools merged into another as one of its modes, or split in two, by old name: the tool each became and the call
 * that does what it did. Every name here still answers a call as it always did, and none is listed: a harness session that listed
 * the tools before the merge, or a model that met an old name in its transcript, still reaches it, while a new
 * listing pays for one tool, not two. The names go at `MERGED_TOOLS_KEPT_UNTIL_LINK`.
 */
export const MERGED_TOOLS: ReadonlyMap<string, { into: string; as: string }> = new Map([
  ["agents_wait", { into: "wait", as: "wait with action hold" }],
  ["app_restart", { into: "app_start", as: "app_start with restart true" }],
  ["app_probe", { into: "app_status", as: "app_status with probe true" }],
  ["appearance_get", { into: "appearance_set", as: "appearance_set naming nothing to change" }],
  ["recipe_guide", { into: "recipe_save", as: "recipe_save with guide" }],
  ["thread_history", { into: "thread_read", as: "thread_search with its query, thread_read for every other action" }],
])

/**
 * The link version whose builds no longer answer `MERGED_TOOLS`' old names. Raised past it, `test:tool-budget` fails
 * until they're removed: every build from before the merge has then been replaced by one that never listed them.
 */
export const MERGED_TOOLS_KEPT_UNTIL_LINK = 46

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
