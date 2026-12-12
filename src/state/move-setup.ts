import type { CloudSignInsState } from "@mako/host/contracts/cloud-sign-ins"
import { variablesInEffect, type ProjectVariablesView } from "@mako/host/contracts/project-variables"
import { getMako } from "@/lib/bridge"

/** A listing is evidence of configuration only. The destination still checks access when it starts. */
export function moveSetup(view: ProjectVariablesView | undefined, thread: string, logins: CloudSignInsState | undefined, harness: string, now: number) {
  const known = view?.state === "ready" && view.repository && !view.problem
  const count = known ? variablesInEffect(view.variables.filter((row) => row.scope !== "thread" || row.thread === thread)).size : undefined
  const row = logins?.harnesses.find((entry) => entry.harness === harness)
  const expires = row?.kept?.expiresAt ?? row?.expiresAt
  const checked = Date.parse(logins?.checkedAt ?? "")
  const signIn = !logins || logins.blocked ? "unknown"
    : !logins.sharing && !row?.kept ? "local"
    : !row || !(checked <= now && now - checked <= 30_000) ? "unknown"
    : row.kept?.state === "needs-reconnect" ? "reconnect"
    : expires && !(Date.parse(expires) > now) ? "expired"
    : row.status === "sent" || row.kept ? "configured"
    : "unknown"
  return { count, devices: known ? view.devices : undefined, signIn } as const
}

export type MoveSetup = ReturnType<typeof moveSetup>

/** One account listing for the whole picker. A remote path is never interpreted as a local checkout. */
export async function readMoveSetup(folder: string, thread: string, harness: string, online: boolean): Promise<MoveSetup> {
  if (!online) return moveSetup(undefined, thread, undefined, harness, Date.now())
  const host = getMako()
  const [view, logins] = await Promise.all([
    host.projectVariables(folder).catch(() => undefined),
    host.cloudSignIns("current").catch(() => undefined),
  ])
  return moveSetup(view, thread, logins, harness, Date.now())
}

export function variableSummary(count: number | undefined): string {
  if (count === undefined) return "Variables unverified"
  return count === 1 ? "1 saved variable" : `${count} saved variables`
}

export function deviceSetupLine(setup: MoveSetup | undefined, device: string): string {
  if (!setup || setup.count === undefined) return "Variable access unverified. Check Environment on this device."
  if (!setup.count) return "No saved variables. Local sign-ins stay on each device."
  if (!setup.devices) return "Variable access unverified. Check Environment on this device."
  return setup.devices.includes(device)
    ? `${variableSummary(setup.count)} enabled here. Uses its own sign-ins.`
    : "Variables off. Enable them in Projects & Git › Environment there."
}
