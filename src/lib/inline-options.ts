import { resolveModelLaunch, type ModelOption, type ResolvedSessionSettings, type SessionModel, type SettingValue } from "@mako/sessions/settings"

// Some catalogs list the most expensive choice first. Directional controls
// increase to the right. Leave custom scales in their reported order.
const ascending = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]

export function isSwitch(option: ModelOption) {
  return option.kind === "boolean" || (option.values.length === 2 && (Boolean(option.booleanValues) || option.presentation === "toggle"))
}

/** Some catalogs encode a sparse set of combinations in the launch id.
 * Never offer a one-click change that needs a second setting to change too. */
export function inlineOptions(options: ModelOption[], resolved: ResolvedSessionSettings["options"], model?: SessionModel) {
  const reasoning = options.find((option) => option.role === "reasoning" && !option.disabledReason)
  const speed = options.find((option) => option.role === "speed" && !option.disabledReason)
  function available(id: string, value: SettingValue) {
    if (!model?.variants?.length) return true
    const selected: Record<string, SettingValue> = {}
    for (const [key, setting] of Object.entries(resolved)) {
      if (setting.kind === "known") selected[key] = setting.value
    }
    try {
      resolveModelLaunch([model], { model: model.id, options: { ...selected, [id]: value } })
      return true
    } catch {
      return false
    }
  }
  function choices(option: ModelOption | undefined) {
    if (!option) return
    const values: { value: SettingValue; label: string; description?: string }[] = option.kind === "select" ? option.values : [
      { value: false, label: option.role === "speed" ? "Standard" : "Off" },
      { value: true, label: option.role === "speed" ? "Fast" : "On" },
    ]
    const current = resolved[option.id]
    const allowed = values.filter((entry) => available(option.id, entry.value))
    if (option.role === "reasoning" && allowed.every((entry) => ascending.includes(String(entry.value)))) {
      allowed.sort((a, b) => ascending.indexOf(String(a.value)) - ascending.indexOf(String(b.value)))
    }
    const level = current?.kind === "known" ? allowed.findIndex((entry) => entry.value === current.value) : -1
    if (!allowed.length || (allowed.length === 1 && level === 0)) return
    return { id: option.id, level, values: allowed }
  }

  const levels = choices(reasoning)
  const tiers = choices(speed)
  const effort = levels && levels.level >= 0 && reasoning?.kind === "select" && !isSwitch(reasoning) ? levels : undefined
  const pair = speed?.kind === "boolean" ? { on: true, off: false } : speed?.booleanValues
  const value = tiers?.values[tiers.level]?.value
  const fast = speed && tiers && tiers.values.length === 2 && isSwitch(speed) && pair
    && [pair.on, pair.off].every((choice) => tiers.values.some((entry) => entry.value === choice))
    && (value === pair.on || value === pair.off)
    ? { id: speed.id, on: value === pair.on, next: value === pair.on ? pair.off : pair.on } : undefined
  return { fast, effort, effortMenu: effort ? undefined : levels, speedMenu: fast ? undefined : tiers }
}
