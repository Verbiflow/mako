import { fuzzy } from "@/lib/fuzzy"
import type { HarnessModel } from "@/lib/types"

/**
 * A harness's models in a picker's order: as the harness lists them; with a query, the ones that match it, best
 * first, by name, id, alias or description. The desk's picker and the phone's sheet list them alike.
 */
export function rankModels(models: HarnessModel[], query: string): HarnessModel[] {
  const term = query.trim()
  if (!term) return models
  return models
    .flatMap((model) => {
      const match = fuzzy(
        term,
        `${model.label} ${model.id} ${model.launchId ?? ""} ${(model.aliases ?? []).join(" ")} ${model.description ?? ""}`
      )
      return match ? [{ model, score: match.score }] : []
    })
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.model)
}
