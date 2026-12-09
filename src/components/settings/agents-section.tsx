import { useEffect } from "react"
import { harnessLabels } from "@/components/rail/harness-meta"
import { providers, useProviders } from "@/state/providers"
import { providerConnections } from "@/state/provider-connections"
import { accounts } from "@/state/accounts"
import { useUsageShown } from "@/state/usage-shown"
import { ProviderTable } from "./provider-table"
import { ModelConnections } from "./model-connection-list"
import { YouTiles } from "./you-tiles"
import { ACCOUNT_ROWS_ROOT } from "@/lib/account-rows"

/**
 * Settings › Accounts: everything Mako and the person's agents sign in to, in one place. The person's own two first
 * (the Mako account, GitHub on this Mac), then each harness's block with every account in view, then the connections
 * that aren't a harness's own sign-in: gateways, local models and endpoints. Usage's meters and Your models link here
 * (`openAccountRow`). ↑ and ↓ move between the accounts of every harness, Return uses one for new Threads.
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
  // The meters on the rows are current while the page is open, as on every usage surface.
  useUsageShown()

  useEffect(() => {
    void Promise.all([providers.loadStatus(), providers.loadAll()])
    providerConnections.load()
    accounts.load()
    void providers.loadRuntimeUpdates()
  }, [])

  return (
    <div className="@container flex flex-col gap-8" {...{ [ACCOUNT_ROWS_ROOT]: "" }}>
      <p className="-mt-4 text-ui leading-relaxed text-muted-foreground">
        Everything Mako and your agents sign in to. ↑↓ move between accounts, Return uses one for new Threads.
      </p>
      <YouTiles />
      <ProviderTable harnesses={harnesses} availability={availability} />
      <ModelConnections />
    </div>
  )
}
