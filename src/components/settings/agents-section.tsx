import { useEffect } from "react"
import { harnessLabels } from "@/components/rail/harness-meta"
import { providers, useProviders } from "@/state/providers"
import { providerConnections } from "@/state/provider-connections"
import { accounts } from "@/state/accounts"
import { ProviderTable } from "./provider-table"
import { ModelConnections } from "./model-connection-list"

/**
 * Settings › Agents & accounts: the one place each harness's accounts live. A harness's row opens to sign in, add
 * another account, switch, sign in again, install and update; Usage's meters and Your models link here
 * (`openAccountRow`). Below the harnesses, the connections that aren't a harness's own sign-in: gateways, local
 * models and endpoints.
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
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <p className="pb-3 text-ui leading-relaxed text-muted-foreground">
          Each agent's sign-in, accounts and version. Open one to add or switch accounts.
        </p>
        <ProviderTable harnesses={harnesses} availability={availability} />
      </div>
      <ModelConnections />
    </div>
  )
}
