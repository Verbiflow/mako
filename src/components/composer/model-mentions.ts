import type { HarnessProfile } from "@/lib/types"

function words(text: string) {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/** Plain draft words. A model name never carries a destination or an account. */
export function modelMentions(profiles: HarnessProfile[], query: string) {
  const terms = words(query.replace(/^model:/i, ""))
  if (terms.join("").length < 2) return []
  const matches = []
  for (const profile of profiles) {
    if (!profile.available || profile.signInRequired || profile.pending) continue
    const harness = words(profile.id + " " + profile.label)
    for (const model of profile.models) {
      if (model.unavailable) continue
      const names = words([model.label, model.id, model.launchId, ...model.aliases ?? []].join(" "))
      if (!terms.every(term => [...harness, ...names].some(word => word.startsWith(term)))) continue
      const value = "model:" + encodeURIComponent(profile.id) + "/" + encodeURIComponent(model.id)
      matches.push({ value, title: model.label, harness: profile.id, label: profile.label, id: model.id,
        exact: names.includes(terms.at(-1)!) })
    }
  }
  return matches.sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, 5)
}
