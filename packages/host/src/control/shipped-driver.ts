import { localInstallTarget } from "../application/index.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { onMac } from "../base/platform.js"
import { macDriverPaths, pruneControlDrivers, runningDriverExecutables, selectShippedDriver } from "./mac-driver-install.js"

/**
 * On a Mac app that updates itself, select the computer-use driver this build ships and remove installed versions
 * nothing needs. Only the app at the install target does this (`localInstallTarget`), the one an update replaces: a
 * copy run from anywhere else, as packaging's own startup checks run the new build while the old one is installed,
 * never changes the person's driver. A daemon already running keeps its executable; the next one starts the new one.
 */
export async function settleShippedDriver(environment: Pick<HostEnvironment, "packaged" | "appRoot" | "build">): Promise<void> {
  if (!onMac() || !environment.packaged) return
  const bundle = environment.appRoot.match(/^(.*\.app)\/Contents\//)?.[1]
  if (bundle !== localInstallTarget()) return
  const { root, link } = macDriverPaths()
  const stamp = environment.build.makoControlDriver
  const identity = environment.build.makoLocalSigningIdentity
  if (stamp && identity) {
    const selection = await selectShippedDriver({ stamp, identity, root, link })
    if (selection.state === "selected") hostLog("computer", "driver selected for new launches", { version: selection.version, previous: selection.previous ?? null })
    else if (selection.state === "missing" || selection.state === "refused") hostWarn("computer", "the driver this build ships wasn't selected; the selected one stays", { version: selection.version, state: selection.state, reason: selection.reason })
  }
  const removed = await pruneControlDrivers({ root, link, running: await runningDriverExecutables() })
  if (removed.length) hostLog("computer", "removed driver versions nothing selects", { removed: removed.join(", ") })
}
