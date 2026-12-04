import type { CheckoutRefreshView } from "@mako/host/contracts/checkout-refresh"
import type { CloudMachineTimeView, CloudThreadMachineView } from "@mako/host/contracts/cloud-machines"
import type { HostEvent } from "@/lib/types"

/**
 * A cloud Thread's machine for the mock desk: `?machine=asleep|awake|waking` (asleep by default) is where it stands as
 * its controls open, a press of Keep awake keeps it awake for the hour and says so, and `?setup=failed|done|none` is
 * the recipe's setup on it (failed by default, so the controls show a run to look at). `?machine-time=none` is an
 * account whose machines haven't run this week. `?desktop=off` starts with its Desktop switch off.
 */
export function mockCloudMachine(emit: (event: HostEvent) => void) {
  const scene = new URLSearchParams(globalThis.location?.search)
  const SIZE = { vcpu: 2, memoryGiB: 4 }
  const since = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10)
  const asked = scene.get("machine")
  let state: CloudThreadMachineView["state"] = asked === "awake" || asked === "waking" ? asked : "asleep"
  let kept: number | undefined
  let setup = scene.get("setup") ?? "failed"
  let desktop = scene.get("desktop") !== "off"
  const view = (): CloudThreadMachineView => ({ state, ...kept && { keptAwakeUntil: kept }, week: { ms: 72 * 60_000, since }, size: SIZE })
  const ran = (ok: boolean) => ({ at: Date.now() - 4 * 60_000, why: "the workspace opened", ok, ms: 41_200, ...!ok && { failed: "Install dependencies exited with 1" } })
  const refresh = (): CheckoutRefreshView => (setup === "none" ? { recipe: false, running: false } : { recipe: true, running: false, last: ran(setup !== "failed") })
  return {
    cloudThreadMachine: async (): Promise<CloudThreadMachineView> => view(),
    cloudDesktop: async (_conversationId: string, on?: boolean) => {
      if (on !== undefined) desktop = on
      return { on: desktop }
    },
    cloudKeepAwake: async (conversationId: string, until: number | null): Promise<CloudThreadMachineView> => {
      kept = until ?? undefined
      if (until !== null && state !== "awake") {
        state = "awake"
        emit({ type: "cloud-machine", conversations: [conversationId], machine: "awake" })
      }
      return view()
    },
    cloudMachineTime: async (): Promise<CloudMachineTimeView> =>
      scene.get("machine-time") === "none"
        ? { since, ms: 0, running: 0, size: SIZE, threads: [] }
        : {
            since,
            ms: 4 * 3_600_000 + 26 * 60_000,
            running: 1,
            size: SIZE,
            threads: [
              { thread: "t-0123456789abcdef", ms: 2 * 3_600_000 + 5 * 60_000, running: true, title: "Make the webhook retries back off exponentially" },
              { thread: "t-1123456789abcdef", ms: 72 * 60_000, running: false, title: "Fix the flaky checkout test" },
              { thread: "t-2123456789abcdef", ms: 49 * 60_000, running: false, title: "Migrate billing to the new ledger" },
            ],
          },
    checkoutRefresh: async (): Promise<CheckoutRefreshView> => refresh(),
    checkoutRefreshLog: async (): Promise<string> => "$ Install dependencies: npm ci\nnpm ERR! code ERESOLVE\nnpm ERR! Could not resolve dependency: peer react@\"^18\" from react-dom@19.0.0\n\nExited with 1.\n",
    checkoutRefreshRun: async (): Promise<CheckoutRefreshView> => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      setup = "done"
      return refresh()
    },
  }
}
