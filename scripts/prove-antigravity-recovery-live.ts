// Runs the real agy through Mako's ACP engine in scratch homes and checks what #1853's recovery left open:
//
//   sign-out   a Google sign-in Mako keeps with no sign-in file: agy answers "Authentication required" as the session
//              opens, and the start fails as `auth`, whose card offers Sign in, instead of asking which of agy's own
//              methods to use
//   unreached  the same account's saved sign-in, its refresh sent to a proxy that never answers: agy logs the timeout,
//              and the start fails as `network` (or, its two 10 s waits silent, `launch-stalled`), which goes again by itself
//   refused    (only when named) its refresh token refused by Google's own token endpoint, which this sends a made-up
//              token to: `invalid_grant` in agy's log, and the start fails as `auth`
//   carried    a Gemini key against a scripted Gemini endpoint whose second turn's request gets a 404 after the model
//              had answered: agy says "⚠ agent executor error" as its reply and ends the turn, Mako carries it on in the
//              same session, and "Turn failed" is never drawn, only the quiet line; a 400 then fails a turn, drawn
//
//   MAKO_AGY=/path/to/agy npx tsx --tsconfig tsconfig.scripts.json scripts/prove-antigravity-recovery-live.ts [sign-out] [unreached] [refused] [carried]
//
// Without names it runs all but `refused`. agy 1.5.24, 2026-12-05: each passed.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { agySignInDirectory } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { MODEL_REQUEST_FAILED } from "@mako/sessions/events"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { createAcpEngine } from "@mako/host/harnesses/acp"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { ensureAgyAccountDirectory } from "@mako/host/harnesses/antigravity/account-directory"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { failureEvidenceOf } from "@mako/host/contracts/provider-failure"
import { retryCause } from "@mako/host/contracts/delivery-retry"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const agy = process.env.MAKO_AGY ?? ""
if (!agy) {
  console.log("SKIP: set MAKO_AGY to an agy executable (1.5.24 or later)")
  process.exit(0)
}
const named = new Set(process.argv.slice(2))
const runs = (name: string) => named.size ? named.has(name) : name !== "refused"
const LISTENING = z.object({ port: z.number() })
const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))

/** The sandbox's env with agy first on PATH, as Mako's source runs the first `agy` it finds outside a host. */
function agyEnv(sandbox: Sandbox, more: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const bin = join(sandbox.home, ".agy-bin")
  mkdirSync(bin, { recursive: true })
  symlinkSync(agy, join(bin, "agy"))
  return { ...sandbox.env, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, AGY_CLI_DISABLE_AUTO_UPDATE: "true", ...more }
}

function open(sandbox: Sandbox, env: NodeJS.ProcessEnv) {
  const acp = createAcpEngine(antigravityAcp, { processes: providerHost.discovery, servesMcp: () => false, appRoot: process.cwd(), approvalRoot: join(sandbox.home, ".approvals") })
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const session = (): LiveSessionState | undefined => events.findLast((event) => event.type === "live-session")?.session
  return {
    acp, id, events, session,
    start: () => acp.start(sandbox.project, admitted("antigravity", {
      conversationId: id, modeId: "access:full",
      emit: (event: LiveDriverEvent) => void events.push(event),
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env })),
    updates: (from = 0): LiveUpdate[] => events.slice(from).flatMap((event) => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : []),
    async prompt(text: string): Promise<void> {
      const from = events.length
      await acp.prompt(id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      for (const deadline = Date.now() + 120_000; ; await delay(100)) {
        if (events.slice(from).some((event) => event.type === "live-session" && (event.session.status === "ready" || event.session.status === "failed"))) return
        if (Date.now() > deadline) throw new Error(`"${text}" didn't end; status ${session()?.status}`)
      }
    },
    close: () => acp.close(id),
  }
}

/** A Google sign-in Mako keeps, as `antigravityAccounts` launches it: its own app data dir, its sign-in in a file there. */
async function googleSignIn(sandbox: Sandbox, file: boolean, more: NodeJS.ProcessEnv = {}): Promise<NodeJS.ProcessEnv> {
  const folder = agySignInDirectory("work")
  await ensureAgyAccountDirectory(join(sandbox.home, ".gemini"), folder)
  // agy 1.5.24's shape for a consumer sign-in: an access token long expired, so agy refreshes it as it starts.
  if (file) writeFileSync(join(sandbox.home, ".gemini", folder, "antigravity-oauth-token"), JSON.stringify({ auth_method: "consumer", id_token_email: "work@example.com",
    token: { access_token: "ya29.expired", token_type: "Bearer", refresh_token: "1//mako-proof-not-a-real-token", expiry: "2020-01-01T00:00:00Z" } }))
  return agyEnv(sandbox, { MAKO_AGY_DATA_DIRECTORY: folder, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", ...more })
}

async function startFailure(sandbox: Sandbox, env: NodeJS.ProcessEnv): Promise<Error> {
  const conversation = open(sandbox, env)
  try {
    await conversation.start()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  } finally {
    await conversation.close().catch(() => undefined)
  }
  throw new Error("The start went on")
}

if (runs("sign-out")) await sandboxed("agy-recovery-sign-out", "antigravity", async (sandbox) => {
  const failed = await startFailure(sandbox, await googleSignIn(sandbox, false))
  assert.deepEqual(failureEvidenceOf({ error: failed }), { kind: "auth", source: "host" }, `a sign-out, whose card offers Sign in: ${failed.message}`)
  console.log(`PASS sign-out: no sign-in file fails the start as auth ("${failed.message}")`)
})

if (runs("unreached")) await sandboxed("agy-recovery-unreached", "antigravity", async (sandbox) => {
  // A proxy that takes the connection and never answers: agy's refresh times out on the way to Google.
  const silent = createServer(() => undefined)
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve))
  const proxy = `http://127.0.0.1:${LISTENING.parse(silent.address()).port}`
  try {
    const began = Date.now()
    const failed = await startFailure(sandbox, await googleSignIn(sandbox, true, { HTTPS_PROXY: proxy, https_proxy: proxy }))
    // agy 1.5.24 waits out two 10 s refreshes before it answers, silent on stdout: Mako's 20 s startup watch can call it
    // quiet first (`launch-stalled`). Either way it's waited out and sent again, never a Sign in.
    const kind = failureEvidenceOf({ error: failed })?.kind
    assert.ok(kind && retryCause(kind, false), `a cause that goes again by itself: ${kind}: ${failed.message}`)
    console.log(`PASS unreached: a refresh that never reached Google fails the start as ${kind}, sent again by itself, after ${Math.round((Date.now() - began) / 1000)} s ("${failed.message}")`)
  } finally {
    silent.close()
  }
})

if (runs("refused")) await sandboxed("agy-recovery-refused", "antigravity", async (sandbox) => {
  const failed = await startFailure(sandbox, await googleSignIn(sandbox, true))
  assert.deepEqual(failureEvidenceOf({ error: failed }), { kind: "auth", source: "host" }, `Google refused it: ${failed.message}`)
  console.log(`PASS refused: a refresh token Google refused fails the start as auth ("${failed.message}")`)
})

if (runs("carried")) await sandboxed("agy-recovery-carried", "antigravity", async (sandbox) => {
  const script: ScriptedReply[] = [
    { text: "First answer." },
    { fail: { status: 404, message: "Requested entity was not found." } },
    { text: "Carried on." },
    { fail: { status: 400, message: "Request contains an invalid argument." } },
  ]
  let step = 0
  const model = await scriptedModel({ reply: () => script[step++] ?? { text: "Done." }, aside: "A title" })
  const conversation = open(sandbox, agyEnv(sandbox, { GEMINI_API_KEY: "mako-proof-recovery", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1" }))
  try {
    await conversation.start()
    await conversation.prompt("Say something.")
    const second = conversation.events.length
    await conversation.prompt("Say something else.")
    for (const deadline = Date.now() + 60_000; conversation.session()?.status !== "ready" && Date.now() < deadline;) await delay(100)
    const drawn = conversation.updates(second)
    const labels = drawn.flatMap((update) => update.kind === "event" ? [update.label] : [])
    assert.equal(conversation.session()?.status, "ready", "the turn went on and ended")
    assert.ok(!labels.includes("Turn failed"), `no failure drawn for a turn Mako carried on: ${labels.join(", ")}`)
    assert.ok(labels.includes(MODEL_REQUEST_FAILED), "the quiet line says it was carried on")
    assert.match(drawn.flatMap((update) => update.kind === "text" ? [update.text] : []).join(""), /Carried on\./, "and the model's answer follows")
    const third = conversation.events.length
    await conversation.prompt("And once more.")
    const failed = conversation.updates(third).flatMap((update) => update.kind === "event" ? [update.label] : [])
    assert.equal(conversation.session()?.status, "failed", "a 400 fails its turn")
    assert.equal(failed.filter((label) => label === "Turn failed").length, 1, "and draws agy's words for it")
    console.log(`PASS carried: a 404 after the model answered is carried on with no "Turn failed" (${labels.join(", ")}); a 400 fails and draws it`)
  } finally {
    await conversation.close().catch(() => undefined)
    await model.close()
  }
})
