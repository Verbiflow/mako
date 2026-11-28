import { useEffect } from "react"
import { harnessLabels } from "@/components/rail/harness-meta"
import { providers, useProviders } from "@/state/providers"
import { providerConnections } from "@/state/provider-connections"
import { accounts } from "@/state/accounts"
import { ProviderTable } from "./provider-table"

/**
 * The harnesses this machine can host, and the accounts that need keys.
 *
 * Provider rows report the native control transport Mako found on this
 * machine. Claude and Codex can route through several isolated account homes.
 */
export function AgentsSection() {
  const profiles = useProviders((state) => state.profiles)
  const availability = useProviders((state) => state.availability)
  const labels = harnessLabels()
  const harnesses = Object.keys(availability ?? labels).map((id) => ({
    id,
    name: profiles[id]?.label ?? labels[id] ?? id,
    how: profiles[id]?.transport === "remote" ? "Remote agent" : "Local agent",
  }))

  useEffect(() => {
    void Promise.all([providers.loadStatus(), providers.loadAll()])
    providerConnections.load()
    accounts.load()
    void providers.loadRuntimeUpdates()
  }, [])

  return (
    <div className="flex flex-col gap-1">
      <p className="pb-3 text-ui leading-relaxed text-muted-foreground">
        Manage sign-in and updates for the agents Mako uses on this machine.
      </p>
      <ProviderTable harnesses={harnesses} availability={availability} />
    </div>
  )
}
