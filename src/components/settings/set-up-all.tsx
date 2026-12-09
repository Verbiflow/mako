import { useRef, useState } from "react"
import { Action } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { accounts, accountsStore, useAccounts } from "@/state/accounts"
import { useProviders } from "@/state/providers"
import { installHarness } from "@/state/harness-install"
import { setUpSteps } from "@/lib/account-rows"

/**
 * Set up all, on the agents' header while two or more harnesses need a step: it installs each one missing and runs
 * each one's own sign-in, one after another, the person finishing each sign-in in the browser as it comes up. Stop
 * ends it after the step under way; a sign-in cancelled or refused stops it there too, so nothing runs on unseen.
 */
export function SetUpAll({ harnesses, availability }: { harnesses: readonly { id: string; name: string }[]; availability: Record<string, boolean> | null }) {
  const updates = useProviders((state) => state.runtimeUpdates)
  const providers = useAccounts((state) => state.providers)
  const listed = useAccounts((state) => state.accounts)
  const loaded = useAccounts((state) => state.loadedAt !== undefined)
  const [run, setRun] = useState<{ at: number; of: number } | undefined>(undefined)
  const [stopping, setStopping] = useState(false)
  // Read between steps, so a press of Stop lands without waiting for a render.
  const stop = useRef(false)
  const steps = setUpSteps({ harnesses: harnesses.map((harness) => harness.id), availability, updates, providers, accounts: listed })
  if (run) {
    const name = harnesses.find((harness) => harness.id === steps[0]?.harness)?.name
    return (
      <span className="flex items-center gap-1" data-set-up-all="running">
        <Shimmer text={`Setting up ${Math.min(run.at, run.of)} of ${run.of}${name ? ` · ${name}` : ""}…`} className="text-label text-muted-foreground" />
        <Action size="xs" disabled={stopping} onClick={() => { stop.current = true; setStopping(true) }}>
          Stop
        </Action>
      </span>
    )
  }
  if (!loaded || steps.length < 2) return null
  const start = async () => {
    const queue = steps
    stop.current = false
    setStopping(false)
    for (const [index, step] of queue.entries()) {
      if (stop.current) break
      setRun({ at: index + 1, of: queue.length })
      if (step.install) {
        const installed = await installHarness(step.harness).catch(() => undefined)
        if (installed?.result?.outcome !== "installed") break
      }
      const signedIn = () => accountsStore.get().accounts.some((account) => account.harness === step.harness && !account.missing)
      if (step.signIn && !signedIn()) {
        await accounts.signIn(step.harness)
        // Cancelled, refused or left failed on screen: stop here, where the person is looking.
        if (accountsStore.get().signIn !== undefined || !signedIn()) break
      }
    }
    setRun(undefined)
    setStopping(false)
  }
  return (
    <Action size="xs" tone="tonal" data-set-up-all="ready" onClick={() => void start()}>
      Set up all · {steps.length}
    </Action>
  )
}
