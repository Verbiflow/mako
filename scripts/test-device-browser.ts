import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import { BrowserService } from "@mako/control-runtime/browser"
import { ControlWorkers } from "@mako/control-runtime/session-launch"
import { DeviceAccess } from "@mako/host/control/device-access"
import { RemoteControlHost } from "@mako/host/control/remote-control"
import { startControlService } from "@mako/host/control/service"
import { ControlSessions } from "@mako/host/control/sessions"
import { browserFixture } from "./browser-control-fixture.js"

// The worker needs enough space under its private root for a Unix socket name.
const temporary = process.env.MAKO_TEST_CONTROL_ROOT ?? (process.platform === "win32" || Buffer.byteLength(tmpdir()) <= 24 ? tmpdir() : "/tmp")
const root = await mkdtemp(join(temporary, "remote-"))
const fixture = await browserFixture(Number(process.env.MAKO_TEST_BROWSER_PORT ?? 0))
const browsers = new BrowserService([fixture.definition])
let relays = 0
const service = await startControlService(browsers, () => { throw new Error("No local agent") }, undefined, {
  devices: async () => ++relays,
  device: async () => ++relays,
})
const sessions = new ControlSessions(async () => undefined, undefined, new ControlWorkers({ cleanup: { scope: "owned", root } }))
const access = new DeviceAccess(root)
const host = new RemoteControlHost(sessions.remote(() => service, () => access.elsewhere()), () => "studio", { access })
const command = z.record(z.string(), z.json())
const signal = AbortSignal.timeout(30_000)
const caller = { thread: "one", label: "Test", tier: "full" } as const
const client = controlClient(async (action, args) => {
  assert.equal(action, "device")
  return host.run("cloud:one", caller, command.parse(args.command), signal)
}).device("studio")

try {
  const probe = service.remoteBrowser("probe", () => {})
  const request = async (path: string) => {
    const response = await fetch(new URL(path, probe.url), {
      method: "POST", headers: { authorization: "Bearer " + probe.token }, body: JSON.stringify({ action: "status" }),
    })
    await response.body?.cancel()
    return response.status
  }
  for (const path of ["/device", "/devices", "/computer-drive", "/computer-pointer", "/computer-observation"])
    assert.equal(await request(path), 403)
  await service.revoke("probe", "probe")
  assert.equal(await request("/browser"), 401)
  assert.equal((await client.browsers()).available, true)
  assert.equal(fixture.connections(), 0)
  await assert.rejects(host.run("cloud:one", caller, { action: "devices" }, signal), /only from a Mako task/)
  assert.equal(relays, 0)
  await assert.rejects(host.run("cloud:one", { ...caller, tier: "plan" }, { action: "connect", browser: "fixture" }, signal))
  assert.equal(fixture.connections(), 0)
  await client.connectBrowser("fixture")
  const tab = await client.openTab({ browser: "fixture" })
  await assert.rejects(host.run("cloud:two", { ...caller, thread: "two" }, {
    action: "page", name: "select", args: { browser: "fixture", tab: tab.target.tab },
  }, signal), /leased|held|owned|another|already|use/i)
  assert.equal(fixture.targets.size, 1)
  await access.set(false)
  await assert.rejects(client.browsers(), /turned that off/)
  await assert.rejects(sessions.call("remote:cloud:one:one", { action: "targets", kind: "browsers" }, signal), /stopped taking calls/)
  await sessions.stop("remote:cloud:one:one")
  assert.equal(fixture.targets.size, 0)
  console.log("Remote browser discovery, task ownership, denied relay, device switch and tab cleanup passed")
} finally {
  host.close()
  await sessions.close()
  service.close()
  await fixture.close()
  await rm(root, { recursive: true, force: true })
}
