import { hostExecFile } from "./host-command.js"

/** How this machine reaches the network, as macOS's own path says it: up, and whether it's expensive or constrained. */
export type NetworkCost = { up: boolean; expensive: boolean; constrained: boolean }

/**
 * The sleep watch helper's `--network` line (`native/sleep-watch-macos/main.swift`): `network up expensive=1
 * constrained=0`. Expensive is a phone's hotspot or a cellular link, constrained Low Data Mode. Undefined for
 * `network unknown` or anything else.
 */
export function parseNetworkCost(line: string): NetworkCost | undefined {
  const read = /^network (up|down) expensive=([01]) constrained=([01])\s*$/.exec(line.trim())
  return read ? { up: read[1] === "up", expensive: read[2] === "1", constrained: read[3] === "1" } : undefined
}

/** This Mac's network path, through the helper (`NWPathMonitor`, which only native code can read); undefined without one. */
export function readNetworkCost(helper: string | undefined): Promise<NetworkCost | undefined> {
  if (!helper) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    hostExecFile(helper, ["--network"], { timeout: 5_000, maxBuffer: 4 * 1024 }, (error, stdout) => resolve(error ? undefined : parseNetworkCost(stdout)))
  })
}
