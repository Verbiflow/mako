import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { AdmissionRefusedError } from "@mako/host/contracts/host-connection"
import type { JsonValue } from "@mako/host/contracts/json"
import type { LiveResent, ResentArgument, ResentChannel } from "@mako/host/contracts/live-resend"
import { declareConversationMethods } from "@mako/host/conversations/index"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { assessProviderResume } from "@mako/host/harnesses/provider-recovery"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * The owner's side of `mako:live-resend` over a real `LiveConversations`, through the handler the host registers for
 * it: what it took (`took`) decides whether a refusal of a resend says the first never reached it. A message and a steer it took are refused now, as a rewind
 * under way refuses every message, and that refusal says nothing of the first, so each is `unproven` and its sender
 * reads its receipt. One it never took is refused as itself. The cloud-conversations suite stubs `took`, so only this
 * holds the real one: were it to miss a steer or a message it holds, a resend would be said as refused, the desk would
 * mark it unsent, and the person's resend would apply it twice.
 *
 *   npx tsx scripts/test-live-resend-took.ts
 */
const root = mkdtempSync(join(tmpdir(), "mako-live-resend-took-"))
after(() => rmSync(root, { recursive: true, force: true }))

/** A stand-in harness whose turn runs until the test ends it, and takes a steer while it runs. */
function harness(owner: () => LiveConversations): ProviderLiveDriver {
  const sessions = new Map<string, LiveSessionState>()
  return {
    ...noCapabilities,
    resume: fixtureResume({ checkpoint: async () => "checkpoint", inspect: async () => ({ kind: "available", checkpoint: "checkpoint", strategy: "same-session" }) }),
    steering: {
      kind: "supported",
      lands: "step",
      hears: "at its next step",
      via: "Injected driver fixture",
      steer: async (id, input) => sessions.get(id)?.nativeRunId === input.expectedRunId ? { kind: "accepted" } : { kind: "not-accepted", reason: "The turn ended" },
    },
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider: "took",
    available: () => true,
    async start(cwd, options) {
      const session: LiveSessionState = {
        id: options.conversationId, nativeId: `native-${options.conversationId}`, harness: "took", cwd,
        status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [],
      }
      sessions.set(options.conversationId, session)
      return session
    },
    async prompt(id, _text, _attachments, _settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const session: LiveSessionState = { ...sessions.get(id)!, status: "running", nativeRunId: randomUUID() }
      sessions.set(id, session)
      owner().observe({ type: "live-session", session })
    },
    async permission() {},
    async cancel() {},
    async setMode() {},
    close(id) {
      sessions.delete(id)
    },
  }
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (const started = Date.now(); !check();) {
    if (Date.now() - started > 10_000) assert.fail(`never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("a resend refused for a message or a steer its owner took is unproven; for one it never took, refused", async () => {
  let owner!: LiveConversations
  const driver = harness(() => owner)
  owner = new LiveConversations({
    root: join(root, "journals"),
    appPath: root,
    driver: () => driver,
    history: async () => null,
    emit: () => {},
    nativePath: (session) => (session.nativeId ? join(root, "native", `${session.nativeId}.jsonl`) : undefined),
    checkpoint: async () => "checkpoint",
    resumeVerdict: (binding) => assessProviderResume(binding, driver),
  })
  after(() => owner.stop())
  const conversation = randomUUID()
  await owner.start("took", root, { conversationId: conversation })
  await until("the harness connects", () => owner.snapshot(conversation)?.session.connection === "connected")
  await until("the binding learns its native path", () => Boolean(owner.snapshot(conversation)?.control?.bindings[0]?.path))
  const message = randomUUID()
  await owner.submit(conversation, message, "the first message", [])
  await until("the turn runs", () => owner.snapshot(conversation)?.session.status === "running")
  const steer = { kind: "steer" as const, id: randomUUID(), requestId: message, text: "into the turn", attachments: [] }
  const steered = await owner.act(conversation, steer)
  assert.equal(steered.state.kind, "accepted")

  assert.equal(owner.took(conversation, message), true, "the message, by its request")
  assert.equal(owner.took(conversation, steer.id), true, "the steer, by its action")
  const never = randomUUID()
  assert.equal(owner.took(conversation, never), false)

  // The host's own handler, as it registers it, with every call it makes here refused, as a rewind under way refuses
  // every message.
  type Resend = (id: string, epoch: string, channel: ResentChannel, carried: ResentArgument[]) => Promise<LiveResent>
  let handler: Resend | undefined
  // SAFETY: only the live-resend handler runs, over the real live conversations, with stand-ins for what it doesn't use.
  declareConversationMethods({ handle(channel: string, registered: Resend) { if (channel === "mako:live-resend") handler = registered } } as never, {
    conversations: { live: owner, native: {}, runs: {}, history: {}, continuation: {} },
    profiles: {}, threads: { catalog: {} }, workspaces: {}, movers: {}, lifecycle: {}, telemetry: {}, files: {}, emit() {},
    invokeHere: async () => {
      throw new AdmissionRefusedError("A rewind is under way.")
    },
  } as never)
  assert.ok(handler, "the host registers it")
  const resend = handler
  // The first call's arguments as a resend carries them (`runtimeArgs`), each one given.
  const resent = (channel: ResentChannel, args: JsonValue[]) => resend(conversation, owner.epoch, channel, args.map((value) => ({ kind: "value", value })))
  assert.deepEqual(await resent("mako:live-prompt", [conversation, message, "the first message"]), { kind: "unproven" }, "the message")
  assert.deepEqual(await resent("mako:live-action", [conversation, { ...steer, requestId: never }]), { kind: "unproven" }, "the steer held under its own id")
  assert.deepEqual(await resent("mako:live-prompt", [conversation, never, "never sent"]), { kind: "refused", reason: "A rewind is under way." })
})
