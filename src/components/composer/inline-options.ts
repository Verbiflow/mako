import type { ModelOption, ResolvedSessionSettings } from "@mako/sessions/settings"

/** Leave unknown settings and non-binary service tiers to the full options menu. */
export function inlineOptions(options: ModelOption[], resolved: ResolvedSessionSettings["options"]) {
  const reasoning = options.find((option) => option.role === "reasoning" && !option.disabledReason)
  const speed = options.find((option) => option.role === "speed" && !option.disabledReason)
  const effort = reasoning && resolved[reasoning.id]
  const level = reasoning?.kind === "select" && effort?.kind === "known"
    ? reasoning.values.findIndex((entry) => entry.value === effort.value) : -1
  const current = speed && resolved[speed.id]
  const pair = speed?.kind === "boolean" ? { on: true, off: false } : speed?.booleanValues
  const fast = speed && pair && current?.kind === "known" && (current.value === pair.on || current.value === pair.off)
    && (speed.kind === "boolean" || [pair.on, pair.off].every((value) => speed.values.some((entry) => entry.value === value)))
    ? { id: speed.id, on: current.value === pair.on, next: current.value === pair.on ? pair.off : pair.on } : undefined
  return {
    fast,
    effort: reasoning?.kind === "select" && level >= 0 && reasoning.values.length > 1
      ? { id: reasoning.id, level, values: reasoning.values } : undefined,
  }
}
