import type { ChildProcess } from "node:child_process"
import type { Readable } from "node:stream"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { createInterface } from "node:readline"
import { hostSpawn } from "./host-command.js"
import { hostPlatform } from "./platform.js"
import { trackProviderChild } from "./provider-children.js"
import { windowsHelper } from "./windows-helper.js"

/** One passive listener while signed in. An unsupported or failed helper leaves recovery to the existing checks. */
export async function watchNetwork(macHelper: () => Promise<string | undefined>, changed: () => void, signal: AbortSignal): Promise<void> {
  const listen = async (file: string, args: string[]) => {
    if (signal.aborted) return
    const child = hostSpawn(file, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
    trackProviderChild(child, { kind: "network-watch", owner: "host" })
    await monitorNetwork(child, changed, signal)
  }
  const platform = hostPlatform()
  if (platform === "darwin") {
    const file = await macHelper()
    // An older helper understands --network alone and exits after its first reading.
    if (file) await listen(file, ["--network", "--watch"])
  } else if (platform === "win32") {
    const file = windowsHelper()
    if (file) await listen(file, ["watch-network"])
  } else if (platform === "linux") {
    const file = ["/usr/sbin/ip", "/sbin/ip", "/usr/bin/ip", "/bin/ip"].find(existsSync)
    if (file) await listen(file, ["-o", "monitor", "address", "route"])
  }
}

/** Keep only default routes and interface addresses from ip monitor. Never log the lines or pass them on. */
export async function monitorNetwork(child: ChildProcess & { stdout: Readable }, changed: () => void, signal: AbortSignal): Promise<void> {
  const stop = () => { child.kill() }
  const lines = createInterface({ input: child.stdout })
  lines.on("error", stop)
  lines.on("close", stop)
  lines.on("line", (line) => {
    if (!signal.aborted && (line === "changed" || /^(?:Deleted )?(?:default |\d+: \S+\s+inet6? )/.test(line))) changed()
  })
  signal.addEventListener("abort", stop, { once: true })
  try {
    await once(child, "close")
  } finally {
    signal.removeEventListener("abort", stop)
    lines.close()
  }
}
