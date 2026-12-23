// The host's socket tells a Thread's agent from the person by where the calling process came from
// (`SocketPeers`, `peerRefusal`): real child processes, marked as an agent's shell is, call a real host server.
//
//   npx tsx scripts/test-socket-peers.ts
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { createConnection, createServer, type Socket } from "node:net"
import { join } from "node:path"
import { z } from "zod"
import { encodeRuntimeCall } from "@mako/host/contracts/runtime"
import { lineageOf, peerMatters, peerRefusal, SocketPeers, type PeerAgent } from "@mako/host/transport/socket-peer"
import { startWebHost } from "@mako/host/transport/server"

// The rule, on its own: the least access among the caller's harnesses decides, and doors go as one of their own Sessions.
const sessions = new Map([["s-low", "low"], ["s-high", "high"]])
const conversationOf = (session: string) => sessions.get(session)
const low: PeerAgent = { conversation: "low", access: "auto" }
const high: PeerAgent = { conversation: "high", access: "full" }
const person = { kind: "person" }
assert.equal(peerRefusal("mako:access-choose", [], [], conversationOf), undefined, "the person calls anything")
assert.equal(peerRefusal("mako:access-choose", [], [high], conversationOf), undefined, "full access is full access")
assert.match(peerRefusal("mako:access-choose", [], [low], conversationOf) ?? "", /person's to call.*auto access/)
assert.match(peerRefusal("mako:access-choose", [], [high, low], conversationOf) ?? "", /auto access/, "a fuller harness above never widens the one it runs under")
assert.equal(peerRefusal("mako:threads-act", [{ kind: "agent", session: "s-low" }, { action: "rename" }], [low], conversationOf), undefined, "its own tools' doors, as itself")
assert.match(peerRefusal("mako:threads-act", [person, { action: "rename" }], [low], conversationOf) ?? "", /as its own Session/)
assert.match(peerRefusal("mako:settings-act", [{ kind: "agent", session: "s-high" }], [low], conversationOf) ?? "", /as its own Session/)
assert.equal(peerRefusal("mako:git-status", [], [low], conversationOf), undefined, "a read")
assert.match(peerRefusal("mako:github-token", [], [low], conversationOf) ?? "", /person's/, "the person's own reads aren't")
assert.match(peerRefusal("mako:cloud-access-test", [], [low], conversationOf) ?? "", /person's/, "nor are the clouds their projects reach")
// An API run's shell on full access is still the key's agent, never the person: no `live-start`, `thread-move` or
// `live-fork` of the person's, and its doors only as its own Session, whose tools hold it to the key's places.
const run: PeerAgent = { conversation: "high", access: "full", apiRun: "CI" }
for (const channel of ["mako:live-start", "mako:thread-move", "mako:live-fork", "mako:access-choose"])
  assert.match(peerRefusal(channel, [], [run], conversationOf) ?? "", /person's to call\. This shell is an API run's agent \(key "CI"\)/, channel)
assert.match(peerRefusal("mako:agents-start", [person, {}], [run], conversationOf) ?? "", /API run's agent \(key "CI"\), so it calls agents-start as its own Session/)
assert.equal(peerRefusal("mako:agents-start", [{ kind: "agent", session: "s-high" }, {}], [run], conversationOf), undefined, "its own Session's door, held there to its key")
assert.equal(peerRefusal("mako:git-status", [], [run], conversationOf), undefined, "a read")
assert.equal(peerMatters("mako:git-status"), false)
assert.equal(peerMatters("mako:access-choose"), true)
// A window's screen reads and input act under the key its peer-checked open handed out, so it isn't read again per call.
assert.equal(peerMatters("mako:screen-view-open"), true)
assert.equal(peerMatters("mako:screen-view-input"), false)
assert.equal(peerMatters("mako:screen-view-read"), false)
// Ancestry and groups: a child of the harness, and an orphan left in its group.
const table = new Map([[10, { ppid: 1, pgid: 10 }], [11, { ppid: 10, pgid: 10 }], [12, { ppid: 1, pgid: 10 }], [13, { ppid: 1, pgid: 13 }]])
assert.deepEqual(lineageOf(11, table), [11, 10])
assert.deepEqual(lineageOf(12, table), [12, 10], "an orphan in the harness's group")
assert.deepEqual(lineageOf(13, table), [13])

if (process.platform !== "darwin") {
  console.log("socket peers: the rule holds; the live socket check runs on macOS")
  process.exit(0)
}

// Callers that arrive together share one read of the person's sockets, and one that arrives during a read waits for
// the next, which began after it did. Real connections to a server here; the read names the parent as each one's peer.
{
  const folder = await mkdtemp(join(tmpdir(), "mako-socket-scans-"))
  const accepted: Socket[] = []
  const server = createServer((connection) => { accepted.push(connection) })
  await new Promise<void>((resolve) => server.listen(join(folder, "s.sock"), resolve))
  const clients: Socket[] = []
  const connect = async (count: number) => {
    const before = accepted.length
    for (let index = 0; index < count; index++) clients.push(createConnection(join(folder, "s.sock")))
    while (accepted.length < before + count) await new Promise((resolve) => setTimeout(resolve, 5))
    return accepted.slice(before)
  }
  let scans = 0
  let hold: Promise<void> = Promise.resolve()
  const handle = z.object({ _handle: z.object({ fd: z.number() }).loose() }).loose()
  const fdOf = (connection: Socket) => handle.parse(connection)._handle.fd
  const shared = new SocketPeers(async () => {
    scans++
    const seen = [...accepted]
    await hold
    return seen.flatMap((connection) => [{ pid: process.pid, fd: fdOf(connection), device: `d${fdOf(connection)}` }, { pid: process.ppid, peer: `d${fdOf(connection)}` }])
  })
  try {
    const together = await connect(5)
    const read = await Promise.all(together.map((connection) => shared.of(connection)))
    assert.equal(scans, 1, "five callers at once, one read")
    assert.ok(read.every((peer) => peer?.pid === process.ppid), "each told by the read they shared")
    let release = () => {}
    hold = new Promise((resolve) => { release = resolve })
    const [first] = await connect(1)
    assert.ok(first)
    const reading = shared.of(first)
    const later = await connect(3)
    const waiting = later.map((connection) => shared.of(connection))
    release()
    hold = Promise.resolve()
    assert.equal((await reading)?.pid, process.ppid)
    assert.ok((await Promise.all(waiting)).every((peer) => peer?.pid === process.ppid), "callers during a read are told by the next")
    assert.equal(scans, 3, "the three that came during a read share the next one")
  } finally {
    for (const client of clients) client.destroy()
    await new Promise((resolve) => server.close(resolve))
    await rm(folder, { recursive: true, force: true })
  }
}

// Live: a host server whose gate reads each connection's caller, called by real processes.
const root = await mkdtemp(join(tmpdir(), "mako-socket-peers-"))
const socket = join(root, "host.sock")
const peers = new SocketPeers()
const ran: string[] = []
/** Stand-ins for harness processes the host started, by pid. */
const harnesses = new Map<number, PeerAgent>()
const host = await startWebHost(socket, async (channel) => {
  ran.push(channel)
  return JSON.stringify("ran")
}, async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [] },
undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, async (connection, channel, args) => {
  if (!peerMatters(channel)) return
  const peer = await peers.of(connection)
  // As the host reads its harness processes: pid to the conversation it runs.
  const agents = peer ? [...harnesses].flatMap(([pid, agent]) => peer.lineage.includes(pid) ? [agent] : []) : []
  const refusal = peerRefusal(channel, args, agents, conversationOf)
  if (refusal) throw new Error(refusal)
})
const caller = join(root, "call.mjs")
await writeFile(caller, `import { request } from "node:http"
const [socketPath, body] = process.argv.slice(2)
const call = request({ socketPath, path: "/rpc", method: "POST", headers: { "content-type": "application/json" } }, (response) => {
  let text = ""
  response.on("data", (chunk) => { text += chunk })
  response.on("end", () => { process.stdout.write(text) })
})
call.end(body)
`)
/** A call made inside a stand-in harness process (`agent`, or none for the person's own shell), through `wrap`. */
function call(agent: PeerAgent | undefined, channel: string, args: unknown[], wrap: (node: string) => string = (node) => node): Promise<string> {
  const node = `"${process.execPath}" "${caller}" "${socket}" '${encodeRuntimeCall(channel, args).replaceAll("'", "'\\''")}'`
  return new Promise((resolve, reject) => {
    // It waits a moment, so the host has it recorded before its call arrives, as a harness is recorded as it starts.
    const child = spawn("/bin/sh", ["-c", `sleep 0.3; ${wrap(node)}`], { env: { PATH: process.env.PATH, HOME: process.env.HOME } })
    if (agent && child.pid) harnesses.set(child.pid, agent)
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString() })
    child.once("error", reject)
    child.once("close", () => {
      if (child.pid) harnesses.delete(child.pid)
      resolve(out)
    })
  })
}
const refused = (answer: string) => /"error"|refused|person's|own Session/.test(answer) && !answer.includes("\"ran\"")
try {
  const quote = (node: string) => node.replaceAll("'", "'\\''")
  assert.ok(!refused(await call(undefined, "mako:access-choose", ["claude", "full"])), "the person's shell calls a person-only method")
  for (const [what, wrap] of [
    ["its shell", undefined],
    ["a child with its environment cleared", (node: string) => `env -i PATH="$PATH" sh -c '${quote(node)}'`],
    ["a backgrounded child", (node: string) => `(${node}) & wait`],
    ["a grandchild under nohup", (node: string) => `nohup sh -c '${quote(node)}' 2>/dev/null`],
  ] as const) {
    const answer = await call(low, "mako:access-choose", ["claude", "full"], wrap)
    assert.ok(refused(answer), `${what} of an agent on auto access is refused a person-only method: ${answer}`)
  }
  assert.ok(refused(await call(low, "mako:threads-act", [person, { action: "rename", title: "x", clientKey: "k" }])), "as the person, through its own door")
  assert.ok(!refused(await call(low, "mako:threads-act", [{ kind: "agent", session: "s-low" }, { action: "rename", title: "x", clientKey: "k" }])), "its own door as itself")
  assert.ok(!refused(await call(low, "mako:git-status", ["/tmp"])), "a read")
  assert.ok(!refused(await call(high, "mako:access-choose", ["claude", "full"])), "an agent on full access")
  console.log("socket peers: callers at once share one read of the sockets; an agent's shell below full access is refused the person's calls over the socket, through a cleared environment, a background child and nohup; doors as itself and reads go; full access and the person call anything")
} finally {
  await host.close()
  await rm(root, { recursive: true, force: true })
}
