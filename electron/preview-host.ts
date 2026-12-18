import { settleRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"

/** A preview is a guest of the running host. Neither startup nor recovery may start, replace or unlock it. */
export async function previewHost(root: string, instance?: string) {
  const location = runtimeLocation(root)
  const probe = await settleRuntime(location.socket)
  if (probe.state !== "ready") throw new Error("Open Mako first to preview its Threads. No host was started.")
  const { info } = probe
  if (instance && instance !== info.instanceId) throw new Error("The shared host changed. Reopen the preview.")
  return { ...location, info }
}
