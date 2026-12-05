import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import { type Actor, type ClientSession, type ServedRuntime } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { type PlaceDevice, type PlaceLink } from "@mako/host/conversations/agent-places"
import { declareAgentMethods } from "@mako/host/conversations/agent-tools"
import { remoteKey } from "@mako/host/conversations/placed-checkouts"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import { HostMethods } from "@mako/host/transport/methods"
import { APEX_DECIDE, briefText, FROM_AGENTS, LEAD_BRIEF, mergeDecisionPacket } from "@mako/host/contracts/children"
import { buildRolePreset, FinTuningSourceSchema, resolveFinTuning, resolveRoleTarget, type FinPolicy } from "@mako/host/contracts/fin-tuning"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { digest, type Notice } from "@mako/host/conversations/agent-wakes"
import { spendByRole } from "@mako/host/conversations/agent-status"
import type { SessionModel } from "@mako/sessions/settings"
import { AgentsWorld, HARNESSES, type Script, type WorldOptions } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * Lead Fins and what they carry, in the engine's test world (`AgentsWorld`, a scripted model on each harness's id):
 * - the guidance that sends a multi-Fin wave to one `role: "lead"` Fin, and a lead Fin reopened by a later message;
 * - a brief's Decision Packet, merged into the briefs of the Fins its Fin starts, here and on a placed device;
 * - a start's `touches` against another Apex's queued, starting and placed Fins, a Fin writing into another Fin's
 *   touches (`scopeDrift`) and a done report's files outside its own (`outsideTouches`);
 * - opt-in role routing, kept as a rule's source on the edge so builds before it read the Fin, and `spend.byRole`.
 */

const root = testScratch("mako-lead-fleet-")

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what: string, done: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await delay(10)
  }
}

function model(id: string, label: string): SessionModel {
  return { id, label, options: [] }
}

const CLAUDE_MODELS: SessionModel[] = [
  model("claude-opus-5-5", "Opus 5.5"),
  model("claude-sonnet-4-6", "Sonnet 4.6"),
  model("claude-haiku-4-5", "Haiku 4.5"),
]

const CODEX_MODELS: SessionModel[] = [
  model("gpt-5.4-codex", "GPT-5.4 Codex"),
  model("gpt-5.4-mini", "GPT-5.4 Mini"),
]

// ---------------------------------------------------------------------------
// Slice 1 & 2: Lead Wave Default + Decision Packet Verbatim Inheritance
// ---------------------------------------------------------------------------

test("Slice 1 & 2: APEX_DECIDE & LEAD_BRIEF guide multi-Fin waves to lead Fins and mergeDecisionPacket preserves constraints", () => {
  assert.match(APEX_DECIDE, /role: "lead"/)
  assert.match(APEX_DECIDE, /brief\.packet/)
  assert.match(APEX_DECIDE, /reopens on agents_send/)
  assert.match(LEAD_BRIEF, /brief\.packet/)

  const parent = {
    goal: "Unify auth middleware across API and gateway",
    decisions: ["Use opaque session headers for internal calls"],
    rejected: ["Rejected JWT cookies due to cross-subdomain CSRF surface"],
    patterns: ["Follow packages/host/src/auth/session.ts"],
    sourceRef: "thread:claude:parent-1",
  }
  const merged = mergeDecisionPacket(parent, {
    decisions: ["Add strict schema validation at ingress"],
    rejected: ["Rejected JWT cookies due to cross-subdomain CSRF surface", "Rejected wildcard CORS"],
  })
  assert.ok(merged)
  assert.equal(merged.goal, parent.goal)
  assert.deepEqual(merged.decisions, [
    "Use opaque session headers for internal calls",
    "Add strict schema validation at ingress",
  ])
  assert.deepEqual(merged.rejected, [
    "Rejected JWT cookies due to cross-subdomain CSRF surface",
    "Rejected wildcard CORS",
  ])
  assert.equal(merged.sourceRef, "thread:claude:parent-1")

  const prompt = briefText({ objective: "Implement ingress middleware", packet: merged }, "ingress", "worker")
  assert.match(prompt, /Decision Packet \(inherited verbatim\):/)
  assert.match(prompt, /Rejected alternatives \(do not re-introduce\):/)
  assert.match(prompt, /Rejected JWT cookies/)
  assert.match(prompt, /Source context \(pull via thread_history only if needed\): thread:claude:parent-1/)
})

test("Slice 1 & 2 (engine): lead Fin inherits packet verbatim to workers and reopens cleanly on revision", async () => {
  let leadChild: string | undefined
  let workerPrompt: string | undefined
  let leadTurns = 0

  const script: Script = async (turn) => {
    if (turn.text.includes("Lead the auth wave")) {
      leadTurns += 1
      if (leadTurns === 1) {
        const started = await turn.world.agents.start(turn.caller, {
          name: "worker-a",
          brief: { objective: "Build token parser" },
          touches: ["src/auth/parser.ts"],
          clientKey: "w-a",
        })
        assert.ok(!("refused" in started), JSON.stringify(started))
        return "Started worker-a."
      }
      return "Revision handled by reopened lead."
    }
    if (turn.text.includes("Build token parser")) {
      workerPrompt = turn.text
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Token parser implemented.", clientKey: "wa-done" })
      return "done"
    }
    if (turn.text.includes(FROM_AGENTS) && turn.text.includes("worker-a")) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Auth wave complete.", clientKey: "lead-done" })
      return "reported to apex"
    }
    if (turn.text.includes("Please adjust header casing")) {
      leadTurns += 1
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Adjusted header casing.", clientKey: "lead-rev" })
      return "revised"
    }
    return "ok"
  }

  const w = new AgentsWorld({ root: join(root, "lead-packet"), script })
  try {
    const apex = await w.apex("claude", "full")
    const started = await w.agents.start(apex.caller, {
      name: "auth-lead",
      role: "lead",
      cwd: w.root,
      brief: {
        objective: "Lead the auth wave",
        packet: {
          goal: "Ship zero-cookie auth",
          decisions: ["Opaque headers everywhere"],
          rejected: ["Rejected JWT cookies"],
        },
      },
      clientKey: "start-lead",
    })
    assert.ok(!("refused" in started), JSON.stringify(started))
    leadChild = started.child

    await until("worker prompt received", () => workerPrompt !== undefined)
    assert.match(workerPrompt!, /Ship zero-cookie auth/, "worker inherited goal verbatim")
    assert.match(workerPrompt!, /Opaque headers everywhere/, "worker inherited decisions verbatim")
    assert.match(workerPrompt!, /Rejected JWT cookies/, "worker inherited rejected alternatives verbatim")
    assert.match(workerPrompt!, /Source context \(pull via thread_history only if needed\):/, "worker received pull-on-demand sourceRef")

    await until("apex received lead done", () => w.prompts.some((p) => p.conversation === apex.conversation && p.text.includes("Auth wave complete.")))

    // Lead settles normally; later revision reopens the exact same lead Fin cleanly
    const sent = await w.agents.send(apex.caller, { to: leadChild!, text: "Please adjust header casing", clientKey: "rev-1" })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await until("apex received revision", () => w.prompts.some((p) => p.conversation === apex.conversation && p.text.includes("Adjusted header casing.")))
    assert.ok(leadTurns >= 2, "lead handled initial wave and later revision")
  } finally {
    await w.close()
  }
})

// ---------------------------------------------------------------------------
// Cross-Apex overlap, scope drift and outsideTouches
// ---------------------------------------------------------------------------

test("cross-Apex queued overlap, mid-flight scope drift and the outsideTouches audit", async () => {
  let holdFinA: (() => void) | undefined
  let holdFinB: (() => void) | undefined
  let finACaller: Parameters<AgentsWorld["agents"]["report"]>[0] | undefined
  let finAConv = ""

  const script: Script = async (turn) => {
    if (turn.text.includes("Work on module A")) {
      finACaller = turn.caller
      finAConv = turn.conversation
      await new Promise<void>((resolve) => {
        holdFinA = resolve
      })
      return "done A"
    }
    if (turn.text.includes("Work on module B")) {
      await new Promise<void>((resolve) => {
        holdFinB = resolve
      })
      return "done B"
    }
    return "ok"
  }

  const w = new AgentsWorld({
    root: join(root, "slice4"),
    script,
  })
  try {
    const apex1 = await w.apex("claude", "full")
    const apex2 = await w.apex("claude", "full")
    const finCwd = w.root

    // Start Fin A (touches src/a.ts) and Fin B (touches src/b.ts) under Apex 1
    const startedA = await w.agents.start(apex1.caller, {
      name: "fin-a",
      cwd: finCwd,
      brief: { objective: "Work on module A" },
      touches: ["src/a.ts"],
      clientKey: "s4-a",
    })
    assert.ok(!("refused" in startedA), JSON.stringify(startedA))
    const startedB = await w.agents.start(apex1.caller, {
      name: "fin-b",
      cwd: finCwd,
      brief: { objective: "Work on module B" },
      touches: ["src/b.ts"],
      clientKey: "s4-b",
    })
    assert.ok(!("refused" in startedB), JSON.stringify(startedB))

    // Queue Fin C under Apex 1 touching src/auth/ (after fin-a)
    const queuedC = await w.agents.start(apex1.caller, {
      name: "fin-c",
      cwd: finCwd,
      brief: { objective: "Work on auth" },
      touches: ["src/auth/"],
      after: ["fin-a"],
      clientKey: "s4-c",
    })
    assert.ok(!("refused" in queuedC), JSON.stringify(queuedC))

    // Cross-Apex queued overlap: Apex 2 tries to start a Fin touching src/auth/login.ts -> refused!
    const overlap = await w.agents.start(apex2.caller, {
      name: "other-auth",
      cwd: finCwd,
      brief: { objective: "Edit auth login" },
      touches: ["src/auth/login.ts"],
      clientKey: "s4-other",
    })
    assert.ok("refused" in overlap && overlap.refused === "overlap", `expected cross-Apex queued overlap refusal, got ${JSON.stringify(overlap)}`)

    await until("fin-a running", () => finACaller !== undefined)

    // Mid-flight scope drift: Fin A edits src/b.ts (belongs to active fin-b!) and package.json (unowned)
    w.agents.wrote(finAConv, {
      callId: "c1",
      status: "completed",
      effects: [
        { kind: "modify", path: join(finCwd, "src/b.ts") },
        { kind: "modify", path: join(finCwd, "package.json") },
      ],
    })
    await until("apex1 receives soft scopeDrift warning", () =>
      w.prompts.some((p) => p.conversation === apex1.conversation && p.text.includes("edited files outside declared touches")),
    )

    // Its done report names the files it edited outside its touches, and goes as any report does.
    const okReport = await w.agents.report(finACaller!, { status: "done", summary: "Module A finished cleanly.", clientKey: "r-a-3" })
    assert.ok(!("refused" in okReport), JSON.stringify(okReport))
    assert.deepEqual(okReport.outsideTouches?.sort(), ["package.json", "src/b.ts"])

    holdFinA?.()
    holdFinB?.()
    await until("apex1 receives done digest with outsideTouches audit", () =>
      w.prompts.some((p) => p.conversation === apex1.conversation && p.text.includes("also edited 2 files outside touches")),
    )
  } finally {
    await w.close()
  }
})

// ---------------------------------------------------------------------------
// Opt-in role routing and spend.byRole
// ---------------------------------------------------------------------------

test("Slice 6 (unit): buildRolePreset, resolveRoleTarget, resolveFinTuning, FinDefaultsStore, and spendByRole", () => {
  const available = [
    { harness: "claude", models: CLAUDE_MODELS },
    { harness: "codex", models: CODEX_MODELS },
  ]
  const balanced = buildRolePreset("balanced", available, "claude")
  assert.equal(balanced.roles.lead?.settings?.model, "claude-opus-5-5")
  assert.equal(balanced.roles.researcher?.settings?.model, "claude-haiku-4-5")
  assert.equal(balanced.roles.worker?.settings?.model, "claude-sonnet-4-6")
  assert.equal(balanced.roles.verifier?.harness, "codex", "verifier picks alternate model family")
  assert.equal(balanced.strong?.settings?.model, "claude-opus-5-5")

  const maxQuality = buildRolePreset("max-quality", available, "claude")
  assert.equal(maxQuality.roles.worker?.settings?.model, "claude-opus-5-5")
  assert.equal(maxQuality.roles.researcher?.settings?.model, "claude-haiku-4-5")
  assert.equal(maxQuality.roles.verifier?.harness, "codex")

  // Off by default -> resolves undefined
  assert.equal(resolveRoleTarget({ roleRouting: { preset: "off", roles: balanced.roles } }, { role: "researcher" }), undefined)

  const policy: FinPolicy = {
    rules: [],
    roleRouting: {
      preset: "custom",
      roles: balanced.roles,
      strong: balanced.strong,
      byApex: {
        "payments-core": {
          worker: { harness: "claude", settings: { model: "claude-opus-5-5" } },
        },
      },
    },
  }
  assert.equal(resolveRoleTarget(policy, { role: "researcher" })?.target.settings?.model, "claude-haiku-4-5")
  assert.equal(resolveRoleTarget(policy, { role: "worker", apexHandle: "internal-tools" })?.target.settings?.model, "claude-sonnet-4-6")
  assert.equal(resolveRoleTarget(policy, { role: "worker", apexHandle: "payments-core" })?.target.settings?.model, "claude-opus-5-5", "per-Apex override wins")
  assert.equal(resolveRoleTarget(policy, { role: "worker", tier: "strong", apexHandle: "internal-tools" })?.target.settings?.model, "claude-opus-5-5", "tier: strong escape hatch wins")

  // A role's model is kept as a rule's source, which builds before role routing read (their enum has no "role").
  const tuned = resolveFinTuning({
    label: "Claude",
    models: CLAUDE_MODELS,
    asked: {},
    role: { who: "Your researcher route", settings: { model: "claude-haiku-4-5" } },
    apex: { model: "claude-opus-5-5" },
  })
  assert.ok(!("refused" in tuned))
  assert.equal(tuned.source, "rule")
  assert.equal(tuned.settings?.model, "claude-haiku-4-5")

  // FinDefaultsStore persists roleRouting round-trip
  const store = new FinDefaultsStore(join(root, "fin-defaults.json"))
  store.savePolicy(policy)
  const reloaded = new FinDefaultsStore(join(root, "fin-defaults.json")).reading()
  assert.deepEqual(reloaded.policy.roleRouting, policy.roleRouting)

  // spendByRole groups cleanly
  const grouped = spendByRole([
    { role: "researcher", buckets: [{ model: "claude-haiku-4-5", harness: "claude", route: "api", usd: 0.02, tokens: 80_000, unpriced: 0 }] },
    { role: "worker", buckets: [{ model: "claude-sonnet-4-6", harness: "claude", route: "api", usd: 0.25, tokens: 40_000, unpriced: 0 }] },
    { role: "worker", buckets: [{ model: "claude-sonnet-4-6", harness: "claude", route: "api", usd: 0.15, tokens: 20_000, unpriced: 0 }] },
  ])
  assert.deepEqual(grouped, [
    { role: "worker", usd: 0.4, tokens: 60_000, fins: 2 },
    { role: "researcher", usd: 0.02, tokens: 80_000, fins: 1 },
  ])
})

test("Slice 6 (engine): opt-in roleRouting routes researcher, worker, verifier, tier: strong, and preserves explicit model override", async () => {
  const policy: FinPolicy = {
    rules: [],
    roleRouting: {
      preset: "balanced",
      roles: {
        researcher: { harness: "claude", settings: { model: "claude-haiku-4-5" } },
        worker: { harness: "claude", settings: { model: "claude-sonnet-4-6" } },
        verifier: { harness: "codex", settings: { model: "gpt-5.4-codex" } },
      },
      strong: { harness: "claude", settings: { model: "claude-opus-5-5" } },
    },
  }

  const w = new AgentsWorld({
    root: join(root, "role-routing-engine"),
    script: async () => "ok",
    catalogs: { claude: CLAUDE_MODELS, codex: CODEX_MODELS },
    policy: () => policy,
  })
  try {
    const apex = await w.apex("claude", "full")

    const res = await w.agents.start(apex.caller, { name: "r1", role: "researcher", cwd: w.root, brief: { objective: "Map call sites" }, clientKey: "rr-1" })
    const bld = await w.agents.start(apex.caller, { name: "b1", role: "worker", cwd: w.root, brief: { objective: "Implement endpoint" }, clientKey: "rr-2" })
    const ver = await w.agents.start(apex.caller, { name: "v1", role: "verifier", cwd: w.root, brief: { objective: "Verify PR" }, clientKey: "rr-3" })
    const str = await w.agents.start(apex.caller, { name: "s1", role: "worker", tier: "strong", cwd: w.root, brief: { objective: "Concurrency lock refactor" }, clientKey: "rr-4" })
    const exp = await w.agents.start(apex.caller, { name: "e1", role: "researcher", model: "claude-opus-5-5", cwd: w.root, brief: { objective: "Deep security audit" }, clientKey: "rr-5" })

    assert.ok(!("refused" in res) && !("refused" in bld) && !("refused" in ver) && !("refused" in str) && !("refused" in exp))
    const startedModel = (conv: string | undefined) => w.starts.find((s) => s.conversation === conv)?.tuning?.model
    const startedHarness = (conv: string | undefined) => w.starts.find((s) => s.conversation === conv)?.harness
    assert.equal(startedModel(res.conversation), "claude-haiku-4-5", "researcher routed to Haiku")
    assert.equal(startedModel(bld.conversation), "claude-sonnet-4-6", "worker routed to Sonnet")
    assert.equal(startedHarness(ver.conversation), "codex", "verifier routed to cross-family harness Codex")
    assert.equal(startedModel(ver.conversation), "gpt-5.4-codex")
    assert.equal(startedModel(str.conversation), "claude-opus-5-5", "tier: strong escalated to Opus")
    assert.equal(startedModel(exp.conversation), "claude-opus-5-5", "explicit model overrides role routing")
    // The edge says where its model came from in words every build reads: an older build sharing the store drops an
    // edge whose source it can't parse, and the Fin with it.
    const OLDER_SOURCES = ["asked", "rule", "fins", "apex", "used", "mako", "harness", "connection"]
    assert.deepEqual(FinTuningSourceSchema.options, OLDER_SOURCES, "role routing adds no source an older build can't read")
    const researcher = w.store.edges().of(res.child!)
    assert.equal(researcher?.tuned?.source, "rule")
    assert.equal(researcher?.tuned?.rule?.when, "Role · researcher")
  } finally {
    await w.close()
  }
})

// Verify digest formatting for scopeDrift and audit lines directly
test("a digest says a scope drift and a done report's files outside its touches", () => {
  const driftNotice: Notice = {
    id: "notice:scope-drift:a:b",
    report: { id: "scope-drift:a:b", child: ThreadIdSchema.parse("11111111-1111-4111-8111-111111111111"), status: "progress", summary: "", implicit: true, ownerGeneration: 1, at: 1 },
    label: `"fin-a" (Claude)`,
    fin: { name: "fin-a", harness: "claude" },
    from: "s",
    scopeDrift: { with: "fin:fin-b", files: ["src/b.ts"], more: 0 },
  }
  const doneNotice: Notice = {
    id: "notice:done:a",
    report: {
      id: "r-done",
      child: ThreadIdSchema.parse("11111111-1111-4111-8111-111111111111"),
      status: "done",
      summary: "Finished cleanly.",
      outsideTouches: ["package.json", "src/index.ts"],
      ownerGeneration: 1,
      at: 2,
    },
    label: `"fin-a" (Claude)`,
    fin: { name: "fin-a", harness: "claude" },
    from: "s",
  }
  const text = digest([driftNotice, doneNotice], "0 working, 1 done.")
  assert.match(text, /1 Fin edited files outside declared touches that belong to another active Fin:/)
  assert.match(text, /"fin-a" \(Claude\) edited files outside its touches that belong to fin:fin-b: src\/b\.ts\./)
  assert.match(text, /also edited 2 files outside touches: package\.json, src\/index\.ts/)
})

// ---------------------------------------------------------------------------
// Cloud & Remote Device Parity (2-host gateway) + Cross-Harness Matrix
// ---------------------------------------------------------------------------

test("two devices through the gateway: a placed lead's packet, touches and inherited role routing, its outsideTouches notice, and overlap with it", async () => {
  const REMOTE = "git@github.com:acme/lead-fleet.git"
  const gateway = createFakeGateway()
  const devices: { id: string; name: string; world: AgentsWorld; close(): Promise<void> }[] = []

  const linkOf = (self: string): PlaceLink => {
    let session: Promise<ClientSession> | undefined
    const actor: Actor = { kind: "client", client: "desktop", deviceId: self }
    return {
      self: async () => self,
      devices: async (): Promise<PlaceDevice[]> => devices.map((d) => ({ id: d.id, name: d.name, platform: "Linux" })),
      call: async (target, channel, args) => {
        assert.equal(target.kind, "device")
        const runtime = `d-${target.device}`
        session ??= gateway.connectClient(actor)
        const send = gatewayHostCalls(await session, { runtimeId: runtime, actor }).call(channel, args)
        return decodeRuntimeValue(await sendWithRepeats(channel, send, { runtime }))
      },
    }
  }

  const makeDevice = async (name: string, script: Script, options: Partial<WorldOptions> = {}) => {
    const id = randomUUID()
    const world = new AgentsWorld({
      root: join(root, `cloud-${name}-${id.slice(0, 8)}`),
      script,
      noRoomWatch: true,
      away: linkOf(id),
      remoteOf: async () => REMOTE,
      checkoutOf: async (remote) => (remoteKey(remote) === remoteKey(REMOTE) ? { folder: world.root } : { refused: "not found" }),
      ...options,
    })
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (v) => v, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    declareAgentMethods(methods, () => world.agents)
    const served: ServedRuntime = await serveHostThroughGateway(await gateway.connectRuntime(), {
      runtimeId: `d-${id}`,
      build: "test",
      invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    })
    const entry = {
      id,
      name,
      world,
      close: async () => {
        served.close()
        await world.close()
      },
    }
    devices.push(entry)
    return entry
  }

  let cloudLeadCaller: Parameters<AgentsWorld["agents"]["report"]>[0] | undefined
  let cloudLeadPrompt: string | undefined
  let cloudSubWorkerPrompt: string | undefined
  let cloudSubConv: string | undefined
  let holdCloudLead: (() => void) | undefined

  const macPolicy: FinPolicy = {
    rules: [],
    roleRouting: {
      preset: "balanced",
      roles: {
        lead: { harness: "claude", settings: { model: "claude-opus-5-5" } },
        researcher: { harness: "claude", settings: { model: "claude-haiku-4-5" } },
        worker: { harness: "claude", settings: { model: "claude-sonnet-4-6" } },
        verifier: { harness: "codex", settings: { model: "gpt-5.4-codex" } },
      },
      strong: { harness: "claude", settings: { model: "claude-opus-5-5" } },
    },
  }

  const mac = await makeDevice("mac", async () => "ok", {
    catalogs: { claude: CLAUDE_MODELS, codex: CODEX_MODELS },
    policy: () => macPolicy,
  })
  // Cloud host has NO local FinPolicy of its own: it must inherit `rules.roleRouting` from the Mac placement!
  const cloud = await makeDevice(
    "cloud-box",
    async (turn) => {
      if (turn.text.includes("Lead cloud wave")) {
        cloudLeadCaller = turn.caller
        cloudLeadPrompt = turn.text
        // Cloud lead spawns a researcher sub-Fin on the cloud host: must inherit Decision Packet + roleRouting (Haiku)!
        const sub = await turn.world.agents.start(turn.caller, {
          name: "cloud-researcher",
          role: "researcher",
          cwd: turn.world.root,
          brief: { objective: "Inspect cloud schema" },
          clientKey: "cloud-sub-1",
        })
        assert.ok(!("refused" in sub), JSON.stringify(sub))
        cloudSubConv = sub.conversation
        await new Promise<void>((resolve) => {
          holdCloudLead = resolve
        })
        return "cloud lead done"
      }
      if (turn.text.includes("Inspect cloud schema")) {
        cloudSubWorkerPrompt = turn.text
        await turn.world.agents.report(turn.caller, { status: "done", summary: "Cloud schema mapped.", clientKey: "cloud-sub-done" })
        return "done"
      }
      return "ok"
    },
    {
      catalogs: { claude: CLAUDE_MODELS, codex: CODEX_MODELS },
      changedFiles: async () => ["src/cloud/api.ts", "package.json"],
    },
  )

  try {
    const apex1 = await mac.world.apex("claude", "full")
    const apex2 = await mac.world.apex("claude", "full")

    const placed = await mac.world.agents.start(apex1.caller, {
      name: "cloud-lead",
      role: "lead",
      place: "device:cloud-box",
      cwd: mac.world.root,
      touches: ["src/cloud/"],
      brief: {
        objective: "Lead cloud wave",
        packet: {
          goal: "Migrate gateway to streaming",
          decisions: ["Preserve idempotent op keys"],
          rejected: ["Rejected polling fallback"],
        },
      },
      clientKey: "start-cloud-lead",
    })
    assert.ok(!("refused" in placed), JSON.stringify(placed))

    await until("cloud lead and sub-Fin started", () => cloudLeadCaller !== undefined && cloudSubWorkerPrompt !== undefined)
    assert.match(cloudLeadPrompt!, /Migrate gateway to streaming/, "cloud lead received Decision Packet")
    assert.match(cloudSubWorkerPrompt!, /Rejected polling fallback/, "cloud sub-Fin inherited rejected alternatives verbatim")
    assert.equal(
      cloud.world.starts.find((s) => s.conversation === cloudSubConv)?.tuning?.model,
      "claude-haiku-4-5",
      "cloud lead routed its researcher sub-Fin to Haiku via inherited PlacedRules.roleRouting",
    )

    // Cross-Apex overlap catches a local start on Apex 2 overlapping Apex 1's running placed/cloud Fin!
    const crossOverlap = await mac.world.agents.start(apex2.caller, {
      name: "local-clash",
      cwd: mac.world.root,
      touches: ["src/cloud/api.ts"],
      brief: { objective: "Also edit cloud api" },
      clientKey: "clash-cloud",
    })
    assert.ok("refused" in crossOverlap && crossOverlap.refused === "overlap", `expected overlap against placed cloud Fin, got ${JSON.stringify(crossOverlap)}`)

    // Its done report on the device running it crosses to the Mac with the files it edited outside its touches.
    const ok = await cloud.world.agents.report(cloudLeadCaller!, { status: "done", summary: "Cloud wave finished cleanly.", clientKey: "cloud-done-2" })
    assert.ok(!("refused" in ok), JSON.stringify(ok))
    assert.deepEqual(ok.outsideTouches, ["package.json"])
    holdCloudLead?.()

    await until("Mac Apex receives cloud done notice with outsideTouches audit", () =>
      mac.world.prompts.some((p) => p.conversation === apex1.conversation && p.text.includes("also edited 1 file outside touches: package.json")),
    )
  } finally {
    for (const d of devices) await d.close()
  }
})

test("a Decision Packet reaches a Fin started on each harness id", async () => {
  const promptsByConv = new Map<string, string[]>()
  const holds = new Map<string, () => void>()

  const script: Script = async (turn) => {
    promptsByConv.set(turn.conversation, [...(promptsByConv.get(turn.conversation) ?? []), turn.text])
    if (turn.text.includes("Cross-harness task")) {
      await new Promise<void>((resolve) => {
        holds.set(turn.conversation, resolve)
      })
      return "task finished"
    }
    return "ok"
  }

  const w = new AgentsWorld({
    root: join(root, "cross-harness"),
    script,
  })
  try {
    const apex = await w.apex("claude", "full")
    for (const harness of HARNESSES) {
      const started = await w.agents.start(apex.caller, {
        name: `fin-${harness}`,
        harness,
        cwd: w.root,
        brief: {
          objective: `Cross-harness task on ${harness}`,
          packet: {
            goal: "Cross-harness parity",
            decisions: ["Uniform structured contract"],
            rejected: ["Rejected harness-specific hacks"],
          },
        },
        clientKey: `xh-${harness}`,
      })
      assert.ok(!("refused" in started), `${harness}: ${JSON.stringify(started)}`)
      const conv = started.conversation!
      await until(`${harness} turn running`, () => holds.has(conv))

      const opening = promptsByConv.get(conv)?.[0] ?? ""
      assert.match(opening, /Cross-harness parity/, `${harness} received Decision Packet goal`)
      assert.match(opening, /Rejected harness-specific hacks/, `${harness} received rejected alternatives`)

      holds.get(conv)?.()
    }

  } finally {
    await w.close()
  }
})
