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
import { APEX_DECIDE, briefText, formatContractUpdate, FROM_AGENTS, LEAD_BRIEF, mergeDecisionPacket } from "@mako/host/contracts/children"
import { buildRolePreset, resolveFinTuning, resolveRoleTarget, type FinPolicy } from "@mako/host/contracts/fin-tuning"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentWakes, digest, PERSON_BARRIER_MS, type Notice, type OpenDigest } from "@mako/host/conversations/agent-wakes"
import { spendByRole } from "@mako/host/conversations/agent-status"
import type { SessionModel } from "@mako/sessions/settings"
import { AgentsWorld, APPROVAL_OPTIONS, HARNESSES, type Script, type WorldOptions } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * End-to-end tests covering all 6 slices of Lead-Managed Fleet Orchestration:
 * 1. Multi-Fin waves default to role: "lead" Fins (settle cleanly + reopen for revisions, never auto-archive).
 * 2. Mission Decision Packet compiled and inherited verbatim across hops (Goal, Decisions, Rejected, Patterns, sourceRef).
 * 3. Host `awaitingPerson` wake barrier (strictly structured waitingOn/personWaiting — zero plain-text guessing).
 * 4. Cross-Apex queued touches overlap + real-time soft scope-drift warning + soft `outsideTouches` audit + pre-wake `quick` check bounce.
 * 5. Lead-owned Contract Versioning (v1 -> v2) with targeted steer, anti-peer-broadcast, and anti-downgrade.
 * 6. Opt-in Role-Based Model Routing (presets, per-role routing, per-Apex override, `tier: "strong"`, persistence, `spend.byRole`).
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
  assert.match(LEAD_BRIEF, /contractVersion/)
  assert.match(LEAD_BRIEF, /never broadcast to unrelated peers/)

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

  const prompt = briefText({ objective: "Implement ingress middleware", packet: merged, contractVersion: 1 }, "ingress", "worker")
  assert.match(prompt, /Contract version: v1/)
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
        contractVersion: 1,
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
    assert.match(workerPrompt!, /Contract version: v1/, "worker inherited contract v1 from lead")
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
// Slice 3: Host `awaitingPerson` Wake Barrier (100% structured, zero regex)
// ---------------------------------------------------------------------------

test("Slice 3 (unit): AgentWakes parks routine completions while awaitingPerson is true and releases once answered", () => {
  let now = 1_000_000
  let waitingPerson = true
  const admitted: { id: string; text: string; hold: unknown; notices: readonly Notice[] }[] = []
  const rewrites: { id: string; free?: boolean; notices: readonly Notice[] }[] = []
  let openDigests: OpenDigest[] = []

  const wakes = new AgentWakes({
    ready: () => "idle",
    awaitingPerson: () => waitingPerson,
    working: () => false,
    unsent: () => openDigests,
    carried: () => false,
    admit: (_conv, request, text, notices, _actor, hold, lines) => {
      admitted.push({ id: request, text, hold, notices })
      openDigests = [{ id: request, notices, lines, held: hold && hold !== "paused" ? hold.since : undefined }]
    },
    rewrite: (_conv, request, _text, notices, lines, free) => {
      rewrites.push({ id: request, free, notices })
      openDigests = free ? [] : [{ id: request, notices, lines, held: openDigests[0]?.held }]
      return true
    },
    steer: () => false,
    assign: () => {},
    delivered: () => {},
    counts: () => "0 working, 1 done.",
    now: () => now,
  })

  const routineNotice: Notice = {
    id: "notice:fin1:r1",
    report: { id: "r1", child: ThreadIdSchema.parse("11111111-1111-4111-8111-111111111111"), status: "done", summary: "Fin 1 done.", ownerGeneration: 1, at: now },
    label: `"fin1" (Claude)`,
    fin: { name: "fin1", harness: "claude" },
    from: "22222222-2222-4222-8222-222222222222",
  }

  wakes.notice("conv-apex", "root", routineNotice)
  assert.equal(admitted.length, 1)
  assert.deepEqual(admitted[0]!.hold, { at: now + PERSON_BARRIER_MS, since: now }, "routine completion parked behind awaitingPerson barrier")

  // Even if the Apex's own turn settles while awaitingPerson is still true, stay parked!
  wakes.settled("conv-apex", true)
  assert.equal(rewrites.length, 0, "settled must not release while person question is still unanswered")

  // Once the person answers, awaitingPerson flips to false and refresh releases immediately
  waitingPerson = false
  wakes.refresh("conv-apex")
  assert.equal(rewrites.length, 1)
  assert.equal(rewrites[0]!.free, true, "parked digest released immediately once person answered")
})

test("Slice 3 (engine): structured permission ask parks routine Fin completion until person answers", async () => {
  let releaseApexTurn: (() => void) | undefined
  let apexConv = ""

  const script: Script = async (turn) => {
    if (turn.conversation === apexConv && turn.text.includes("Ask the person")) {
      // Emit a real structured permission request on the Apex conversation
      void turn.world.ask(turn.conversation, "Deploy to staging?", { options: APPROVAL_OPTIONS })
      await new Promise<void>((resolve) => {
        releaseApexTurn = resolve
      })
      return "Waiting on person."
    }
    if (turn.text.includes("Background task")) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Background task complete.", clientKey: "bg-done" })
      return "done"
    }
    return "ok"
  }

  const w = new AgentsWorld({ root: join(root, "person-barrier"), script })
  try {
    const apex = await w.apex("claude", "full")
    apexConv = apex.conversation

    // Start Apex turn that opens a structured person question
    w.live.submit(apex.conversation, randomUUID(), "Ask the person", [])
    await until("apex waiting on structured permission", () => w.live.waitingOn(apex.conversation) !== undefined)

    // Start and complete a routine Fin while Apex is awaitingPerson
    const started = await w.agents.start(apex.caller, {
      name: "bg-fin",
      cwd: w.root,
      brief: { objective: "Background task" },
      clientKey: "bg-1",
    })
    assert.ok(!("refused" in started), JSON.stringify(started))

    // Wait for the digest to be admitted into the Apex's queue as HELD
    await until("digest held behind person barrier", () => {
      const reqs = w.live.held(apex.conversation)?.requests ?? []
      return reqs.some((req) => req.digest && req.status === "held")
    })

    // While the structured permission ask is open, the routine digest stays parked (never steered or dispatched)
    await delay(150)
    const heldBefore = (w.live.held(apex.conversation)?.requests ?? []).find((req) => req.digest)
    assert.equal(heldBefore?.status, "held", "routine digest must stay parked while structured wait is open")
    assert.equal(
      w.prompts.some((p) => p.conversation === apex.conversation && p.text.includes("Background task complete.")),
      false,
      "apex was NOT woken while person permission was open",
    )

    // Person answers the structured permission and the turn finishes -> barrier clears -> parked digest delivers!
    const perm = w.live.pendingAsk(apex.conversation)
    assert.ok(perm, "expected pending structured ask")
    await w.live.permission(apex.conversation, perm.request, { kind: "choice", optionId: "allow" })
    releaseApexTurn?.()
    await until("apex receives parked digest after person answered", () =>
      w.prompts.some((p) => p.conversation === apex.conversation && p.text.includes("Background task complete.")),
    )
  } finally {
    await w.close()
  }
})

// ---------------------------------------------------------------------------
// Slice 4: Cross-Apex Queued Overlap, Scope-Drift Watcher, outsideTouches & Quick-Check Bounce
// ---------------------------------------------------------------------------

test("Slice 4 (engine): cross-Apex queued overlap, mid-flight scope drift, outsideTouches audit, and pre-wake quick-check bounce", async () => {
  let quickAttempts = 0
  let quickPass = false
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
    runQuickCheck: async () => {
      quickAttempts += 1
      return quickPass ? { ok: true } : { ok: false, summary: "TS2322: Type string is not assignable to number" }
    },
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

    // Pre-wake quick-check bounce: attempts 1 and 2 bounce back to fin-a WITHOUT waking apex1
    const apexWakesBefore = w.prompts.filter((p) => p.conversation === apex1.conversation && p.text.includes("Module A finished")).length
    const bounce1 = await w.agents.report(finACaller!, { status: "done", summary: "Module A finished.", clientKey: "r-a-1" })
    assert.ok("refused" in bounce1 && bounce1.refused === "check-failed", JSON.stringify(bounce1))
    assert.match(bounce1.why, /auto-bounce 1\/2/)
    assert.match(bounce1.why, /TS2322/)

    const bounce2 = await w.agents.report(finACaller!, { status: "done", summary: "Module A finished.", clientKey: "r-a-2" })
    assert.ok("refused" in bounce2 && bounce2.refused === "check-failed", JSON.stringify(bounce2))
    assert.match(bounce2.why, /auto-bounce 2\/2/)
    assert.equal(quickAttempts, 2)
    assert.equal(w.prompts.filter((p) => p.conversation === apex1.conversation && p.text.includes("Module A finished")).length, apexWakesBefore, "lead was NOT woken during bounces")

    // Now fin-a fixes the type error -> quick check passes -> report goes through with soft outsideTouches audit!
    quickPass = true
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
// Slice 5: Lead-Owned Contract Versioning (v1 -> v2) + Targeted Steer
// ---------------------------------------------------------------------------

test("Slice 5 (engine): Lead versions contract v1 -> v2 via targeted steer without peer broadcast storms", async () => {
  let holdW1: (() => void) | undefined
  let holdW2: (() => void) | undefined
  let w1Caller: Parameters<AgentsWorld["agents"]["send"]>[0] | undefined
  const w1Steers: string[] = []
  const w2Steers: string[] = []

  const script: Script = async (turn) => {
    if (turn.text.includes("Worker One")) {
      w1Caller = turn.caller
      await new Promise<void>((resolve) => {
        holdW1 = resolve
      })
      return "w1 done"
    }
    if (turn.text.includes("Worker Two")) {
      await new Promise<void>((resolve) => {
        holdW2 = resolve
      })
      return "w2 done"
    }
    return "ok"
  }

  const w = new AgentsWorld({
    root: join(root, "contract-v2"),
    script,
    heard: (h) => {
      if (h.kind === "steer") {
        if (h.text.includes("Contract v2")) w2Steers.push(h.text)
        else w1Steers.push(h.text)
      }
    },
  })
  try {
    const lead = await w.apex("claude", "full")
    const w1 = await w.agents.start(lead.caller, { name: "w1", cwd: w.root, brief: { objective: "Worker One", contractVersion: 1 }, clientKey: "c-w1" })
    const w2 = await w.agents.start(lead.caller, { name: "w2", cwd: w.root, brief: { objective: "Worker Two", contractVersion: 1 }, clientKey: "c-w2" })
    assert.ok(!("refused" in w1) && !("refused" in w2))
    await until("w1 running", () => w1Caller !== undefined)

    // Peer cannot version contracts
    const peerTry = await w.agents.send(w1Caller!, { to: "w2", text: "switch to v2", contractVersion: 2, clientKey: "peer-v2" })
    assert.ok("refused" in peerTry && peerTry.refused === "conflict", JSON.stringify(peerTry))

    // Lead bumps ONLY w2 to v2 (omitting deliver -> defaults to steer!)
    const bumped = await w.agents.send(lead.caller, {
      to: "w2",
      contractVersion: 2,
      contractChanges: "Use X-Session-Token header instead of cookie",
      text: "Update middleware accordingly.",
      clientKey: "bump-w2-v2",
    })
    assert.ok(!("refused" in bumped), JSON.stringify(bumped))
    assert.equal(bumped.delivery, "steer", "contractVersion defaults deliver to steer")
    assert.equal(w2Steers.length, 1)
    assert.match(w2Steers[0]!, /\[Contract v2 update \(was v1\) — Use X-Session-Token header instead of cookie\]/)
    assert.equal(w1Steers.length, 0, "unrelated sibling w1 received zero broadcast noise")

    // Downgrade refused
    const downgrade = await w.agents.send(lead.caller, { to: "w2", contractVersion: 1, text: "revert", clientKey: "down-w2" })
    assert.ok("refused" in downgrade && downgrade.refused === "conflict", JSON.stringify(downgrade))

    // agents_list shows w1 at v1 and w2 at v2
    const listed = await w.agents.list(lead.caller, {})
    assert.ok("children" in listed)
    assert.equal(listed.children.find((c) => c.name === "w1")?.contractVersion, 1)
    assert.equal(listed.children.find((c) => c.name === "w2")?.contractVersion, 2)

    // Banner helper unit check
    assert.equal(formatContractUpdate(2, 1, "New schema", "Details"), "[Contract v2 update (was v1) — New schema]\n\nDetails")

    holdW1?.()
    holdW2?.()
  } finally {
    await w.close()
  }
})

// ---------------------------------------------------------------------------
// Slice 6: Opt-In Role-Based Model Routing + Presets + Per-Apex Override + Strong Escape Hatch + spend.byRole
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

  // resolveFinTuning accepts role layer with source: "role"
  const tuned = resolveFinTuning({
    label: "Claude",
    models: CLAUDE_MODELS,
    asked: {},
    role: { who: "Your researcher route", settings: { model: "claude-haiku-4-5" } },
    apex: { model: "claude-opus-5-5" },
  })
  assert.ok(!("refused" in tuned))
  assert.equal(tuned.source, "role")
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
  } finally {
    await w.close()
  }
})

// Verify digest formatting for scopeDrift and audit lines directly
test("Slice 4 (unit): digest renders scopeDrift and outsideTouches/checkSummary audit lines cleanly", () => {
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
      checkSummary: "eslint failed on src/a.ts",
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
  assert.match(text, /quick check still failing: eslint failed on src\/a\.ts/)
})

// ---------------------------------------------------------------------------
// Cloud & Remote Device Parity (2-host gateway) + Cross-Harness Matrix
// ---------------------------------------------------------------------------

test("Cloud & Remote (2-host gateway): packet, touches, inherited roleRouting, quick-check bounce, outsideTouches notice, contract v2 steer, and cross-Apex overlap", async () => {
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
  const cloudSteers: string[] = []
  let cloudQuickPass = false
  let cloudQuickRuns = 0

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
      runQuickCheck: async () => {
        cloudQuickRuns += 1
        return cloudQuickPass ? { ok: true } : { ok: false, summary: "Cloud typecheck failed on src/cloud/api.ts" }
      },
      heard: (h) => {
        if (h.kind === "steer") cloudSteers.push(h.text)
      },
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
        contractVersion: 1,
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
    assert.match(cloudLeadPrompt!, /Contract version: v1/, "cloud lead received contract v1")
    assert.match(cloudSubWorkerPrompt!, /Rejected polling fallback/, "cloud sub-Fin inherited rejected alternatives verbatim")
    assert.match(cloudSubWorkerPrompt!, /Contract version: v1/, "cloud sub-Fin inherited contract v1")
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

    // Contract Versioning (v1 -> v2) across the wire to the running cloud Fin (without `text`, defaults to steer!)
    const bumped = await mac.world.agents.send(apex1.caller, {
      to: "cloud-lead",
      contractVersion: 2,
      contractChanges: "Switch to streaming protocol",
      clientKey: "cloud-v2",
    })
    assert.ok(!("refused" in bumped), JSON.stringify(bumped))
    assert.equal(bumped.delivery, "steer")
    assert.ok(cloudSteers.some((s) => s.includes("[Contract v2 update (was v1) — Switch to streaming protocol]")), "cloud Fin received v2 contract steer")

    // Downgrade refused on Mac before even crossing the wire
    const down = await mac.world.agents.send(apex1.caller, { to: "cloud-lead", contractVersion: 1, text: "revert", clientKey: "cloud-v1-down" })
    assert.ok("refused" in down && down.refused === "conflict", JSON.stringify(down))

    // Mac's agents_list reflects contractVersion: 2 for the cloud Fin
    const listed = await mac.world.agents.list(apex1.caller, {})
    assert.ok("children" in listed)
    assert.equal(listed.children.find((c) => c.name === "cloud-lead")?.contractVersion, 2)

    // Pre-wake quick-check bounce runs on the cloud host (bounces without waking Mac!)
    const bounce = await cloud.world.agents.report(cloudLeadCaller!, { status: "done", summary: "Cloud wave finished.", clientKey: "cloud-done-1" })
    assert.ok("refused" in bounce && bounce.refused === "check-failed", JSON.stringify(bounce))
    assert.equal(cloudQuickRuns, 1)
    assert.equal(mac.world.prompts.some((p) => p.conversation === apex1.conversation && p.text.includes("Cloud wave finished.")), false, "Mac was NOT woken during cloud bounce")

    // Fix passes quick check -> report crosses gateway to Mac WITH soft outsideTouches audit!
    cloudQuickPass = true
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

test("Cross-Harness (all 6 harnesses): Decision Packet inheritance and Contract v2 delivery across steering and non-steering harnesses", async () => {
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
          contractVersion: 1,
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
      assert.match(opening, /Contract version: v1/, `${harness} received contract v1`)

      // Bump contract v1 -> v2 while running: steers on claude/opencode, queues cleanly on codex/cursor/grok/devin
      const sent = await w.agents.send(apex.caller, {
        to: `fin-${harness}`,
        contractVersion: 2,
        contractChanges: `Pivot on ${harness}`,
        clientKey: `xh-v2-${harness}`,
      })
      assert.ok(!("refused" in sent), `${harness} contract v2 send refused: ${JSON.stringify(sent)}`)
      if (harness === "claude" || harness === "opencode") {
        assert.equal(sent.delivery, "steer", `${harness} supports mid-turn steer`)
      } else {
        assert.equal(sent.delivery, "queued", `${harness} queues cleanly when mid-turn steer is unsupported`)
      }
      holds.get(conv)?.()
    }

    const listed = await w.agents.list(apex.caller, {})
    assert.ok("children" in listed)
    for (const harness of HARNESSES) {
      assert.equal(listed.children.find((c) => c.name === `fin-${harness}`)?.contractVersion, 2, `${harness} shows contractVersion 2`)
    }
  } finally {
    await w.close()
  }
})
