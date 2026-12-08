import assert from "node:assert/strict"
import { ACCESS_LADDER } from "@mako/host/contracts/agents"
import type { AccessTier } from "@mako/host/contracts/access"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { planAutomationStart, type AutomationStartPorts } from "@mako/host/workspaces/automation-start"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { API_ACCESS_DEFAULT } from "@mako/protocol/public-api"

/**
 * A public API run asks for full access by default (`API_ACCESS_DEFAULT`, the person's decision of 2026-12-07), and a
 * cloud Thread's host starts it as it starts an automation's run (`planAutomationStart`, `childMode`): in each harness,
 * with every harness's real ladder as its live driver declares it, a default run lands in that harness's full mode, or
 * where it has none, in its widest, and the host says the tier it granted so the run can say it ran narrower.
 */

const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const drivers = providerHost.harnesses.list().map((harness) => harness.provider).filter((provider) => providerHost.liveDrivers.get(provider))
assert.ok(drivers.length >= 6, `every harness Mako drives live is checked: ${drivers.join(", ")}`)

const ports: AutomationStartPorts = {
  harnesses: () => drivers,
  modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
  profile: async (harness) => ({ id: harness, label: harness, available: true, transport: "sdk", models: [] }),
  reading: () => ({ chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "continue" }),
  label: (harness) => harness,
}

/** The widest tier a ladder offers, `deny` aside; a harness with no ladder takes Mako's own id for every tier. */
function widest(harness: string): AccessTier {
  const tiers = (providerHost.liveDrivers.get(harness)?.modes ?? []).flatMap((mode) => (mode.access && mode.access !== "deny" ? [mode.access] : []))
  return tiers.length ? tiers.reduce((top, tier) => (ACCESS_LADDER.indexOf(tier) > ACCESS_LADDER.indexOf(top) ? tier : top)) : "full"
}

const granted: string[] = []
for (const harness of drivers) {
  const planned = await planAutomationStart(ports, { cwd: "/work/app", start: { harness, access: API_ACCESS_DEFAULT }, title: "API run", conversationId: "c-1", requestId: "r-1", text: "Do it." })
  assert.equal(planned.harness, harness)
  assert.equal(planned.access, widest(harness), `${harness}: a default run takes its widest mode`)
  const mode = providerHost.liveDrivers.get(harness)?.modes?.find((each) => each.id === planned.options.modeId)
  if (mode?.access) assert.equal(mode.access, planned.access, `${harness}: the tier said is the mode's own`)
  granted.push(`${harness}=${planned.access}`)
}
for (const harness of ["claude", "codex", "cursor", "opencode"]) assert.ok(granted.includes(`${harness}=full`), `${harness} has a full mode, and a default API run gets it: ${granted.join(" ")}`)
console.log(`ok - a default API run's access, per harness: ${granted.join(" ")}`)
