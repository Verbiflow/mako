import assert from "node:assert/strict"
import { join } from "node:path"
import { onWindows } from "@mako/host/base/platform"
import { drawHostPipe, publishedHostPipe, publishHostPipe, retractHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "@mako/host/transport/pipe"
import { startWebHost, type HostInvoke } from "@mako/host/transport/server"

/** Keep pipe discovery in the disposable profile for the lifetime of its clients. */
export function fixtureListener(scratch: string, cleanup: DisposableStack | AsyncDisposableStack) {
  if (onWindows()) {
    const previous = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = scratch
    cleanup.defer(() => {
      if (previous === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previous
    })
  }

  // Each Windows listener publishes its own authenticated pipe only after it starts.
  return async function listen(name: string, handler: HostInvoke, runtime?: Parameters<typeof startWebHost>[4]) {
    const path = join(scratch, name + ".sock")
    const identity = runtimeIdentity(path)
    const pipe = onWindows() ? drawHostPipe(identity) : undefined
    const host = await startWebHost(pipe?.pipe ?? path, handler, async () => new Response(""), undefined, runtime,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, pipe?.proof)
    cleanup.defer(() => host.close())
    if (!pipe) return path
    const directory = windowsRuntimeDirectory(identity)
    publishHostPipe(directory, pipe)
    cleanup.defer(() => retractHostPipe(directory, identity, pipe))
    assert.equal(publishedHostPipe(directory, identity), pipe.pipe)
    return pipe.pipe
  }
}
