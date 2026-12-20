import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { WatchEvent } from "@mako/host/contracts/watcher-child"
import type { WatchBackend, WatchSubscription } from "@mako/host/workspaces/watch-backend"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"

type Callback = (error: Error | null, events: WatchEvent[]) => void

/** A backend that calls `subscribe` in this process, as the watcher child does. */
function parcelBackend(subscribe: (root: string, callback: Callback, options: { ignore: string[] }) => Promise<WatchSubscription>): WatchBackend {
  return (root, ignore, listener, native) => native
    ? Promise.reject(new Error("Native watches require the watcher child."))
    : subscribe(root, (error, events) => (error ? listener.dropped() : listener.events(events)), { ignore: [...ignore] })
}
const subscriptions: { path: string; closed: number; callback: Callback }[] = []
const services = {
  git: new Git(),
  previews: new ArtifactPreviews(() => []),
  watch: parcelBackend(async (path: string, callback: Callback) => {
    const watcher = { path, closed: 0, callback }
    subscriptions.push(watcher)
    return { unsubscribe: async () => { watcher.closed += 1 } }
  }),
  attachments: join(tmpdir(), "mako-test-attachments"),
}
const platform = Object.getOwnPropertyDescriptor(process, "platform") ?? { value: process.platform, configurable: true }
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-background-watch-")))
execFileSync("git", ["init", "-q", root])

async function hostOn(os: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { ...platform, value: os })
  const { AgentHost }: typeof import("@mako/host/workspaces/agent-host") = await import(`../packages/host/src/workspaces/agent-host.ts?${os}`)
  Object.defineProperty(process, "platform", platform)
  const events: { type: string }[] = []
  const host = new AgentHost(`background-${os}`, (event) => events.push(event), services)
  await host.start(root)
  await settled()
  const watch = subscriptions.at(-1)
  assert.ok(watch, "a foreground host watches its folder")
  return { host, events, watch }
}

try {
  const linux = await hostOn("linux")
  assert.equal(linux.watch.path, root)
  linux.host.setForeground(false)
  await settled()
  assert.equal(linux.watch.closed, 0, "on Linux a background tab keeps its watch, so coming back doesn't read the tree again")
  const before = linux.events.filter((event) => event.type === "git").length
  linux.watch.callback(null, [{ type: "update", path: join(root, "a.txt") }])
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(linux.events.filter((event) => event.type === "git").length, before, "and doesn't read Git while in the background")
  const count = subscriptions.length
  linux.host.setForeground(true)
  await settled()
  assert.equal(subscriptions.length, count, "coming forward reuses the watch")
  for (let tries = 0; tries < 100 && linux.events.filter((event) => event.type === "git").length === before; tries++) await settled()
  assert.ok(linux.events.filter((event) => event.type === "git").length > before, "and reads Git once")
  linux.watch.callback(new Error("Events were dropped by the FSEvents client. File system must be re-scanned."), [])
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(linux.watch.closed, 0, "dropped events leave the watch running")
  await linux.host.dispose()
  assert.equal(linux.watch.closed, 1)

  const mac = await hostOn("darwin")
  mac.host.setForeground(false)
  await settled()
  assert.equal(mac.watch.closed, 1, "on macOS a background tab closes its FSEvents stream at once")
  await mac.host.dispose()
  console.log("host background watch: Linux keeps it through a tab switch without reading Git, macOS closes it, dropped events survived")
} finally {
  await rm(root, { recursive: true, force: true })
}
