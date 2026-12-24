// How Antigravity's failures read: the error that ends its turn, live (an agent message) and saved (its last error
// step), as a failed turn or as the usage limit Gemini named, and the step agy keeps for each failed attempt of a
// request it tries again, folded into one retries marker. Wordings are agy 1.5.22's, captured in a scratch home
// against a scripted Gemini endpoint (2026-12-02), but the Google sign-in's, written from agy's reported wording.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { BinaryWriter } from "@bufbuild/protobuf"
import { AGY_RUNS, AGY_STEP, agyApiError, agyDataDirectory, agyFailureEvent, agyRunDirectory, agyRetrySteps, agyStepEntries } from "@mako/sessions"
import type { Entry } from "@mako/sessions"
import { AcpDecoder } from "@mako/host/harnesses/acp-decoder"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { agyAgentGone, agyKeyringVerdict, agySignedOut, agySignInUnchecked, agyTurnError, agyTurnWatch } from "@mako/host/harnesses/antigravity/turn-watch"
import { writeAgySettings } from "@mako/host/harnesses/antigravity/account-kinds"
import { classifyProviderText } from "@mako/host/contracts/provider-failure"
import { inertPromptCommands } from "@mako/host/harnesses/acp-source"

const quota = "Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:37s]]"
const stamped = "Error 429, Message: Quota exhausted for this model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:2026-12-02T11:05:00Z] reason:QUOTA_EXHAUSTED]]"
const perMinute = "Error 429, Message: You exceeded your current quota, please check your plan and billing details., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.QuotaFailure violations:[map[quotaDimensions:map[location:global model:gemini-3.1-pro] quotaId:GenerateContentPaidTierInputTokensPerModelPerMinute quotaMetric:generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count quotaValue:2000000]]] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:37s]]"
const overloaded = "Error 503, Message: The model is overloaded. Please try again later., Status: UNAVAILABLE, Details: []"
const signedIn = "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4m42s."

assert.deepEqual(agyApiError(quota), { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.", limit: true })
assert.deepEqual(agyApiError(stamped), { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted for this model.", limit: true, resetsAt: Date.parse("2026-12-02T11:05:00Z") })
assert.deepEqual(agyApiError(overloaded), { code: 503, status: "UNAVAILABLE", message: "The model is overloaded. Please try again later.", limit: false })
assert.equal(agyApiError(signedIn)?.limit, true)
assert.equal(agyApiError(perMinute)?.window, "Per-minute limit", "a Gemini API key's quota names its length")
assert.equal(agyApiError("Agent execution terminated due to error."), undefined)
console.log("PASS: Gemini's error reads as its code, status and words, and as a limit when its status or reason says so")

// agy 1.5 may give the HTTP response's JSON body after the words, pretty-printed or compact, past control characters
// (T3 Code's fixtures for #47723 and #41210, from agy's error steps): its reset and reason read from there too.
type ErrorBody = { error: { code: number; status: string; message: string; details: object[] } }
const withBody = (words: string, status: string, body: ErrorBody, compact: boolean) =>
  `${words}\u001aHTTP ${status}\n\n${compact ? JSON.stringify(body) : JSON.stringify(body, null, 2)}\n`
const quotaBody = (metadata: Record<string, string>) => ({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted for test model.", details: [
  { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", metadata, reason: "QUOTA_EXHAUSTED" },
  { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "42s" },
] } })
const VERIFY = "https://accounts.google.com/v3/signin/continue?plt=fixture&flowName=GlifWebSignIn"
const verifyBody = (url: string | undefined) => ({ error: { code: 403, status: "PERMISSION_DENIED", message: "Verify your account to continue.", details: [
  { "@type": "type.googleapis.com/google.rpc.Help", links: [] },
  { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", metadata: { validation_url: url }, reason: "VALIDATION_REQUIRED" },
] } })
for (const compact of [false, true]) {
  const json = withBody("RESOURCE_EXHAUSTED (code 429): Quota exhausted for test model.", "429 Too Many Requests", quotaBody({ quotaResetDelay: "3600s", quotaResetTimeStamp: "2026-11-09T01:05:00Z" }), compact)
  assert.deepEqual(agyApiError(json), { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted for test model.", limit: true, resetsAt: Date.parse("2026-11-09T01:05:00Z") }, "the body's reset, and the words end before the status line")
  const verifying = (url: string | undefined) => agyApiError(withBody("Verification Required\u0012PERMISSION_DENIED (code 403): Verify your account to continue.", "403 Forbidden", verifyBody(url), compact))
  assert.deepEqual(verifying(VERIFY), { code: 403, status: "PERMISSION_DENIED", message: "Verify your account to continue.", limit: false, verify: { url: VERIFY } })
  assert.deepEqual(verifying("https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=fixture")?.verify, { url: "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=fixture" }, "the classic page too")
  assert.deepEqual(verifying(undefined)?.verify, {}, "Google asked without a page: still a verification")
  assert.deepEqual(verifying("https://accounts.google.com.example.invalid/v3/signin/continue?plt=fixture")?.verify, {}, "a page that isn't Google's is never offered")
  assert.deepEqual(verifying("https://accounts.google.com/v3/signin/continue?plt=fixture\u0007")?.verify, {}, "nor one carrying a control character")
}
assert.equal(agyApiError(overloaded)?.verify, undefined)
console.log("PASS: a JSON body's quota reset and reason read; Google's ask to verify an account names its page only when the page is Google's")

const decoder = new AcpDecoder(antigravityAcp, () => undefined)
const chunk = (text: string): SessionNotification => ({ sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } })
const live = (text: string) => decoder.update(chunk(text)).flatMap((item) => item.kind === "update" ? [item.update] : [])
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${quota}\n`), [{ kind: "event", label: "Turn failed", detail: "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)", tone: "error", limit: {} }])
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${stamped}\n`)[0], { kind: "event", label: "Turn failed", detail: "Quota exhausted for this model. (429 RESOURCE_EXHAUSTED)", tone: "error", limit: { resetsAt: Date.parse("2026-12-02T11:05:00Z") } })
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${overloaded}\n`), [{ kind: "event", label: "Turn failed", detail: "The model is overloaded. Please try again later. (503 UNAVAILABLE)", tone: "error" }])
assert.deepEqual(live("The quota error you mentioned is in `agent executor error:` handling."), [{ kind: "text", text: "The quota error you mentioned is in `agent executor error:` handling." }], "the model's own words stay words")
console.log("PASS: the failure agy sends as an agent message draws as the turn failing, a usage limit when Gemini said so")

// Saved: a step for each failed attempt, then the failure agy gave up on, or the reply once one went through.
const attempt = (n: number, error: string): Entry => ({ type: "event", id: `agy-step-${n}`, label: "", retries: { count: n, outcome: "recovered" }, detail: error })
const failed: Entry = { type: "event", id: "agy-step-9", ...agyFailureEvent(`agent executor error: generating and executing: ${overloaded}`) }
const gaveUp = agyRetrySteps([1, 2, 3].map((n) => attempt(n, "The model is overloaded. (503 UNAVAILABLE)")).concat(failed))
assert.deepEqual(gaveUp.map((entry) => entry.type === "event" ? [entry.label, entry.detail] : entry.type), [["Retried 3 times", "The model is overloaded. (503 UNAVAILABLE)"], ["Turn failed", "The model is overloaded. Please try again later. (503 UNAVAILABLE)"]])
const recovered = agyRetrySteps([attempt(1, "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)"), attempt(2, "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)"), { type: "text", id: "agy-step-3", text: "Done." }])
assert.deepEqual(recovered.map((entry) => entry.type === "event" ? entry.label : entry.type), ["Recovered after 2 retries", "text"])
console.log("PASS: a saved turn's failed attempts read as one retries marker, before the failure or the reply that ended them")

// What the error that ended a turn makes of it (`agyTurnWatch`), with agy 1.5.22's words against a scripted Gemini
// endpoint (2026-12-05): each failed once, unretried but the 502, which agy tried ten times over 138 s, and a prompt of
// "continue" in the same process went on.
const failing = (words: string) => new BinaryWriter().tag(24, 2).bytes(new BinaryWriter().tag(3, 2).bytes(new BinaryWriter().tag(2, 2).string(`agent executor error: generating and executing: ${words}`).finish()).finish()).finish()
const notFound = "Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []"
const unauthenticated = "Error 401, Message: Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project., Status: UNAUTHENTICATED, Details: []"
const badGateway = "Error 502, Message: Bad Gateway, Status: UNAVAILABLE, Details: []"
const decide = (words: string, replied: boolean, signedOut = false) => agyTurnError(failing(words), { replied, signedOut: () => signedOut })
assert.deepEqual(decide(notFound, true), { kind: "resume", error: "404 NOT_FOUND: Requested entity was not found." }, "a 404 once the model answered goes on in the same session")
assert.deepEqual(decide(notFound, false).kind, "failed", "a 404 before the model ever answered on this model is a model that isn't there")
assert.deepEqual(decide("iterateResponseStream: invalid stream chunk: : keep-alive", false).kind, "resume", "a stream cut mid-reply goes on")
const stale = decide(unauthenticated, true)
assert.equal(stale.kind, "restart", "a 401 is a token gone stale in the process: a new one reads it fresh")
assert.equal(classifyProviderText(stale.error).kind, "auth", "its words are a sign-in's, which only the exit's evidence makes a dropped connection")
assert.deepEqual(decide(unauthenticated, true, true), { kind: "failed", error: "401 UNAUTHENTICATED: Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project." }, "a sign-out fails the turn")
assert.equal(classifyProviderText(decide(unauthenticated, true, true).error).kind, "auth", "as a sign-out, whose card offers Sign in")
assert.deepEqual(decide(badGateway, true), { kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" }, "a 502 agy gave up on is itself, which its delivery retry takes")
assert.equal(classifyProviderText(decide(badGateway, true).error).kind, "provider-unavailable")
console.log("PASS: the error a turn ended on carries it on in the same session, in a new process, or fails it as itself")

// agy's log says whether Google refused the saved sign-in (t3code #41406): a refresh that timed out isn't a sign-out.
const home = await mkdtemp(join(tmpdir(), "mako-agy-log-"))
const env = { HOME: home }
const logs = join(home, ".gemini", agyDataDirectory(env), "log")
await mkdir(logs, { recursive: true })
const launched = Date.now()
assert.equal(agySignedOut(env, launched), false, "no log says nothing")
await writeFile(join(logs, "acp-server-20261205_104149-36034.log"), [
  "I1205 10:41:49.597903 11 keyring.go:64] keyringAuth: loaded token, expiry=2020-01-01 00:00:00 +0000 UTC expired=true",
  "W1205 10:41:59.598012 11 keyring.go:111] keyringAuth: timed out after 10s, skipping keyring auth", ""].join("\n"))
assert.equal(agySignedOut(env, launched), false, "a refresh that timed out is the network")
await writeFile(join(logs, "acp-server-20261205_104149-36034.log"), 'I1205 10:43:43.194712 283 keyring.go:76] keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"\n', { flag: "a" })
assert.equal(agySignedOut(env, launched), true, "Google refusing the token is a sign-out")
await utimes(join(logs, "acp-server-20261205_104149-36034.log"), new Date(launched - 60_000), new Date(launched - 60_000))
assert.equal(agySignedOut(env, launched), false, "another launch's log isn't this one's")
// A launch that ran beside its account's folder, another agy holding that, logs in its own (#1860).
const beside = { ...env, MAKO_AGY_RUN_DIRECTORY: `${AGY_RUNS}/${agyDataDirectory(env)}/2` }
const besideLogs = join(home, ".gemini", agyRunDirectory(beside), "log")
await mkdir(besideLogs, { recursive: true })
await writeFile(join(besideLogs, "acp-server-20261205_105000-36100.log"), 'I1205 10:50:01.000000 9 keyring.go:76] keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"\n')
assert.equal(agySignedOut(beside, launched), true, "a launch in a run folder reads that folder's log")
assert.equal(agySignedOut(env, launched), false, "and its account's folder doesn't take it as its own")
// agy 1.5.24's own lines as a session opened (a scratch home, 2026-12-05): a refresh token Google refused, and a refresh
// whose answer never came, which logs its timeout and then the cancelled request. Each answered "Authentication required".
const refusedAtStart = 'I1205 19:44:39.966803     354 keyring.go:64] keyringAuth: loaded token, expiry=2020-01-01 00:00:00 +0000 UTC expired=true\nI1205 19:44:40.255118     354 keyring.go:76] keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"\n'
const unreachedAtStart = [
  "I1205 19:44:48.504018     347 keyring.go:64] keyringAuth: loaded token, expiry=2020-01-01 00:00:00 +0000 UTC expired=true",
  "W1205 19:44:58.506722      40 keyring.go:111] keyringAuth: timed out after 10s, skipping keyring auth",
  "I1205 19:44:58.506913      40 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.",
  'I1205 19:45:08.509320     370 keyring.go:76] keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": context canceled', ""].join("\n")
const noSignIn = "W1205 19:37:53.838844      99 cache.go:269] Cache(userInfo): Singleflight refresh failed: error getting token source: You are not logged into Antigravity.\nI1205 19:37:53.898779      41 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.\n"
const startLog = join(logs, "acp-worker-20261205_194439-71843.log")
await rm(logs, { recursive: true, force: true })
await mkdir(logs, { recursive: true })
await writeFile(startLog, refusedAtStart)
assert.equal(agyKeyringVerdict(env, launched), "refused")
assert.equal(agySignInUnchecked(env, launched), undefined, "Google refused it: signed out, Sign in fixes it")
await writeFile(startLog, unreachedAtStart)
assert.equal(agyKeyringVerdict(env, launched), "unreached", "the refresh never reached Google")
assert.match(agySignInUnchecked(env, launched) ?? "", /couldn't reach Google/, "so the start is the network's, and goes again by itself")
assert.equal(agySignedOut(env, launched), false)
await writeFile(startLog, noSignIn)
assert.equal(agyKeyringVerdict(env, launched), undefined, "no sign-in file: no keyring line")
assert.equal(agySignInUnchecked(env, launched), undefined, "signed out")
await rm(home, { recursive: true, force: true })
console.log("PASS: only Google refusing the saved token reads as a sign-out; a refresh that never reached Google, at a turn or as a session opens, is the network")

// What the store says of a turn as it ends, and of one gone silent.
const folder = await mkdtemp(join(tmpdir(), "mako-agy-turn-"))
const path = join(folder, "conversation.db")
const db = new DatabaseSync(path)
db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL, step_payload blob)")
const add = db.prepare("INSERT INTO steps (step_type, step_payload) VALUES (?, ?)")
const reply = (finished: boolean, calls = false) => {
  const writer = new BinaryWriter().tag(4, 0).int32(finished ? 3 : 2)
  const words = new BinaryWriter().tag(1, 2).string("Done.")
  if (calls) words.tag(7, 2).bytes(new BinaryWriter().tag(1, 2).string("call-1").finish())
  return writer.tag(20, 2).bytes(words.finish()).finish()
}
add.run(AGY_STEP.userInput, null)
add.run(AGY_STEP.plannerResponse, reply(true))
const watchFrom = () => agyTurnWatch({ locate: () => path, env: { HOME: folder, GEMINI_API_KEY: "key" }, launchedAt: Date.now() })
const facts = { output: false, command: false, modelAnswered: false }
const modelless = watchFrom()
add.run(AGY_STEP.userInput, null)
assert.deepEqual(modelless.ended(facts), { kind: "restart", error: "Antigravity ended the turn without running its model" }, "a prompt kept and nothing after it, nothing said: a process that can't run its model")
assert.equal(modelless.ended({ ...facts, output: true }), undefined, "said something: it ran")
assert.equal(modelless.ended({ ...facts, command: true }), undefined, "a slash command may say nothing")
assert.equal(modelless.stalled(), undefined, "a silent turn with only its prompt is a stall")
add.run(AGY_STEP.plannerResponse, reply(false))
assert.equal(modelless.stalled(), undefined, "a reply still being written is a stall")
add.run(AGY_STEP.plannerResponse, reply(true, true))
assert.equal(modelless.stalled(), undefined, "a reply whose calls run next is a stall")
add.run(AGY_STEP.plannerResponse, reply(true))
assert.deepEqual(modelless.stalled(), { kind: "replied" }, "a finished reply ends the silent turn completed")
add.run(AGY_STEP.errorMessage, failing(badGateway))
assert.deepEqual(modelless.stalled(), { kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" }, "an error kept there ends it as itself")
assert.deepEqual(modelless.ended(facts), { kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" })
const lost = watchFrom()
add.run(AGY_STEP.userInput, null)
add.run(AGY_STEP.errorMessage, failing(notFound))
assert.equal(lost.ended(facts)?.kind, "failed", "a 404 with no answer of the model's before it fails")
assert.equal(lost.ended({ ...facts, modelAnswered: true })?.kind, "resume", "one after the model answered an earlier turn on this model goes on")
// The first turn of the process Mako started after a stale sign-in, meeting the 401 again: a sign-in failure, not a loop.
const restartedWatch = agyTurnWatch({ locate: () => path, env: { HOME: folder }, launchedAt: Date.now(), restarted: "Antigravity's sign-in went stale in its process (401 UNAUTHENTICATED)" })
const freshWatch = agyTurnWatch({ locate: () => path, env: { HOME: folder }, launchedAt: Date.now() })
add.run(AGY_STEP.userInput, null)
add.run(AGY_STEP.errorMessage, failing(unauthenticated))
assert.equal(freshWatch.ended(facts)?.kind, "restart", "a first 401 restarts the process")
const again = restartedWatch.ended(facts)
assert.equal(again?.kind, "failed", "a 401 right after the restart fails the turn")
assert.equal(classifyProviderText(again?.error ?? "").kind, "auth", "as a sign-in, whose card offers Sign in")
db.close()
await rm(folder, { recursive: true, force: true })
console.log("PASS: the store ends a turn: a prompt agy ran without its model restarts it, a silent turn's finished reply completes it, its error fails it as itself")

// agy lost the agent that runs its turns, said as its reply: drawn as the turn failing, and Mako carries the turn on.
const gone = "Agent connection was lost and could not be re-established: Failed to rebuild agent: received 1000 (OK); then sent 1000 (OK)"
assert.equal(agyAgentGone(`${gone}\n`), gone)
assert.equal(agyAgentGone("The agent connection code lives in conn.go."), undefined)
assert.deepEqual(live(`${gone}\n`), [{ kind: "event", label: "Turn failed", detail: gone, tone: "error" }])
console.log("PASS: agy losing its agent reads as the turn failing, and Mako ends the process to carry it on")

// agy signs in as the account it's launched on: a sign-out as its session opens offers Sign in (`accountSignIn`). On
// Agent Platform its process stops reaching the model an hour in (t3code #48319): a launch there says when to let it go.
assert.ok(antigravityAcp.accountSignIn, "agy's sign-in is the account's")
{
  const launchHome = await mkdtemp(join(tmpdir(), "mako-agy-lifetime-"))
  // An `agy` on PATH the launch finds and never runs.
  await mkdir(join(launchHome, "bin"))
  await writeFile(join(launchHome, "bin", "agy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  const launchEnv = (more: NodeJS.ProcessEnv) => ({ HOME: launchHome, PATH: join(launchHome, "bin"), MAKO_HARNESS_BUILDS: "none", ...more })
  const launchOf = async (more: NodeJS.ProcessEnv) => {
    const launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: launchHome, env: launchEnv(more), warmup: true })
    launch?.ended?.()
    return launch
  }
  const platform = { MAKO_AGY_DATA_DIRECTORY: "mako-antigravity-account.cloud" }
  await writeAgySettings(join(launchHome, ".gemini", platform.MAKO_AGY_DATA_DIRECTORY), { kind: "agent-platform", project: "my-project", location: "global" })
  const onPlatform = await launchOf(platform)
  assert.ok(onPlatform, "agy launches")
  assert.deepEqual([onPlatform.lifetime?.renewAfterMs, onPlatform.lifetime?.cutAfterMs], [45 * 60_000, 55 * 60_000], "let go between turns from 45 minutes, a running turn carried on at 55")
  await writeAgySettings(join(launchHome, ".gemini", "mako-antigravity-account.work"), { kind: "enterprise" })
  assert.equal((await launchOf({ MAKO_AGY_DATA_DIRECTORY: "mako-antigravity-account.work" }))?.lifetime, undefined, "a Gemini Enterprise sign-in refreshes as it runs")
  assert.equal((await launchOf({ MAKO_AGY_DATA_DIRECTORY: "mako-antigravity-account.google" }))?.lifetime, undefined, "so does a Google sign-in")
  assert.equal((await launchOf({ ...platform, GEMINI_API_KEY: "key" }))?.lifetime, undefined, "and a key runs on")
  await rm(launchHome, { recursive: true, force: true })
}
console.log("PASS: agy's sign-out at launch is the account's, and an Agent Platform launch is let go before its hour")

// agy runs a slash command it lists wherever a prompt names it (agy 1.5.22, 2026-12-05: a quoted `/goal` looped 11
// model requests): Mako sends each that isn't the prompt's first word inert, a word joiner after its slash.
const commands = ["goal", "compact", "plan", "swarm"]
assert.equal(inertPromptCommands("/plan add a readme", commands), "/plan add a readme", "the command a prompt starts with runs")
assert.equal(inertPromptCommands("Reply with exactly: Goals /goal Swarms /swarm Agent teams /teamwork", commands),
  "Reply with exactly: Goals /\u2060goal Swarms /\u2060swarm Agent teams /teamwork", "quoted ones are inert, a name agy doesn't list is left")
assert.equal(inertPromptCommands('Fin said: "run /compact now"\n/compact', commands), 'Fin said: "run /\u2060compact now"\n/\u2060compact', "quoted, or on a later line")
assert.equal(inertPromptCommands("Read /tmp/plan/notes.md and /Users/me/compact", commands), "Read /tmp/plan/notes.md and /Users/me/compact", "paths stay paths")
assert.equal(inertPromptCommands("/plan then /goal", commands), "/plan then /\u2060goal")
const userStep = (text: string) => new BinaryWriter().tag(19, 2).bytes(new BinaryWriter().tag(2, 2).string(text).finish()).finish()
assert.deepEqual(agyStepEntries(3, AGY_STEP.userInput, userStep("Goals /\u2060goal")), [{ type: "user", id: "agy-step-3", text: "Goals /goal" }], "read back from agy's store as the person wrote it")
console.log("PASS: a slash command named past a prompt's first word goes to agy inert, and reads back as written")
