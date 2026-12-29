import { fuzzyScore } from "@/lib/fuzzy"
import type { HarnessModel } from "@/lib/types"

// A catalog refresh replaces its model objects. Reuse their folded fields across keystrokes.
const fields = new WeakMap<HarnessModel, string>()

/**
 * A harness's models in a picker's order: as the harness lists them; with a query, the ones that match it, best
 * first, by name, id, alias or description. The desk's picker and the phone's sheet list them alike.
 */
export function rankModels(models: HarnessModel[], query: string): HarnessModel[] {
  const term = query.trim().toLowerCase()
  if (!term) return models
  const matches: { model: HarnessModel; score: number }[] = []
  for (const model of models) {
    let key = fields.get(model)
    if (key === undefined) {
      key = `${model.label} ${model.id} ${model.launchId ?? ""} ${(model.aliases ?? []).join(" ")} ${model.description ?? ""}`.toLowerCase()
      fields.set(model, key)
    }
    const score = fuzzyScore(term, key)
    if (score !== null) matches.push({ model, score })
  }
  return matches.sort((left, right) => right.score - left.score).map((entry) => entry.model)
}
