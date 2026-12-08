import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { test } from "node:test"
import {
  API_ACCESS_DEFAULT, ApiKeyCreateSchema, ApiKeyCreatedSchema, ApiKeySecretSchema, PROBLEM_CODES, PROBLEM_STATUS, ProblemSchema, RunAnswerSchema, RunListQuerySchema, RunMessageSchema,
  RunSchema, RunStartSchema, WebhookPayloadSchema, accessWithin, placeAllowed, problem, publicApiOpenApi, repoAllowed, runListMetadata, webhookSignature,
} from "../dist/public-api.js"

const run = () => ({
  id: "t-0123456789abcdef",
  conversation: "00000000-0000-4000-8000-000000000001",
  url: "https://app.runmako.co/t/t-0123456789abcdef",
  status: "running",
  place: "cloud",
  harness: "opencode",
  model: null,
  access: "full",
  title: "Fix the parser",
  key: { id: "00000000-0000-4000-8000-000000000002", name: "CI" },
  created_at: "2026-12-07T10:00:00.000Z",
  updated_at: "2026-12-07T10:00:01.000Z",
  events_url: "https://api.runmako.co/v1/runs/t-0123456789abcdef/events",
  last_event: 4,
  metadata: {},
})

test("a run starts in the cloud at full access unless it asks for less, and a typo is refused, never ignored", () => {
  const start = RunStartSchema.parse({ prompt: "Fix the parser", repo: "octocat/Hello-World" })
  assert.equal(start.place, "cloud")
  assert.equal(start.deliver, "none")
  assert.equal(start.access, undefined, "absent: the service applies full, capped by the key")
  assert.equal(API_ACCESS_DEFAULT, "full")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", repo: "octocat/Hello-World", acess: "full" }).success, false)
  assert.equal(RunStartSchema.safeParse({ prompt: "x", repo: "octocat/Hello-World", thread: "t-0123456789abcdef" }).success, false, "a repo or a thread, not both")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", to: "apex:release-captain" }).success, true, "a handoff to an Apex")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", to: "apex:release-captain", repo: "octocat/Hello-World" }).success, false, "a handoff names no repo")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", to: "thread:t-1" }).success, false)
  assert.equal(RunStartSchema.safeParse({ prompt: "x", ref: "main" }).success, false, "a ref goes with a repo")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", place: "device:studio-mac" }).success, true)
  assert.equal(RunStartSchema.safeParse({ prompt: "x", place: "device:" }).success, false)
  assert.equal(RunStartSchema.safeParse({ prompt: "x", webhook: { url: "http://example.com/hook" } }).success, false, "webhooks are https")
  assert.equal(RunStartSchema.safeParse({ prompt: "x", metadata: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, "v"])) }).success, false)
  assert.equal(RunStartSchema.safeParse({ prompt: "x", harness: "Claude Code" }).success, false, "a harness is named by its registry id")
})

test("a key is full access by default, and narrowing it caps what its runs may ask for", () => {
  const key = ApiKeyCreateSchema.parse({ name: "CI" })
  assert.deepEqual(key, { name: "CI", scopes: ["runs:read", "runs:write", "apexes:handoff", "threads:any"], places: ["cloud"], repositories: ["*"], max_access: "full", daily_spend_ceiling_usd: null, expires_at: null })
  assert.equal(ApiKeyCreateSchema.safeParse({ name: "CI", places: ["auto"] }).success, false, "a key lists real places")
  assert.equal(accessWithin("full", "full"), true)
  assert.equal(accessWithin("full", "auto"), false)
  assert.equal(accessWithin("edits", "auto"), true)
  assert.equal(repoAllowed(["*"], "a/b"), true)
  assert.equal(repoAllowed(["Octocat/*"], "octocat/Hello-World"), true)
  assert.equal(repoAllowed(["octocat/hello-world"], "octocat/Hello-World"), true)
  assert.equal(repoAllowed(["octocat/other"], "octocat/Hello-World"), false)
  assert.equal(placeAllowed(["cloud"], "device:studio"), false)
  assert.equal(placeAllowed(["cloud"], "auto"), true)
  assert.equal(ApiKeySecretSchema.safeParse(`mk_live_${"A".repeat(43)}`).success, true)
  assert.equal(ApiKeySecretSchema.safeParse(`mk_test_${"A".repeat(43)}`).success, false)
  const shown = { id: "00000000-0000-4000-8000-000000000002", name: "CI", shown: "mk_live_AAAA", scopes: ["runs:read"], places: ["cloud"], repositories: ["*"], max_access: "full", daily_spend_ceiling_usd: null, expires_at: null, created_at: "2026-12-07T10:00:00.000Z", last_used_at: null }
  assert.equal(ApiKeyCreatedSchema.safeParse({ key: shown, secret: `mk_live_${"A".repeat(43)}`, webhook_secret: "whsec_abc" }).success, true)
})

test("a run reads with its result's artifacts kept loose, so later kinds and fields pass through", () => {
  const read = RunSchema.parse({ ...run(), status: "completed", result: { outcome: "completed", summary: "Done", reply: "Fixed", artifacts: [{ id: "a1", kind: "recording", label: "Demo", poster: "x" }] } })
  assert.equal(read.result.artifacts[0].kind, "recording")
  assert.equal(read.result.artifacts[0].poster, "x")
  assert.deepEqual(RunSchema.parse({ ...run(), result: { outcome: "failed", summary: null, reply: null } }).result.artifacts, [])
  assert.equal(RunSchema.safeParse({ ...run(), status: "paused" }).success, false)
  const lead = RunSchema.parse({ ...run(), status: "running", waiting: { on: "fins", detail: "2 Fins working" }, fins: [{ run: "t-fedcba9876543210", name: "tests", harness: "codex", model: "gpt-5.5", tuned: "Your Fins default for Codex, gpt-4, isn't listed by Codex anymore: it runs on GPT-5.5 instead.", place: "cloud", state: "working", last_report: null }] })
  assert.equal(lead.fins[0].run, "t-fedcba9876543210")
  assert.deepEqual(lead.turns, [])
  assert.equal(RunSchema.parse({ ...run(), parent: "t-0123456789abcdef", id: "t-fedcba9876543210" }).parent, "t-0123456789abcdef", "a Fin reads as a run that names its lead")
  assert.equal(WebhookPayloadSchema.safeParse({ id: "d1", type: "run.completed", created_at: "2026-12-07T10:00:00.000Z", run: run() }).success, true)
})

test("a message, an answer and a list query read as the API documents them", () => {
  assert.equal(RunMessageSchema.parse({ text: "go on" }).deliver, "queue")
  assert.equal(RunMessageSchema.safeParse({ text: "go on", deliver: "now" }).success, false)
  assert.equal(RunAnswerSchema.safeParse({ ask: "q1", choice: "allow" }).success, true)
  assert.equal(RunAnswerSchema.safeParse({ ask: "q1", answers: { which: ["a"] } }).success, true)
  assert.equal(RunAnswerSchema.safeParse({ ask: "q1" }).success, false)
  assert.deepEqual(RunListQuerySchema.parse({ status: "running,completed" }).status, ["running", "completed"])
  assert.equal(RunListQuerySchema.safeParse({ status: "running,nope" }).success, false)
  assert.equal(RunListQuerySchema.parse({}).limit, 20)
  assert.deepEqual(runListMetadata({ "metadata.pr": "12", status: "running" }), { pr: "12" })
})

test("every refusal is problem+json with a stable code and its status", () => {
  const refused = problem("harness_unavailable", "The cloud can't run Devin; Codex is the nearest.", { nearest: "codex" })
  assert.equal(refused.status, 422)
  assert.equal(refused.type, "urn:mako:problem:harness_unavailable")
  assert.equal(ProblemSchema.safeParse(refused).success, true)
  for (const code of PROBLEM_CODES) assert.ok(PROBLEM_STATUS[code] >= 400, code)
})

test("a webhook's signature is Mako's hook scheme: HMAC-SHA256 of timestamp, delivery and the exact body", async () => {
  const body = JSON.stringify({ id: "d1" })
  const expected = createHmac("sha256", "whsec_s").update(`1700000000.d1.${body}`).digest("hex")
  assert.equal(await webhookSignature("whsec_s", "1700000000", "d1", body), `v1=${expected}`)
})

test("the OpenAPI document is 3.1, lists every call, and each problem response refers to the one Problem schema", () => {
  const document = publicApiOpenApi()
  assert.equal(document.openapi, "3.1.0")
  for (const path of ["/v1/runs", "/v1/runs/{run}", "/v1/runs/{run}/messages", "/v1/runs/{run}/answer", "/v1/runs/{run}/stop", "/v1/runs/{run}/events", "/v1/places", "/v1/harnesses", "/v1/keys", "/v1/keys/{key}"])
    assert.ok(document.paths[path], path)
  const start = document.paths["/v1/runs"].post
  assert.equal(start.requestBody.content["application/json"].schema.properties.prompt.type, "string")
  assert.equal(start.requestBody.content["application/json"].schema.additionalProperties, false)
  assert.ok(start.parameters.some((parameter) => parameter.name === "Idempotency-Key"))
  assert.ok(start.responses["201"] && start.responses["200"])
  const text = JSON.stringify(document)
  for (const ref of text.matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g)) assert.ok(document.components.schemas[ref[1]], ref[1])
  assert.ok(Object.keys(document.webhooks).includes("run.completed"))
  assert.doesNotThrow(() => JSON.parse(text))
})
