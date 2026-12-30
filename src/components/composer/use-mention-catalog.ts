import { useMemo } from "react"
import { useThreads } from "@/state/thread-store"
import { providerProfileKey, useProviders } from "@/state/providers"
import { mentionCatalog, type MentionProfile } from "./model-mentions"

/** Only read catalogs already held by the picker. Mentioning never starts discovery. */
export function useMentionCatalog(cwd: string, offered?: readonly MentionProfile[]) {
  const profiles = useProviders(state => state.profiles)
  const contexts = useProviders(state => state.contexts)
  const descriptors = useThreads(state => state.descriptors)
  return useMemo(() => {
    const known = offered ?? Object.values(profiles).map(profile => contexts[providerProfileKey(profile.id, cwd)] ?? profile)
    const names = descriptors.filter(entry => !known.some(profile => profile.id === entry.provider))
      .map(entry => ({ id: entry.provider, label: entry.displayName, available: false, models: [] }))
    return mentionCatalog([...known, ...names])
  }, [contexts, cwd, descriptors, offered, profiles])
}
