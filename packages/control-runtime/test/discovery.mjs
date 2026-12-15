import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getEncoding } from "js-tiktoken"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { ControlFault } from "@mako/control/control"
import { controlAgent, createControlMcpServer, JS_REPORT_META } from "@mako/control-runtime/mcp"
import { createControlSession } from "@mako/control-runtime/session"
import { controlCommandHelp } from "../dist/control-cli-help.js"

// Exercise the actual listing, worker and CLI help without starting a browser, driver or remote command.
const artifacts = await mkdtemp(join(tmpdir(), "control-discovery-"))
const devices = [
  { name: "here", you: true, kind: "mac", online: true },
  { name: "studio", kind: "mac", online: true, operations: true },
]
const calls = []
const browserCalls = []
const desk = { id: "desk", name: "Development", kind: "desk", connection: { status: "connected", generation: "1" } }
const web = { id: "web", name: "Work", kind: "chromium", connection: { status: "disconnected" } }
const browsers = [desk, web]
const revision = "a".repeat(64)
const privatePath = "private-frame.exr"
const session = createControlSession(undefined, "fixture", undefined, {
  artifacts,
  previewEnvironment: {},
  async browserCall(command) {
    browserCalls.push(command.action)
    assert.equal(command.action, "status")
    return browsers
  },
  async deviceCall(route, body) {
    if (route === "devices") return devices
    assert.equal(body.device, "studio")
    const command = body.command
    calls.push(command)
    if (command.action === "status") return { native: { configured: false } }
    if (command.action === "scratch-list")
      return { entries: [{ path: privatePath, kind: "file", size: 7, version: revision }], count: 1, bytes: 7, revision }
    if (command.action === "scratch") {
      if (command.direction === "push") throw new ControlFault("disconnected", "Lost copy reply", "unknown")
      const bytes = command.preview ? 0 : 7
      return {
        path: command.local, files: 1, bytes: 7, sent: bytes, reused: 0, written: command.preview ? 0 : 1,
        removed: 0, ms: 1, mbps: 0, wireMbps: 0,
        scratch: { preview: command.preview, required: 7, available: 100, reserve: 0, verified: bytes, skipped: 0,
          fitFiles: 1, fitPaths: [privatePath], skippedPaths: [], pathsTruncated: false, fits: true },
      }
    }
    if (command.action === "transfer") {
      if (!command.cancel) return { running: true, transfer: command.transfer, what: privatePath, bytes: 7, sent: 0, ms: 1 }
      if (command.transfer === "private-lost") throw new ControlFault("disconnected", "Lost stop reply", "unknown")
      return { stopping: true }
    }
    if (command.action === "page") return {}
    if (command.key === "lost") throw new ControlFault("disconnected", "Lost reply", "unknown")
    assert.equal(command.action, "exec")
    return { job: "fixture", from: 0, next: 1, output: "fixture", running: false, exitCode: 0, ms: 1 }
  },
})
const server = createControlMcpServer(controlAgent(session))
const client = new Client({ name: "fixture", version: "1" })
const [agent, far] = InMemoryTransport.createLinkedPair()
const cell = async (code, fails = false) => {
  const reply = await client.callTool({ name: "js", arguments: { code } })
  const text = reply.content.map(block => block.text).join("\n")
  assert.equal(Boolean(reply.isError), fails, text)
  return { text, effects: reply._meta[JS_REPORT_META].effects }
}
const js = async (code, fails = false) => (await cell(code, fails)).text
try {
  await server.connect(far)
  await client.connect(agent)
  const listing = await client.listTools()
  assert.deepEqual(listing.tools.map(tool => tool.name), ["js", "js_reset"])
  const description = listing.tools[0].description
  for (const read of ["control.devices()", "control.browsers()", "control.apps()", "control.windows(pid)"])
    assert.ok(description.includes(read), read)
  const first = await js("await control.devices()")
  assert.match(first, /control\.status\(\)/)
  assert.match(first, /approval.*wait/i)
  assert.match(first, /identical keyed request/)
  assert.doesNotMatch(first, /d\.cookies\(/, "sign-in details belong in focused help")
  const repeat = await js("await control.devices()")
  assert.deepEqual(JSON.parse(repeat), devices)
  assert.ok(first.endsWith(repeat))
  const mixed = await js("await control.browsers()")
  browsers.pop()
  const deskOnly = await js("await control.browsers()")
  browsers.push({ ...web, connection: { status: "setup-required" } })
  const blocked = await js("await control.browsers()")
  browsers[0] = { ...desk, connection: { status: "disconnected" } }
  browsers[1] = { ...web, connection: { status: "unavailable", reason: "Offline." } }
  const offline = await js("await control.browsers()")
  browsers.length = 0
  const empty = await js("await control.browsers()")
  assert.match(description, /desk.*Mako only/i)
  assert.match(first, /desk.*Mako only.*never switch/i)
  assert.match(mixed, /desk "Development".*Mako only/)
  assert.match(mixed, /web "Work".*connectBrowser\("web"\)/)
  assert.doesNotMatch(mixed, /no web browser/i)
  for (const unavailable of [deskOnly, blocked, offline]) assert.match(unavailable, /no web browser/i)
  assert.match(offline, /disconnected Mako only/)
  assert.match(empty, /No browsers found/)
  assert.deepEqual(browserCalls, Array(5).fill("status"), "discovery never connects or navigates")
  const root = controlCommandHelp([])
  assert.match(root, /return await control\.devices\(\)/)
  assert.match(root, /api --topic devices/)
  const reference = await session.help()
  for (const topic of reference.topics) {
    const help = JSON.parse(await js(`await control.help({topic:"${topic}"})`))
    assert.ok(help[topic], topic)
  }
  assert.match(reference.command, /exit_code/)
  assert.match(reference.devices, /d\.transfer\(/)
  assert.match(await js("await control.exec({cmd:'pwd'})", true), /local CLI/)
  assert.match(await js("await control.run({cmd:'pwd'})", true), /control\.devices\(\)/)
  assert.match(await js("await control.files.get('file')", true), /control.device\(name\).files/)
  assert.match(await js('await control.device("studio").run({command:"pwd"})', true), /nothing dispatched.*cmd/)
  assert.match(await js('await control.device("studio").start("pwd")', true), /nothing dispatched.*cmd/)
  assert.match(await js('control.window({pid:1,window_id:2}).waitForTimeout(1)', true), /expect/)
  assert.deepEqual(calls, [], "discovery and invalid local calls never dispatch to a device")
  const { examples } = JSON.parse(await js('await control.help({topic:"examples"})'))
  assert.deepEqual(JSON.parse(await js(examples.deviceStatus.replace("DEVICE_NAME", "studio"))), { native: { configured: false } })
  assert.equal(JSON.parse(await js(examples.deviceCommand)).exitCode, 0)
  const partial = await js(examples.deviceCommand.replace("node-version-1", "partial") + '; throw Error("later")', true)
  assert.match(partial, /Before failing, this cell ran: device command.*do not rerun/)
  assert.doesNotMatch(partial, /studio|node --version|partial|fixture/)
  const lost = await js(examples.deviceCommand.replace("node-version-1", "lost"), true)
  assert.match(lost, /device command \(outcome unknown\).*do not rerun/)
  assert.doesNotMatch(lost, /studio|node --version|fixture/)
  assert.deepEqual(calls.map(command => command.action), ["status", "exec", "exec", "exec"])
  assert.equal(calls[1].cmd, "node --version")
  assert.ok(calls[1].reason)
  assert.equal(calls[3].key, "lost")
  // A failed cell must distinguish prior changes from reads, even when the reply was lost.
  const effect = async (code, call, outcome) => {
    const failed = await cell(code + '; throw Error("later")', true)
    assert.deepEqual(failed.effects, call ? [{ call, outcome }] : [])
    assert.doesNotMatch(failed.text, /private-|studio|journal|[a-f0-9]{64}/)
    if (call) {
      assert.ok(failed.text.includes(call))
      assert.match(failed.text, /do not rerun/)
      if (outcome === "unknown") assert.match(failed.text, /outcome unknown/)
      else assert.match(failed.text, /Error: later/)
    } else assert.equal(failed.text, "Error: later")
  }
  await effect(`const d=state.d
    const source={direction:"pull",path:"private-source",reason:"Recover journal"}
    const page=await d.scratchList(source)
    const choice={...source,local:"private-local",revision:page.revision,select:[page.entries[0].path]}
    await d.scratch({...choice,preview:true})
    await d.transfer("private-id")`)
  await effect("await d.scratch({...choice,preview:false})", "device scratch copy", "completed")
  await effect('await d.scratch({...choice,direction:"push",preview:false})', "device scratch copy", "unknown")
  await effect('await d.cancelTransfer("private-id")', "device transfer cancellation", "completed")
  await effect('await d.cancelTransfer("private-lost")', "device transfer cancellation", "unknown")
  assert.deepEqual(calls.slice(4).map(c => [c.action, c.preview ?? c.cancel]), [
    ["scratch-list", undefined], ["scratch", true], ["transfer", undefined],
    ["scratch", false], ["scratch", false], ["transfer", true], ["transfer", true],
  ])
  assert.deepEqual(calls[7].select, [privatePath])
  assert.equal(calls[7].revision, revision)
  await effect(`const tab=d.tab({kind:"page",browser:"private-browser",tab:"private-tab",generation:"1",lease:"private-lease"})
    await tab.dialog({})`)
  await effect('await tab.dialog({respond:"accept",promptText:"private-text"})', "device UI", "completed")
  assert.match(reference.devices, /historical Thread.*unknown.*Never guess/)
  assert.match(reference.devices, /scratchList[\s\S]+preview:true[\s\S]+preview:false[\s\S]+scratch\.verified/)
  const encoding = getEncoding("o200k_base")
  for (const [name, value] of Object.entries({ listing: JSON.stringify(listing), description, first, repeat, mixed, deskOnly, root, exec: controlCommandHelp(["exec"]), api: JSON.stringify(reference) }))
    console.log(`${name}: ${Buffer.byteLength(value)} bytes, ${encoding.encode(value).length} o200k_base tokens`)
} finally {
  await client.close()
  await server.close()
  await session.close()
  await rm(artifacts, { recursive: true, force: true })
}
