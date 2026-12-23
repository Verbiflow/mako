import assert from "node:assert/strict"
import { join } from "node:path"
import { onWindows } from "@mako/host/base/platform"
import { drawHostPipe, publishedHostPipe, publishHostPipe, retractHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "@mako/host/transport/pipe"
import { startWebHost, type HostInvoke } from "@mako/host/transport/server"

/**
 * Starts hosts as a profile's would: on Windows, each on a pipe it draws and publishes, with its proof, only once it
 * listens, in the disposable profile's local app data for the lifetime of its clients; elsewhere on a socket in
 * `scratch`. `listen` starts one on the socket it's given, answering the proof when there is one.
 */
export function fixtureHosts(scratch: string, cleanup: DisposableStack | AsyncDisposableStack) {
  if (onWindows()) {
    const previous = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = scratch
    cleanup.defer(() => {
      if (previous === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previous
    })
  }

  return async function start<Host extends { close(): void }>(name: string, listen: (socket: string, pipeSecret?: string) => Promise<Host>) {
    const path = join(scratch, name + ".sock")
    const identity = runtimeIdentity(path)
    const pipe = onWindows() ? drawHostPipe(identity) : undefined
    const host = await listen(pipe?.pipe ?? path, pipe?.proof)
    cleanup.defer(() => host.close())
    if (!pipe) return { socket: path, host }
    const directory = windowsRuntimeDirectory(identity)
    publishHostPipe(directory, pipe)
    cleanup.defer(() => retractHostPipe(directory, identity, pipe))
    assert.equal(publishedHostPipe(directory, identity), pipe.pipe)
    return { socket: pipe.pipe, host }
  }
}

/** A host answering `handler` and nothing else, as `fixtureHosts` starts it: its socket. */
export function fixtureListener(scratch: string, cleanup: DisposableStack | AsyncDisposableStack) {
  const start = fixtureHosts(scratch, cleanup)
  return async function listen(name: string, handler: HostInvoke, runtime?: Parameters<typeof startWebHost>[4]) {
    const { socket } = await start(name, (at, pipeSecret) => startWebHost(at, handler, async () => new Response(""), undefined, runtime,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, pipeSecret))
    return socket
  }
}
