import "./lib/harness-launch-guard.mjs"
import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Git } from "@mako/git"
import { installCrashReporting } from "@mako/host/base/crash"
import { createHost } from "@mako/host/create-host"
import { processHostConfig } from "@mako/host/host-config"
import { ThreadStore, threadStorePath } from "@mako/host/threads/store"
import { projectAuthorities, provisionProjectQueue, submitProjectChange } from "@mako/host/git/project-worker"
import { IntegrationQueue } from "@mako/host/git/integration-queue"
import { invokeRuntime } from "@mako/host/transport/connection"
import { openCodeStandIn } from "./lib/stand-in-configs.mjs"
import { scriptedModel } from "./scripted-model.ts"

// Run only in a fresh, sealed process. Use the ordinary desktop method for mail consent.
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
const openQueue = () => new IntegrationQueue(service, destination, "main", { mode: "direct", review: true, batch: 2, revision: "one" })
const queue = openQueue()
await queue.initialize()
await queue.submit({ id: "repair", dependencies: [], core: false, head })
let run, first
const read = () => call("project-coordination", { threadId: first })
const worker = {
    authorize: async () => ({ approved: true, allowed: true }),
    test: async candidate => {
      const { active } = (await read()).queue
      assert.equal(active.phase, "testing")
      assert.ok(!("owner" in active))
      assert.equal(bare("rev-parse", candidate + "^{tree}"), tree)
      return "pass"
    },
  }
config.project = {
  scope: { localOnly: true }, projectId: "example.com/image/render",
  integration: {
    queue, destination: "render/main",
    dispatch: { worker, permits: id => id === first, connect: runner => { run = runner } },
  },
}
const replies = new Map()
const notices = new Map()
const calls = new Map()
const model = await scriptedModel({
  port,
  aside: "Project proof",
  reply(text) {
    const ask = [...text.matchAll(/PROOF (\w+) ([\w-]+)/g)].at(-1)
    if (!ask) return { text: "OK" }
    const [, tag, code] = ask
    calls.set(tag, (calls.get(tag) ?? 0) + 1)
    if (!notices.has(tag)) notices.set(tag, text.split("· image — case413").length - 1)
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
process.exitCode = 1
const crashes = installCrashReporting({ root: dataRoot, version: config.environment.version })
const open = () => createHost(config, {
  lifecycle: { running: () => true, stop: async () => host.stop() },
  crashes,
  logPath: join(root, "proof.log"),
})
let host = open()
const client = randomUUID()
const call = (method, ...args) => invokeRuntime(socket, client, "mako:" + method, args)
const a = randomUUID(), b = randomUUID()
async function turn(id, text, title) {
  // Restoring either provider can start its native server again.
  process.env.MAKO_OPENCODE_API_PORT = String(port + (id === a ? 2 : 5))
  const request = randomUUID()
  if (title) await call("live-start", "opencode", folder, { conversationId: id, title, modeId: "access:full", initialRequest: { id: request, text, attachments: [] } })
  else await call("live-prompt", id, request, text, [])
  for (const deadline = Date.now() + 90000; Date.now() < deadline; await delay(250)) {
    const snapshot = await call("live-snapshot", id)
    const state = snapshot.requests.find(row => row.id === request)?.status
    if (state === "completed" && snapshot.session.status === "ready") return snapshot.threadId
    if (state === "failed") throw new Error(snapshot.session.error ?? "Scripted turn failed")
  }
  throw new Error("Scripted turn did not settle")
}
async function exercise(id, tag, code, expected) {
  await turn(id, "PROOF " + tag + " " + Buffer.from(code).toString("base64url"))
  assert.equal(calls.get(tag), 2, "One tool request and one model completion for " + tag)
  assert.match(replies.get(tag) ?? "", expected)
  console.log("passed", tag)
}
try {
  await host.start()
  first = await turn(a, "Check gamma413", "Tester")
  const second = await turn(b, "Check output", "Renderer")
  assert.ok(first && second && first !== second)
  const record = await read()
  const roster = snapshot => snapshot.threads.map(row => row.threadId).sort()
  assert.deepEqual(roster(record), [first, second].sort())
  assert.equal(record.projectId, config.project.projectId)
  assert.equal(record.queue.destination, "render/main")
  await assert.rejects(run(second, "run"), /cannot run/)
  assert.equal(bare("rev-parse", "main"), base)
  assert.deepEqual(await run(first, "run"), { outcome: "landed", recorded: true })
  const { queue: result } = await read()
  assert.equal(result.attempts.length, 1)
  assert.equal(result.attempts[0].candidate, bare("rev-parse", "main"))
  const recorded = await read()
  assert.equal(recorded.evidence.length, 1)
  assert.equal(recorded.evidence[0].revision, result.attempts[0].candidate)
  assert.equal(recorded.evidence[0].source, "queue/render%2Fmain/" + result.attempts[0].batch + "/repair")
  console.log("passed worker authorization, conditional publish and evidence read")
  const workerProject = config.project
  await host.stop()
  delete config.project
  host = open()
  await host.start()
  const source = (...args) => git("-C", folder, ...args)
  const commit = (name, text) => {
    writeFileSync(join(folder, name), text)
    source("add", name)
    source("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", name)
    return source("rev-parse", "HEAD")
  }
  const localBase = commit("start", "initial\n")
  const staging = (action = "inspect", options = {}) => call("project-staging", { threadId: first, action, ...options })
  const permissions = (action = "read", details = {}) => call("project-mail", { action, threadId: first, ...details })
  const absent = /undefined|not found|unknown|access|not a function|unavailable/i
  const discover = 'return await tools.mako.project_peers({query:"Renderer"})'
  await exercise(a, "automatic", discover, new RegExp(second))
  const initial = await permissions()
  assert.equal(initial.enabled, true)
  assert.equal((await read()).projectId, record.projectId)
  assert.equal(existsSync(join(dataRoot, "project-mail.sqlite")), false)
  assert.equal(existsSync(join(dataRoot, "project-mail.json")), false)
  const revoked = await permissions("revoke", { revision: initial.revision })
  assert.equal(revoked.enabled, false)
  await exercise(a, "off", discover, absent)
  const approval = { revision: revoked.revision }
  const allowed = await permissions("enable", approval)
  assert.equal(allowed.enabled, true)
  assert.equal((await read()).queue, undefined)
  await assert.rejects(permissions("enable", approval))
  await exercise(a, "liveApproval", discover, new RegExp(second))
  await host.stop()
  host = open()
  await host.start()
  assert.deepEqual(await permissions(), allowed)
  console.log("passed ordinary start, default messaging, stale edit refusal and restart")
  await exercise(a, "discovery", discover, new RegExp(second))
  await exercise(a, "send", 'return await tools.mako.project_send(' + JSON.stringify({ to: second, topic: "image", kind: "evidence", text: "case413", clientKey: "once" }) + ')', /stored/)
  await exercise(b, "receive", 'return await tools.mako.project_inbox({})', /case413/)
  assert.equal(notices.get("receive"), 1)
  await exercise(b, "search", 'return await tools.mako.thread_search({thread:"project",query:["gamma413"]})', /gamma413/)
  assert.equal(notices.get("search"), 1, "the conversation retains only the original notice")
  await exercise(b, "reverse", 'return await tools.mako.project_peers({query:"Tester"})', /peers/)
  assert.ok(replies.get("reverse").includes(first))
  const beforeStaging = await staging()
  assert.equal(beforeStaging.phase, "new")
  const alongsideMail = await staging("enable", { context: beforeStaging.context, commit: localBase })
  assert.equal(alongsideMail.phase, "running")
  assert.deepEqual(await permissions(), allowed)
  const otherSession = await staging("inspect", { threadId: second })
  assert.equal(otherSession.original, false)
  await assert.rejects(staging("submit", { threadId: second, context: otherSession.context, commit: commit("other", "other\n") }))
  assert.equal((await permissions("revoke", { revision: allowed.revision })).enabled, false)
  await assert.rejects(permissions("enable", approval))
  await exercise(a, "revoked", discover, absent)
  assert.ok(!replies.get("revoked").includes(second))
  assert.equal((await staging()).phase, "running")
  assert.equal((await staging("disable", { context: alongsideMail.context })).phase, "disabled")
  assert.equal((await permissions()).enabled, false)
  const [mailFixture] = await projectAuthorities(service, dataRoot)
  await host.stop()
  renameSync(mailFixture.root, join(root, "with-mail.git"))
  console.log("passed independent desktop controls and refusal of a second enrolled Thread")
  config.project = workerProject
  config.project.integration.queue = openQueue()
  host = open()
  await host.start()
  assert.deepEqual(roster(await read()), roster(record))
  const alongside = await permissions()
  assert.equal(alongside.enabled, false)
  const both = await permissions("enable", { ...approval, revision: alongside.revision })
  assert.equal(both.enabled, true)
  assert.deepEqual((await read()).queue, recorded.queue)
  assert.deepEqual(await run(first, "run"), { outcome: "idle", recorded: true })
  assert.deepEqual(await permissions(), both)
  assert.equal((await permissions("revoke", { revision: both.revision })).enabled, false)
  assert.deepEqual(await run(first, "run"), { outcome: "idle", recorded: true })
  assert.deepEqual((await read()).queue, recorded.queue)
  console.log("passed queue access across peer approval, worker run and peer revocation")
  const archive = archived => call("thread-archive", { id: randomUUID(), target: { kind: "live", id: b }, archived })
  await archive(true)
  assert.deepEqual(roster(await read()), [first])
  await assert.rejects(call("project-coordination", { threadId: second }), /local Thread/)
  await archive(false)
  assert.deepEqual(roster(await read()), [first, second].sort())
  console.log("passed exact roster, archive exclusion and restore")
  const oldRun = run
  await host.stop()
  await assert.rejects(oldRun(first, "run"))
  // Exercise an actual placement handoff between two disposable stores with the host stopped.
  const from = new ThreadStore(threadStorePath(config.environment.userRoot))
  const to = new ThreadStore(join(root, "other-device.sqlite"))
  try {
    const move = randomUUID()
    from.beginMove({ move, thread: second, actor: from.person(), target: to.self })
    const handoff = from.release({ move, actor: from.person(), operationId: randomUUID() })
    const receipt = to.claim({ operationId: randomUUID(), actor: to.person(), handoff })
    from.confirm({ receipt, actor: from.person(), operationId: randomUUID() })
    assert.equal(from.execution(from.journalPlacement(b).session).state, "elsewhere")
  } finally {
    from.close()
    to.close()
  }
  config.project.integration.queue = openQueue()
  host = open()
  await host.start()
  assert.deepEqual(roster(await read()), [first])
  await assert.rejects(call("project-coordination", { threadId: second }), /local Thread/)
  console.log("passed elsewhere exclusion after handoff")
  assert.deepEqual(await run(first, "reconcile"), { outcome: "reconcile", recorded: true })
  assert.deepEqual(await run(first, "run"), { outcome: "idle", recorded: true })
  const restored = await read()
  assert.equal(restored.version, recorded.version)
  assert.deepEqual(restored.evidence, recorded.evidence)
  assert.deepEqual(restored.queue, recorded.queue)
  console.log("passed restart and idempotent worker reconciliation")
  await host.stop()
  delete config.project
  host = open()
  await host.start()
  assert.equal((await read()).queue, undefined)
  assert.equal(await call("project-peer", {}, {}), "access")
  console.log("passed unenrolled queue absence")
  await host.stop()

  // Normal startup, without HostConfig.project or a callback supplied by this proof.
  const local = await provisionProjectQueue(service, dataRoot, folder, JSON.stringify({
    projectId: record.projectId, threadId: first, scope: { localOnly: true }, base: localBase,
    publication: "local-integration-only", destination: "Render integration", test: "git-diff-check",
  }))
  const accepted = commit("edges", "edges\n")
  await submitProjectChange(service, local, folder, accepted)
  const receipt = async (oid, status) => {
    for (const deadline = Date.now() + 30000; Date.now() < deadline; await delay(100)) {
      const snapshot = await read()
      const row = snapshot.queue?.changes.find(change => change.head === oid)
      const attempt = snapshot.queue?.attempts.find(item => item.ids.includes(row?.id))
      if (row?.status === status && attempt?.candidate && snapshot.evidence.some(item => item.revision === attempt.candidate)) return snapshot
    }
    throw new Error("No local queue receipt and evidence")
  }
  host = open()
  await host.start()
  const landed = await receipt(accepted, "landed")
  assert.equal((await permissions()).enabled, false)
  await exercise(a, "queueOnly", discover, absent)
  assert.ok(!replies.get("queueOnly").includes(second))
  console.log("passed queue operation after revocation without restoring peer access")
  assert.ok(landed.evidence.some(item => item.summary.startsWith("git diff --check passed")))
  const tip = () => git("-C", local, "rev-parse", "integration")
  assert.equal(landed.queue.changes[0].commit, tip())
  assert.equal(landed.queue.attempts[0].candidate, tip())
  const bad = commit("bad", "trailing space \n")
  await submitProjectChange(service, local, folder, bad)
  const failed = await receipt(bad, "failed")
  assert.equal(failed.queue.attempts[1].result, "fail")
  assert.equal(landed.queue.changes[0].commit, tip())
  console.log("passed normal launch, offline request, live request, exact candidate, failed check and desk evidence")
  await host.stop()
  host = open()
  await host.start()
  const reopened = await read()
  assert.deepEqual(reopened.evidence, failed.evidence)
  assert.deepEqual(reopened.queue, failed.queue)
  console.log("passed local queue restart without duplicate evidence")
  // Retain the offline fixture separately. The normal desk now starts without an authority.
  await host.stop()
  renameSync(local, join(root, "offline.git"))
  host = open()
  await host.start()
  const fresh = await staging()
  assert.equal(fresh.phase, "new")
  const enable = { context: fresh.context, commit: localBase }
  await assert.rejects(staging("enable", { ...enable, commit: "HEAD" }))
  await assert.rejects(staging("enable", { ...enable, commit: "--upload-pack=other" }))
  await assert.rejects(staging("enable", { ...enable, threadId: second }))
  await assert.rejects(invokeRuntime(socket, randomUUID(), "mako:project-staging", [{ threadId: first, action: "enable", ...enable }]))
  await assert.rejects(invokeRuntime(socket, client, "mako:project-staging", [{ threadId: first, action: "enable", ...enable }], 1, { sessionProof: randomUUID() }))
  assert.equal((await projectAuthorities(service, dataRoot)).length, 0)
  const active = await staging("enable", enable)
  assert.equal(active.phase, "running")
  assert.equal(active.queue.changes.length, 0)
  await assert.rejects(staging("enable", enable))
  const [authority] = await projectAuthorities(service, dataRoot)
  await assert.rejects(submitProjectChange(service, authority.root, folder, accepted))
  const submit = commit => staging("submit", { context: active.context, commit })
  const settle = async count => {
    for (const deadline = Date.now() + 30000; Date.now() < deadline; await delay(100)) {
      const view = await staging()
      if (view.queue.changes.length === count && !view.queue.active && view.queue.changes.every(row => row.status !== "queued")) return view.queue
    }
    throw new Error("Missing staging receipt")
  }
  await Promise.all([submit(accepted), submit(bad), submit(accepted)])
  const history = await settle(2)
  assert.equal(history.changes.find(row => row.head === bad).status, "failed")
  assert.equal(history.changes.find(row => row.head === accepted).commit, git("-C", authority.root, "rev-parse", "integration"))
  assert.equal(source("rev-parse", "main"), bad)
  assert.equal(git("-C", authority.root, "remote"), "")
  assert.equal((await read()).queue, undefined)
  assert.deepEqual((await read()).evidence, failed.evidence)
  await host.stop()
  host = open()
  await host.start()
  const again = await staging()
  assert.deepEqual(again.queue, history)
  await assert.rejects(submit(bad))
  assert.equal((await staging("disable", { context: again.context })).phase, "disabled")
  await host.stop()
  host = open()
  await host.start()
  const off = await staging()
  assert.equal(off.phase, "disabled")
  assert.deepEqual(off.queue, history)
  await assert.rejects(staging("submit", { context: off.context, commit: accepted }))
  console.log("passed local owner, fresh destination, simultaneous and duplicate submissions, stale context, restart and durable disable")
  await host.stop()
  renameSync(authority.root, join(root, "disabled.git"))
  const reading = Promise.withResolvers()
  let checks = 0
  config.projectResults = {
    policy: "desktop-suite",
    async read({ candidate, policy, signal }) {
      if (++checks === 1) return { candidate, policy, expiresAt: Date.now() - 1, passed: true }
      reading.resolve(signal)
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
      return { candidate, policy, expiresAt: Date.now() + 60000, passed: true }
    },
  }
  host = open()
  await host.start()
  const checked = await staging("enable", { context: (await staging()).context, commit: localBase })
  assert.equal(checked.policy, config.projectResults.policy)
  await staging("submit", { context: checked.context, commit: accepted })
  const held = await settle(1)
  assert.equal(held.changes[0].status, "blocked")
  assert.equal(held.attempts[0].result, "pass")
  const [guarded] = await projectAuthorities(service, dataRoot)
  assert.equal(git("-C", guarded.root, "rev-parse", "integration"), localBase)
  console.log("passed Git check while stale application evidence held the candidate")
  const clean = commit("bad", "corrected\n")
  const deadline = setTimeout(() => reading.reject(new Error("No candidate reached the result reader")), 30000)
  await staging("submit", { context: checked.context, commit: clean })
  const pending = await reading.promise.finally(() => clearTimeout(deadline))
  assert.equal((await staging()).queue.active.phase, "testing")
  assert.equal((await permissions()).enabled, false)
  const stopped = await staging("disable", { context: checked.context })
  assert.equal(pending.aborted, true)
  assert.equal(stopped.phase, "disabled")
  assert.equal(stopped.queue.active, undefined)
  assert.equal(git("-C", guarded.root, "rev-parse", "integration"), localBase)
  await host.stop()
  host = open()
  await host.start()
  const disabled = await staging()
  assert.equal(disabled.phase, "disabled")
  assert.deepEqual(disabled.queue, stopped.queue)
  assert.equal((await permissions()).enabled, false)
  assert.equal(checks, 2)
  assert.equal(git("-C", guarded.root, "rev-parse", "integration"), localBase)
  console.log("passed disable during application verification, late pass refused and restart without dispatch")

  process.exitCode = 0
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await host.stop()
  await service.close()
  await model.close()
}
// End the sealed host process after all hosts and their external resources have closed.
process.exit(process.exitCode)
