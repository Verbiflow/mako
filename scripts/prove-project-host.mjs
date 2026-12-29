import "./lib/harness-launch-guard.mjs"
import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Git } from "@mako/git"
import { installCrashReporting } from "@mako/host/base/crash"
import { createHost } from "@mako/host/create-host"
import { processHostConfig } from "@mako/host/host-config"
import { IntegrationQueue } from "@mako/host/git/integration-queue"
import { invokeRuntime } from "@mako/host/transport/connection"
import { openCodeStandIn } from "./lib/stand-in-configs.mjs"
import { scriptedModel } from "./scripted-model.ts"

// Run only in a fresh, sealed process. The host receives an enrollment, never replacement tool handlers.
const root = process.env.MAKO_SEALED_HOME
assert.ok(root && homedir() === join(root, "home") && process.env.MAKO_SEALED === "1")
const dataRoot = join(root, "profile")
mkdirSync(dataRoot)
const socket = join("/tmp", "project-" + randomUUID(), "host.sock")
const port = Number(process.env.PROJECT_PROOF_PORT)
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65530)
Object.assign(process.env, {
  MAKO_SCREENLESS: "1", MAKO_CONVERSATION_MCP_PORT: String(port + 1), MAKO_OPENCODE_API_PORT: String(port + 2),
  MAKO_DESK_BROWSER_PORT: String(port + 3), MAKO_RUNTIME_CONTROL_PORT: String(port + 4),
  OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
})
const config = processHostConfig({ ...process.env, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket })
assert.ok(config.environment?.isolated)
const folder = join(root, "render")
const destination = join(root, "destination.git")
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", input: "" }).trim()
git("init", "-q", "-b", "main", folder)
git("-C", folder, "remote", "add", "origin", "https://example.com/image/render.git")
git("init", "-q", "--bare", "-b", "main", destination)
const bare = (...args) => git("-C", destination, ...args)
bare("config", "user.name", "Test")
bare("config", "user.email", "test@example.com")
const tree = bare("mktree")
const base = bare("commit-tree", tree, "-m", "base")
bare("update-ref", "refs/heads/main", base)
const head = bare("commit-tree", tree, "-p", base, "-m", "repair")
const service = new Git()
const queue = new IntegrationQueue(service, destination, "main", { mode: "direct", review: true, batch: 2, revision: "one" })
await queue.initialize()
await queue.submit({ id: "repair", dependencies: [], core: false, head })
const revoked = new Set()
config.project = {
  scope: { localOnly: true }, projectId: "example.com/image/render",
  peers: { enrollment: randomUUID(), includes: id => !revoked.has(id), canContact: (from, to) => from !== to },
  integration: { queue, destination: "render/main" },
}
const replies = new Map()
const model = await scriptedModel({
  port,
  aside: "Project proof",
  reply(text) {
    const ask = [...text.matchAll(/PROOF (\w+) ([\w-]+)/g)].at(-1)
    if (!ask) return { text: "OK" }
    const [, tag, code] = ask
    const id = "call_tool_" + tag
    if (!text.includes('"' + id + '"')) return { call: { id, name: "execute", arguments: { code: Buffer.from(code, "base64url").toString() } } }
    const answer = text.slice(text.lastIndexOf('"tool_use_id":"' + id + '"'))
    replies.set(tag, answer)
    return { text: "OK" }
  },
})
const settings = join(homedir(), ".config", "opencode")
mkdirSync(settings, { recursive: true })
writeFileSync(join(settings, "opencode.json"), JSON.stringify(openCodeStandIn(model.url + "/v1", "project-proof")))
const host = createHost(config, {
  lifecycle: { running: () => true, stop: async () => host.stop() },
  crashes: installCrashReporting({ root: dataRoot, version: config.environment.version }),
  logPath: join(root, "proof.log"),
})
const client = randomUUID()
const call = (method, ...args) => invokeRuntime(socket, client, "mako:" + method, args)
async function turn(id, text, title) {
  const request = randomUUID()
  if (title) await call("live-start", "opencode", folder, { conversationId: id, title, modeId: "access:full", initialRequest: { id: request, text, attachments: [] } })
  else await call("live-prompt", id, request, text, [])
  for (const deadline = Date.now() + 90000; Date.now() < deadline; await delay(250)) {
    const snapshot = await call("live-snapshot", id)
    const state = snapshot.requests.find(row => row.id === request)?.status
    if (state === "completed") return snapshot.threadId
    if (state === "failed") throw new Error(snapshot.session.error ?? "Scripted turn failed")
  }
  throw new Error("Scripted turn did not settle")
}
async function exercise(id, tag, code, expected) {
  await turn(id, "PROOF " + tag + " " + Buffer.from(code).toString("base64url"))
  assert.match(replies.get(tag) ?? "", expected)
  console.log("passed", tag)
}
try {
  await host.start()
  const a = randomUUID(), b = randomUUID()
  const first = await turn(a, "Check gamma413", "Tester")
  process.env.MAKO_OPENCODE_API_PORT = String(port + 5)
  const second = await turn(b, "Check output", "Renderer")
  assert.ok(first && second && first !== second)
  const read = () => call("project-coordination", { threadId: first })
  const record = await read()
  assert.equal(record.projectId, config.project.projectId)
  assert.equal(record.queue.destination, "render/main")
  assert.equal(await queue.run({
    authorize: async () => ({ approved: true, allowed: true }),
    test: async candidate => {
      const { active } = (await read()).queue
      assert.equal(active.phase, "testing")
      assert.ok(!("owner" in active))
      assert.equal(bare("rev-parse", candidate + "^{tree}"), tree)
      return "pass"
    },
  }), "landed")
  const { queue: result } = await read()
  assert.equal(result.attempts.length, 1)
  assert.equal(result.attempts[0].candidate, bare("rev-parse", "main"))
  console.log("passed queue read and conditional publish")
  await exercise(a, "discovery", 'return await tools.mako.project_peers({query:"Renderer"})', new RegExp(second))
  await exercise(a, "send", 'return await tools.mako.project_send(' + JSON.stringify({ to: second, topic: "image", kind: "evidence", text: "case413", clientKey: "once" }) + ')', /stored/)
  await exercise(b, "receive", 'return await tools.mako.project_inbox({})', /case413/)
  await exercise(b, "search", 'return await tools.mako.thread_search({thread:"project",query:["gamma413"]})', /gamma413/)
  revoked.add(first)
  await exercise(b, "revoked", 'return await tools.mako.project_peers({query:"Tester"})', /peers/)
  assert.ok(!replies.get("revoked").includes(first))
} finally {
  await host.stop()
  await service.close()
  await model.close()
}
