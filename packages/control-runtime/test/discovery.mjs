import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getEncoding } from "js-tiktoken"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { ControlFault } from "@mako/control/control"
import { controlAgent, createControlMcpServer } from "@mako/control-runtime/mcp"
import { createControlSession } from "@mako/control-runtime/session"
import { controlCommandHelp } from "../dist/control-cli-help.js"

// Exercise the actual listing, worker and CLI help without starting a browser, driver or remote command.
const artifacts = await mkdtemp(join(tmpdir(), "control-discovery-"))
const devices = [
  { name: "here", you: true, kind: "mac", online: true },
  { name: "studio", kind: "mac", online: true, operations: true },
]
const calls = []
const session = createControlSession(undefined, "fixture", undefined, {
  artifacts,
  previewEnvironment: {},
  async deviceCall(route, body) {
    if (route === "devices") return devices
    assert.equal(body.device, "studio")
    const command = body.command
    calls.push(command)
    if (command.action === "status") return { native: { configured: false } }
    if (command.key === "lost") throw new ControlFault("disconnected", "Lost reply", "unknown")
    assert.equal(command.action, "exec")
    return { job: "fixture", from: 0, next: 1, output: "fixture", running: false, exitCode: 0, ms: 1 }
  },
})
const server = createControlMcpServer(controlAgent(session))
const client = new Client({ name: "fixture", version: "1" })
const [agent, far] = InMemoryTransport.createLinkedPair()
const js = async (code, fails = false) => {
  const reply = await client.callTool({ name: "js", arguments: { code } })
  const text = reply.content.map(block => block.text).join("\n")
  assert.equal(Boolean(reply.isError), fails, text)
  return text
}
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
  const encoding = getEncoding("o200k_base")
  for (const [name, value] of Object.entries({ listing: JSON.stringify(listing), description, first, repeat, root, exec: controlCommandHelp(["exec"]), api: JSON.stringify(reference) }))
    console.log(`${name}: ${Buffer.byteLength(value)} bytes, ${encoding.encode(value).length} o200k_base tokens`)
} finally {
  await client.close()
  await server.close()
  await session.close()
  await rm(artifacts, { recursive: true, force: true })
}
