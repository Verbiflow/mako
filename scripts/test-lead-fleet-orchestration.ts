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
import { finPolicyNote, FinTuningSourceSchema, newRoleRule, roleRule, type FinPolicy } from "@mako/host/contracts/fin-tuning"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { digest, type Notice } from "@mako/host/conversations/agent-wakes"
import { spendByRole } from "@mako/host/conversations/agent-status"
import type { SessionModel } from "@mako/sessions/settings"
import type { AgentsStartInput } from "@mako/host/contracts/agent-tools"
import { AgentsWorld, HARNESSES, type Script, type WorldOptions } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * Lead Fins and what they carry, in the engine's test world (`AgentsWorld`, a scripted model on each harness's id):
 * - a lead Fin as an option, never the default, reopened by a later message;
 * - a brief's Decision Packet, merged into the briefs of the Fins its Fin starts, here and on a placed device;
 * - a start's `touches` against another Apex's queued, starting and placed Fins, a Fin writing into another Fin's
 *   touches (`scopeDrift`) and a done report's files outside its own (`outsideTouches`);
 * - the person's rules for roles: followed by themselves, `otherwise` for the rest, carried to a placed lead; `spend.byRole`.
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
// A lead Fin as an option, and its Decision Packet
// ---------------------------------------------------------------------------

test("a lead Fin is an option, never the default; mergeDecisionPacket keeps the lead's constraints", () => {
  // The person decided (2026-12-04): no guidance sends a multi-Fin wave to a lead Fin by default.
  assert.doesNotMatch(APEX_DECIDE, /role: "lead"/)
  assert.doesNotMatch(LEAD_BRIEF, /packet/)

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
  assert.match(prompt, /Source context \(pull via thread_search or thread_read only if needed\): thread:claude:parent-1/)
})

test("a lead Fin started as asked passes its packet to its workers and reopens on a later message", async () => {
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
    assert.match(workerPrompt!, /Source context \(pull via thread_search or thread_read only if needed\):/, "worker received pull-on-demand sourceRef")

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
// The person's rules for roles, and spend.byRole
// ---------------------------------------------------------------------------

const ROLE_POLICY: FinPolicy = {
  rules: [
    { id: "words", when: "UI and CSS", target: { harness: "claude", settings: { model: "claude-sonnet-4-6" } } },
    newRoleRule("r", "researcher", { harness: "claude", settings: { model: "claude-haiku-4-5" } }),
    newRoleRule("v", "verifier", { harness: "codex", settings: { model: "gpt-5.4-codex" } }),
  ],
  otherwise: { harness: "claude", settings: { model: "claude-opus-5-5" } },
}

test("a rule for a role: one per role, kept with the rules, said in the note, read by older builds as words", () => {
  assert.equal(roleRule(ROLE_POLICY, "researcher")?.n, 2)
  assert.equal(roleRule(ROLE_POLICY, "worker"), undefined)
  assert.equal(roleRule(ROLE_POLICY, undefined), undefined)
  const note = finPolicyNote(ROLE_POLICY, (target) => target.settings?.model ?? target.harness)
  assert.match(note[0]!, /A rule for a role applies by itself to a Fin you start with that role\./)
  assert.equal(note[2], "2. Fins started with role researcher → claude-haiku-4-5")
  // Without one, the note is byte for byte what it was.
  assert.doesNotMatch(finPolicyNote({ rules: [ROLE_POLICY.rules[0]!] }, () => "x")[0]!, /role/)

  const store = new FinDefaultsStore(join(root, "fin-defaults.json"))
  store.savePolicy(ROLE_POLICY)
  assert.deepEqual(new FinDefaultsStore(join(root, "fin-defaults.json")).reading().policy.rules, ROLE_POLICY.rules)
  assert.throws(() => store.savePolicy({ rules: [...ROLE_POLICY.rules, newRoleRule("r2", "researcher", { harness: "codex" })] }), /one rule at most/)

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

test("a Fin started with a role follows its rule by itself; no role, or no rule for it, goes to otherwise; named wins", async () => {
  const w = new AgentsWorld({
    root: join(root, "role-rules-engine"),
    script: async () => "ok",
    catalogs: { claude: CLAUDE_MODELS, codex: CODEX_MODELS },
    policy: () => ROLE_POLICY,
  })
  try {
    const apex = await w.apex("claude", "full")
    const start = async (name: string, extra: Pick<AgentsStartInput, "role" | "model" | "rule">) => {
      const started = await w.agents.start(apex.caller, { name, cwd: w.root, brief: { objective: `Work ${name}` }, clientKey: `rr-${name}`, ...extra })
      assert.ok(!("refused" in started), JSON.stringify(started))
      return started
    }
    const res = await start("r1", { role: "researcher" })
    const ver = await start("v1", { role: "verifier" })
    const none = await start("n1", {})
    const unruled = await start("w1", { role: "worker" })
    const named = await start("e1", { role: "researcher", model: "claude-opus-5-5" })
    const byWords = await start("u1", { role: "researcher", rule: 1 })
    const ran = (started: typeof res) => {
      const at = w.starts.find((s) => s.conversation === started.conversation)
      return `${at?.harness}/${at?.tuning?.model}`
    }
    assert.equal(ran(res), "claude/claude-haiku-4-5", "a researcher follows the rule for researchers")
    assert.equal(ran(ver), "codex/gpt-5.4-codex", "a verifier follows the rule for verifiers")
    assert.equal(ran(none), "claude/claude-opus-5-5", "a Fin with no role goes where no rule fits")
    assert.equal(ran(unruled), "claude/claude-opus-5-5", "a role with no rule goes where no rule fits")
    assert.equal(ran(named), "claude/claude-opus-5-5", "a model named wins over the role's rule")
    assert.equal(ran(byWords), "claude/claude-sonnet-4-6", "a rule named wins over the role's rule")
    // The edge says it as any rule's, in words every build reads: an older build drops an edge it can't parse.
    assert.deepEqual(FinTuningSourceSchema.options, ["asked", "rule", "fins", "apex", "used", "mako", "harness", "connection"])
    assert.ok(res.child)
    const researcher = w.store.edges().of(res.child)
    assert.deepEqual(researcher?.tuned?.rule, { n: 2, when: "Fins started with role researcher" })
    assert.equal(researcher?.tuned?.source, "rule")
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
    // Each device grants the others' Apexes, as a paired device's trust does: an Apex call without one is refused.
    declareAgentMethods(methods, () => world.agents, async () => undefined)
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
    rules: [newRoleRule("r", "researcher", { harness: "claude", settings: { model: "claude-haiku-4-5" } })],
  }

  const mac = await makeDevice("mac", async () => "ok", {
    catalogs: { claude: CLAUDE_MODELS, codex: CODEX_MODELS },
    policy: () => macPolicy,
  })
  // The cloud host keeps no rules of its own: its lead starts by the role rules its placement carried (`roleRules`).
  const cloud = await makeDevice(
    "cloud-box",
    async (turn) => {
      if (turn.text.includes("Lead cloud wave")) {
        cloudLeadCaller = turn.caller
        cloudLeadPrompt = turn.text
        // Its researcher inherits the Decision Packet, and runs on the Mac's rule for researchers.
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
      "the placed lead started its researcher by the rule for researchers it carried",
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
