// A command names its Session (`MAKO_SESSION_ID`) and proves it (`MAKO_SESSION_PROOF`): the host takes the Session as
// verified only with its proof, refuses what only a lead may do to a claim without one, and says who made every call
// that changes something, never what it carried (`base/session-proof.ts`, `transport/callers.ts`).
//
//   npx tsx scripts/test-session-proof.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { followHostLog } from "@mako/host/base/host-log"
import { SessionProofs, sessionProofKeyFile } from "@mako/host/base/session-proof"
import { SESSION_PROOF_VARIABLE } from "@mako/host/contracts/agent-tools"
import { SESSION_VARIABLE } from "@mako/host/contracts/thread-identity"
import { LEAD_ONLY, callChanges, callerOf, callerRefusal, callerWords, type CallerProofs } from "@mako/host/transport/callers"
import { HostMethods } from "@mako/host/transport/methods"
import { startWebHost } from "@mako/host/transport/server"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { applyThreadEnvironment } from "@mako/host/workspaces/thread-environment"
import { commandEnvironment } from "@mako/host/workspaces/environment-tools"
import { RecipeSchema } from "@mako/host/workspaces/thread-recipe"
import { localHost } from "../packages/client/src/transport.ts"

const root = await mkdtemp(join(tmpdir(), "mako-session-proof-"))
try {
  // The key: made once, private, shared by every host of the user, and one proof per Session.
  const file = sessionProofKeyFile(root)
  const proofs = new SessionProofs(file)
  const proof = proofs.prove("s-apex")
  assert.ok(proof && proof.length >= 40)
  assert.equal((await stat(file)).mode & 0o777, 0o600, "the key is the person's alone")
  assert.ok(proofs.verify("s-apex", proof))
  assert.ok(!proofs.verify("s-fin", proof), "one Session's proof proves no other")
  assert.ok(!proofs.verify("s-apex", undefined))
  assert.ok(!proofs.verify("s-apex", `${proof.slice(0, -1)}${proof.endsWith("A") ? "B" : "A"}`))
  assert.equal(new SessionProofs(file).prove("s-apex"), proof, "another host of the user reads the same key")
  await writeFile(file, "short")
  assert.notEqual(new SessionProofs(file).prove("s-apex"), undefined, "a key cut short is replaced")
  const unkept = new SessionProofs(join(root, "missing", "folder", "key"))
  assert.equal(unkept.prove("s-apex"), undefined, "no key, no proof")
  assert.ok(!unkept.verify("s-apex", proof))
  const keyed = new SessionProofs(join(root, "keyed"))

  // The agent's environment: its Session and proof set last, over anything the person or a recipe set, and cleared
  // from what a Mako started inside a Thread inherited.
  const environment = { app: AppKeySchema.parse("folder-0123456789abcdef"), host: "t.localhost", port: 41000, ports: 10, dataDir: join(root, "data"), session: "s-fin", sessionProof: keyed.prove("s-fin"), variables: { [SESSION_VARIABLE]: "s-apex", [SESSION_PROOF_VARIABLE]: "forged" }, values: { [SESSION_VARIABLE]: "s-apex" } }
  const env: NodeJS.ProcessEnv = { [SESSION_PROOF_VARIABLE]: "inherited" }
  applyThreadEnvironment(env, environment)
  assert.equal(env[SESSION_VARIABLE], "s-fin")
  assert.equal(env[SESSION_PROOF_VARIABLE], keyed.prove("s-fin"))
  const cleared: NodeJS.ProcessEnv = { [SESSION_VARIABLE]: "s-apex", [SESSION_PROOF_VARIABLE]: "inherited" }
  applyThreadEnvironment(cleared, { ...environment, session: undefined, sessionProof: undefined, variables: {}, values: {} })
  assert.equal(cleared[SESSION_VARIABLE], undefined)
  assert.equal(cleared[SESSION_PROOF_VARIABLE], undefined, "a Mako started from a Thread's shell passes on no proof")
  const app = commandEnvironment({ ...environment, variables: {}, values: {} })
  assert.equal(app[SESSION_VARIABLE], "s-fin", "an app names the Session that started it")
  assert.equal(app[SESSION_PROOF_VARIABLE], undefined, "but can't prove it")
  for (const name of [SESSION_VARIABLE, SESSION_PROOF_VARIABLE]) {
    assert.ok(!RecipeSchema.safeParse({ values: { [name]: "x" } }).success, `a recipe can't set ${name}`)
    assert.ok(!RecipeSchema.safeParse({ processes: { web: { command: "npm run dev", values: { [name]: "x" } } } }).success, `nor can a recipe's process`)
  }

  // Who calls, and what a claim may do.
  const live = new Set(["s-apex", "s-fin"])
  const checks: CallerProofs = { verify: (session, given) => keyed.verify(session, given), live: (session) => live.has(session) }
  const apex = { kind: "agent", session: "s-apex" }
  const carrying = (session: string) => ({ sessionProof: keyed.prove(session) ?? "" })
  assert.deepEqual(callerOf([apex], "web:1", carrying("s-apex"), checks), { kind: "session", session: "s-apex", verified: true })
  assert.deepEqual(callerOf([apex], "web:1", carrying("s-fin"), checks), { kind: "session", session: "s-apex", verified: false }, "a Fin's proof doesn't make it its Apex")
  assert.deepEqual(callerOf([apex], "web:1", {}, checks), { kind: "session", session: "s-apex", verified: false }, "a claim through the socket alone")
  assert.deepEqual(callerOf([apex], "web", undefined, checks), { kind: "session", session: "s-apex", verified: true }, "a Thread's own tools, called by the host's own code")
  assert.deepEqual(callerOf([{ kind: "agent", session: "s-gone" }], "web:1", carrying("s-gone"), checks), { kind: "session", session: "s-gone", verified: false }, "an archived or deleted Session's proof proves nothing")
  assert.equal(callerWords(callerOf([{ kind: "person" }], "web:1", undefined, checks), "mako:live-start"), "desk")
  assert.equal(callerWords(callerOf([], "gateway:web:d-1", undefined, checks), "mako:live-start"), "web")
  assert.equal(callerWords(callerOf([], "gateway:desktop:d-2", undefined, checks), "mako:live-start"), "desktop")
  assert.equal(callerWords(callerOf([], "gateway:runtime:r-1", undefined, checks), "mako:live-start"), "cloud machine")
  assert.equal(callerWords(callerOf([], "gateway:runtime:gateway:t-1", undefined, checks), "mako:api-run-start"), "api key")
  assert.equal(callerWords(callerOf([{ kind: "apex", device: "d-3", thread: "t", session: "s" }], "gateway:runtime:gateway:t-1", undefined, checks), "mako:agents-place"), "apex")
  for (const channel of LEAD_ONLY) {
    assert.match(callerRefusal(channel, { kind: "session", session: "s-apex", verified: false }, "web:1") ?? "", /without its proof \(MAKO_SESSION_PROOF\)/, channel)
    assert.equal(callerRefusal(channel, { kind: "session", session: "s-apex", verified: true }, "web:1"), undefined)
    assert.equal(callerRefusal(channel, { kind: "desk" }, "web:1"), undefined, "the person's own calls")
  }
  assert.equal(callerRefusal("mako:agents-send", { kind: "session", session: "s-apex", verified: false }, "web:1"), undefined, "a claim still sends, labelled unverified")
  assert.ok(callChanges("mako:live-start") && callChanges("mako:agents-stop"))
  for (const passing of ["mako:git-status", "mako:account-usage", "mako:control-preview", "mako:thread-follow", "mako:watch-file"]) assert.ok(!callChanges(passing), `${passing} leaves no line`)

  // The method table: refuses a lead-only call from a claim, runs it with the proof, and logs each change once.
  const lines: Array<{ message: string; fields: unknown }> = []
  const stopHearing = followHostLog((line) => { if (line.scope === "calls") lines.push({ message: line.message, fields: line.fields }) })
  const table = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork, proofs: checks })
  const ran: string[] = []
  table.handle("mako:agents-stop", (_caller, input) => {
    ran.push(`stop ${input.child}`)
    return { stopped: [input.child] }
  })
  table.handle("mako:agents-send", (_caller, input) => {
    ran.push(`send ${input.to}`)
    return input.to === "nobody" ? { refused: "no-child", why: "no such Fin" } : { sent: true }
  })
  table.handle("mako:agents-list", () => ({ children: [] }))
  const secret = "the brief's secret words"
  await assert.rejects(table.invoke("mako:agents-stop", [apex, { child: "other-fin", reason: secret }], "web:cli", false, undefined, {}), /without its proof/, "a Fin claiming its Apex can't stop the Apex's other Fins")
  assert.deepEqual(ran, [])
  await table.invoke("mako:agents-stop", [apex, { child: "other-fin", reason: secret }], "web:cli", false, "9384d931-5cf3-46bc-87b5-7507a08a55a4", carrying("s-apex"))
  await table.invoke("mako:agents-send", [apex, { to: "fin", text: secret, clientKey: "k-1" }], "web:cli", false, undefined, {})
  await table.invoke("mako:agents-send", [apex, { to: "nobody", text: secret, clientKey: "k-2" }], "web:cli", false, undefined, carrying("s-apex"))
  await table.invoke("mako:agents-list", [apex, {}], "web:cli", false, undefined, {})
  assert.deepEqual(ran, ["stop other-fin", "send fin", "send nobody"])
  stopHearing()
  const said = lines.map(({ fields }) => fields)
  assert.deepEqual(said, [
    { method: "mako:agents-stop", caller: "session unverified", outcome: "refused" },
    { method: "mako:agents-stop", caller: "session verified", outcome: "done", correlationId: "9384d931-5cf3-46bc-87b5-7507a08a55a4" },
    { method: "mako:agents-send", caller: "session unverified", outcome: "done" },
    { method: "mako:agents-send", caller: "session verified", outcome: "refused" },
  ], "one line for each call that changes something, none for a read")
  const text = JSON.stringify(lines)
  assert.ok(!text.includes(secret) && !text.includes(keyed.prove("s-apex") ?? "-"), "never a value, never a proof")

  // Over the socket: the command's transport sends the proof its environment holds, and the host checks it.
  const socket = join(root, "host.sock")
  const host = await startWebHost(socket, (channel, args, client, history, correlationId, through) => table.invoke(channel, args, client, history, correlationId, through), async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [] })
  try {
    const was = process.env[SESSION_PROOF_VARIABLE]
    process.env[SESSION_PROOF_VARIABLE] = keyed.prove("s-apex")
    const shell = localHost({ socket })
    delete process.env[SESSION_PROOF_VARIABLE]
    const claim = localHost({ socket })
    if (was !== undefined) process.env[SESSION_PROOF_VARIABLE] = was
    assert.deepEqual(await shell.call("mako:agents-stop", [apex, { child: "fin-2" }]), { stopped: ["fin-2"] }, "the Apex's own shell stops its Fin")
    await assert.rejects(claim.call("mako:agents-stop", [apex, { child: "fin-3" }]), /without its proof/, "a shell that only names the Apex can't")
    shell.close()
    claim.close()
  } finally {
    await host.close()
  }
  console.log("session proof: a Session's proof makes its claim verified, a claim alone does nothing only a lead may, and each change is logged by caller, never by value")
} finally {
  await rm(root, { recursive: true, force: true })
}
