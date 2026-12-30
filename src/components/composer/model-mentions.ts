import { browsingModels } from "../../lib/mentions"
import type { SessionModel } from "@mako/sessions/settings"

export interface MentionProfile {
  id: string
  label: string
  available: boolean
  pending?: boolean
  signInRequired?: boolean
  models: readonly SessionModel[]
}

function words(text: string) {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/** Index once per catalog change. Aliases and launch names are search terms only. */
export function mentionCatalog(profiles: readonly MentionProfile[]) {
  const labels = new Map<string, string>()
  const rows = []
  const harnessLabels = new Map<string, number>()
  for (const profile of profiles) harnessLabels.set(profile.label, (harnessLabels.get(profile.label) ?? 0) + 1)
  for (const profile of profiles) {
    const harness = profile.id
    const label = harnessLabels.get(profile.label) === 1 ? profile.label : profile.label + " · " + harness
    const key = encodeURIComponent(harness)
    const names = words(harness + " " + label)
    const ready = profile.available && !profile.signInRequired && !profile.pending
    const value = "harness:" + key
    labels.set(value, "@" + label)
    rows.push({ value, title: label, harness, label, id: harness, names, model: false })
    const counts = new Map<string, number>()
    for (const model of profile.models) counts.set(model.label, (counts.get(model.label) ?? 0) + 1)
    for (const model of profile.models) {
      const value = "model:" + key + "/" + encodeURIComponent(model.id)
      const title = model.label || model.id
      const distinct = counts.get(model.label) === 1 ? title : title + " · " + model.id
      labels.set(value, ("@" + label + " · " + distinct).replace(/\s+/g, " "))
      if (!ready || model.unavailable) continue
      rows.push({ value, title, harness, label, id: model.id, model: true,
        names: names.concat(words([title, model.id, model.launchId, ...model.aliases ?? []].join(" "))) })
    }
  }
  return { labels, rows }
}

export type MentionCatalog = ReturnType<typeof mentionCatalog>

export function modelMentions(catalog: MentionCatalog, query: string) {
  const browse = browsingModels(query)
  const terms = words(query.replace(/^(model|harness):/i, ""))
  if (!browse && terms.join("").length < 2) return []
  const harnessOnly = /^harness:/i.test(query)
  const last = terms.at(-1)
  const matches = catalog.rows.filter(row => !(row.model && harnessOnly)
    && terms.every(term => row.names.some(word => word.startsWith(term))))
  if (last) {
    // A harness can share its name with a model that another harness serves.
    const rank = (row: MentionCatalog["rows"][number]) => row.names.includes(last) ? (row.model ? 1 : 2) : 0
    matches.sort((a, b) => rank(b) - rank(a))
  }
  // Put every harness within reach before a long catalog can fill the menu.
  if (browse && !terms.length) matches.sort((a, b) => Number(a.model) - Number(b.model))
  return browse ? matches : matches.slice(0, 8)
}
