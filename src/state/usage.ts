import { USAGE_SHOWN_MS } from "@mako/host/contracts/account-usage"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { CloudMachineTimeView } from "@mako/host/contracts/cloud-machines"
import type { AccountUsageAnswer } from "@mako/protocol/account-usage"
import { DESK_SCOPE } from "@/state/desk-refetch"
import { pageRefetch } from "@/state/view-refetch"
import type { ChangeUsage } from "@mako/host/contracts/thread-changes"
import { UsageSummarySchema } from "@mako/host/contracts/automations-usage-updates"
import { getMako, hasBridge } from "@/lib/bridge"
import type { UsageSummary } from "@/lib/types"

/** A host from before usage was read by window answers in the old shape; the page says so instead of drawing nothing. */
class UsageFromOlderHostError extends Error {
  constructor() {
    super("This host reads usage the way an earlier Mako did. Restart Mako to see it by day and by harness.")
    this.name = "UsageFromOlderHostError"
  }
}

export async function loadUsage(): Promise<UsageSummary | null> {
  if (!hasBridge()) return null
  const parsed = UsageSummarySchema.safeParse(await getMako().usage())
  if (!parsed.success) throw new UsageFromOlderHostError()
  return parsed.data
}

/** What agents changed on this machine over the journal's window; null before the journal opens. */
export function loadChangeUsage(): Promise<ChangeUsage | null> {
  return hasBridge() ? getMako().changeUsage() : Promise.resolve(null)
}

/** Read both account views while Settings is visible. A slow machine-time read must not delay the spend rows. */
export function watchAccountUsage(
  id: string,
  spend: (answer: AccountUsageAnswer | null | undefined, access: symbol, started: number) => void,
  time: (answer: CloudMachineTimeView | null) => void,
  reads = pageRefetch(),
  bridge: Pick<MakoBridge, "accountUsagePlaces" | "cloudMachineTime"> = getMako(),
  viewer = { access: Symbol(), enrollment: Symbol(), settings: true },
): () => void {
  const lease = reads.watch(id, {
    scope: DESK_SCOPE, domain: "account", key: "usage", fields: ["all"], every: () => viewer.settings ? USAGE_SHOWN_MS : undefined,
    read: async (current) => {
      const { access, enrollment } = viewer
      const started = performance.now()
      await Promise.all([
        bridge.accountUsagePlaces().then(
          (answer) => { if (current()) spend(answer, access, started) },
          () => { if (current()) spend(undefined, access, started) }
        ),
        viewer.settings && bridge.cloudMachineTime().then((answer) => { if (current() && viewer.enrollment === enrollment) time(answer) }, () => undefined),
      ])
    },
  })
  return () => lease.release()
}

/** A manual read includes the account even when this machine's local ledger has no entries. */
export function refreshAccountUsage(reads = pageRefetch()): void {
  reads.invalidate(DESK_SCOPE, "account", ["usage"])
}
