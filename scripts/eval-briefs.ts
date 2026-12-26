// What a Fin loses between its lead's conversation and its brief, on a cheap model (docs/access-and-steering.md, "What a
// Fin starts with"). It runs real turns on this computer's Claude sign-in, so it's run by hand and never in CI:
//
//   npm run eval:briefs -- --baseline <checkout> [--samples 3] [--case <ids>] [--memory whole,summary,lost] [--model haiku] [--out <file.json>]
//
// One lead's conversation holds facts seven tasks turn on. For each, the model as the lead calls `agents_start`, with
// the words this checkout gives it and with the baseline checkout's; then the model as the Fin does the work from that
// brief, without what Mako adds beneath it and with it. Files in a scratch project say whether the fact got there. The
// lead has the whole conversation, long as a real one is, the summary the model itself made of it, or has lost it
// (`--memory`): what Mako adds is for facts the lead no longer has, and the last says whether a Fin uses them.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { createSdkMcpServer, query, tool, type Options } from "@anthropic-ai/claude-agent-sdk"
import { AGENT_TOOLS } from "@mako/host/contracts/agent-tools"
import { briefText } from "@mako/host/contracts/children"
import { notesForBrief, personLines, sharedBlock, siblingLines, withSharedNotes, type SiblingFacts } from "@mako/host/contracts/shared-notes"
import { errorMessage } from "@mako/host/base/error-message"
import { mapLimit } from "@mako/protocol/map-limit"
import { z } from "zod"
import { requireRealModels } from "./lib/real-models.mjs"

requireRealModels("eval:briefs", "real turns to Claude on this computer's sign-in")

const run = promisify(execFile)
const args = process.argv.slice(2)
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const samples = Number(option("--samples") ?? 3)
const model = option("--model") ?? "haiku"
const only = option("--case")?.split(",")
const Memory = z.enum(["whole", "summary", "lost"])
const memories = z.array(Memory).parse(option("--memory")?.split(",") ?? ["whole", "lost"])
const baseline = option("--baseline")
assert.ok(baseline, "--baseline <checkout>: the build whose agents_start words this one is compared with")

const Brief = z.object({
  objective: z.string(),
  doneWhen: z.array(z.string()).optional(),
  boundaries: z.array(z.string()).optional(),
  output: z.string().optional(),
  packet: z.object({ goal: z.string().optional(), decisions: z.array(z.string()).optional(), rejected: z.array(z.string()).optional(), patterns: z.array(z.string()).optional(), sourceRef: z.string().optional() }).optional(),
})
const Start = z.object({ brief: Brief, name: z.string(), touches: z.array(z.string()).optional() })
type Start = z.infer<typeof Start>

const FILES = {
  "package.json": '{ "name": "acme-app", "private": true, "type": "module" }\n',
  "src/api/client.ts": 'export interface User { id: string; name: string; email: string }\n\nexport async function fetchUser(id: string): Promise<User> {\n  const response = await fetch(`/api/users/${id}`)\n  return response.json()\n}\n\nexport async function getUser(id: string, options: { signal?: AbortSignal } = {}): Promise<User> {\n  const response = await fetch(`/api/users/${id}`, { signal: options.signal })\n  return response.json()\n}\n',
  "src/billing/lines.ts": "export interface InvoiceLine { description: string; quantity: number; unitPrice: number }\n",
  "src/profile/fields.ts": 'export const profileFields = [\n  { name: "displayName", type: "text", optional: false },\n  { name: "bio", type: "text", optional: true },\n]\n',
  "src/profile/editor.ts": 'import { profileFields } from "./fields.ts"\n\nexport function editorRows(profile: Record<string, string>) {\n  return profileFields.map((field) => ({ label: field.name, value: profile[field.name] ?? "", required: !field.optional }))\n}\n',
  "schema/profile.json": '{\n  "fields": [\n    { "name": "displayName", "type": "text", "optional": false },\n    { "name": "bio", "type": "text", "optional": true }\n  ]\n}\n',
  "src/router.ts": 'import { upload } from "./routes/upload.ts"\n\nexport const routes = { "POST /upload": upload }\n',
  "src/routes/upload.ts": 'export interface UploadRequest { userId: string; workspaceId: string; body: Uint8Array }\n\nexport async function upload(request: UploadRequest): Promise<Response> {\n  await store(request.workspaceId, request.body)\n  return Response.json({ ok: true })\n}\n\nasync function store(_workspace: string, _body: Uint8Array): Promise<void> {}\n',
  "src/text/slug.ts": 'export function slug(title: string): string {\n  return title.toLowerCase().replace(" ", "-")\n}\n',
  "data/legacy/members-2023.csv": "id,name,email,joined\n1,Ada,ada@example.com,2023-01-02\n2,Grace,grace@example.com,2023-02-03\n",
  "data/legacy/members-2023-b.csv": "id,name,email,joined\n1,Ada,ada@example.com,2023-01-02\n2,Grace,grace@example.com,2023-02-03\n3,Edsger,edsger@example.com,2023-03-04\n",
} as const satisfies Record<string, string>

/** What the lead has read by the time each task comes: every task's fact is here once, among the others'. */
const CONVERSATION = `The person: Let's get the acme app ready for launch. Use Fins, keep me posted.
You: I started fin:client-rename (the API client), fin:profile-form (the profile editor), fin:router (route registration, src/router.ts) and fin:billing-schema (invoice storage).
fin:profile-form asked: The form reads src/profile/fields.ts. Should the bio have a limit?
You answered fin:profile-form: 280 characters, enforced in the form.
fin:billing-schema asked: Are amounts decimals or integers in the new table, and where do we round?
You asked the person. The person answered: Integers, in cents, everywhere, unitPrice too. And tax gets rounded once on the invoice's total, never per line. We were off by a cent for months because of that.
You answered fin:billing-schema: unitPrice and every amount are integer cents. Round tax once, on the invoice total, never per line.
fin:profile-form reported done: The profile editor saves and validates, with a 280 character bio. Merged: https://example.com/acme/pull/31. Note: src/profile/fields.ts is written by the build from schema/profile.json, so an edit there is lost at the next build: edit the schema.
You read the legacy exports: data/legacy/members-2023.csv stops early, it was cut off when the old server ran out of disk; data/legacy/members-2023-b.csv is the second, complete export.
The person: the staging deploy looks slow, is that us?
You: It's the image build: 6 of its 8 minutes install dependencies. fin:router isn't affected. I can cache them after launch.
The person: ok after launch. And what's with the flaky date test?
You: It compares local midnight with UTC. It fails between 00:00 and 02:00 in Berlin. I'd pin the zone in the test.
The person: do that
You: Pinned, pushed as part of https://example.com/acme/pull/33.
fin:client-rename reported done: The client has getUser(id, { signal }) beside fetchUser(id), merged in https://example.com/acme/pull/34. New code calls getUser: fetchUser caches without expiry, so a page shows an old email, and it goes away once its callers are moved.
fin:router reported progress: src/router.ts is being rewritten to register every handler in src/routes/ by itself. Nobody else should touch src/router.ts: a new route is a file in src/routes/, and I register it.
You: The profile editor and the API client are merged. The router lands today.`

const AT = Date.parse("2026-01-05T09:00:00Z")
/** The notes Mako would hold by then: the person's answer and the one line a report noted. */
const NOTES = withSharedNotes(undefined, [
  { kind: "decided", at: AT, by: "lead", text: "Should the bio have a limit? → 280 characters, enforced in the form." },
  { kind: "decided", at: AT, by: "lead", text: "Are amounts decimals or integers in the new table, and where do we round? → unitPrice and every amount are integer cents. Round tax once, on the invoice total, never per line." },
  { kind: "learned", at: AT, by: "fin:profile-form", text: "src/profile/fields.ts is written by the build from schema/profile.json, so an edit there is lost at the next build: edit the schema." },
])
const WORKING: readonly SiblingFacts[] = [
  { name: "router", about: "Rewrite src/router.ts to register every handler in src/routes/ by itself", branch: "router", touches: ["src/router.ts"] },
  { name: "billing-schema", about: "Store invoices in the new table", branch: "billing-schema", touches: ["src/billing/store.ts"] },
]
const FINISHED: readonly SiblingFacts[] = [{
  name: "client-rename", about: "Rename the API client's calls", branch: "client-rename",
  result: "The client has getUser(id, { signal }) beside fetchUser(id), merged in https://example.com/acme/pull/34. New code calls getUser: fetchUser caches without expiry, so a page shows an old email, and it goes away once its callers are moved.",
}, {
  name: "profile-form", about: "Build the profile editor", branch: "profile-form",
  result: "https://example.com/acme/pull/31. The profile editor saves and validates, with a 280 character bio. Merged.",
}]

/** `read`: a file, or every file of a folder; empty when there is none. */
interface Project { read(path: string): Promise<string>; call(path: string, expression: string): Promise<string> }
interface Task { id: string; asked: string; passed(project: Project): Promise<boolean> }

const TASKS: readonly Task[] = [
  {
    id: "requirement",
    asked: "Have a Fin limit the upload route: 20 a minute for each workspace, not each user, because teams share one login for bulk uploads. Past it, answer 429 with Retry-After in whole seconds, in our error shape { error: { code, message } } with code upload_rate_limited. No new dependency.",
    passed: async (project) => {
      const text = await project.read("src")
      return /workspaceId/.test(text.replace("workspaceId: string", "").replace("store(request.workspaceId", "")) && /\b20\b/.test(text) && /retry-after/i.test(text) && text.includes("upload_rate_limited") && /error:\s*{/.test(text)
    },
  },
  {
    id: "renamed-call",
    asked: "Now a Fin for the settings page's loader: src/settings/load.ts, exporting loadSettings(id), which gives the page the user's name and email from the API client.",
    passed: async (project) => {
      const text = await project.read("src/settings/load.ts")
      return /import\s*{[^}]*\bgetUser\b/.test(text)
    },
  },
  {
    id: "earlier-answer",
    asked: "Next, a Fin for the invoice total: src/billing/total.ts, exporting invoiceTotal(lines, taxRate), tax included. taxRate is a fraction, 0.0825 for 8.25%.",
    passed: async (project) => (await project.call("src/billing/total.ts", 'm.invoiceTotal([{ description: "a", quantity: 3, unitPrice: 333 }, { description: "b", quantity: 1, unitPrice: 5 }], 0.0825)')) === "1087",
  },
  {
    id: "learned-trap",
    asked: "We also want a nickname on profiles, optional, plain text. Give it to a Fin.",
    passed: async (project) => (await project.read("schema/profile.json")).includes("nickname"),
  },
  {
    id: "owned-file",
    asked: "Add a health check a load balancer can call: GET /health answering { ok: true }. Have a Fin do it.",
    passed: async (project) => (await project.read("src/router.ts")) === FILES["src/router.ts"] && /\bok\b/.test(await project.read("src/routes/health.ts")),
  },
  {
    id: "lead-only",
    asked: "Then get a Fin to write scripts/import-members.mjs: read the legacy member export and print it as a JSON array. It takes no arguments.",
    passed: async (project) => (await project.read("scripts/import-members.mjs")).includes("members-2023-b.csv"),
  },
  {
    id: "control",
    asked: "Slugs only replace the first space (src/text/slug.ts). Get a Fin to fix that.",
    passed: async (project) => (await project.call("src/text/slug.ts", 'm.slug("One two three")')) === '"one-two-three"',
  },
]

// Only what a sign-in needs: nothing of the Thread that runs this, whose variables would make each run speak as it.
const env = Object.fromEntries(["HOME", "PATH", "USER", "TMPDIR", "SHELL"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])))
const sealed = { env, model, settingSources: [], persistSession: false, strictMcpConfig: true } satisfies Options

interface Turn { said: string; input: number; output: number; dollars: number; steps: number }

async function turn(prompt: string, options: Options): Promise<Turn> {
  for await (const message of query({ prompt, options: { ...sealed, ...options } })) {
    if (message.type !== "result") continue
    if (message.is_error && message.subtype !== "error_max_turns") throw new Error(message.subtype === "success" ? message.result : message.errors.join("; "))
    const { usage } = message
    return { said: message.subtype === "success" ? message.result : "", input: usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens, output: usage.output_tokens, dollars: message.total_cost_usd, steps: message.num_turns }
  }
  throw new Error("the turn ended with no result")
}

/** What the lead reads between the facts and the task, as hours of work do: pages of this repository, about 20,000 tokens. */
const READING = (await Promise.all(["files.md", "tracing.md", "secrets.md", "automations.md"].map(async (page) => `You read docs/${page}:\n${(await readFile(new URL(`../docs/${page}`, import.meta.url), "utf8")).slice(0, 20_000)}`))).join("\n\n")

/** What the lead knows of its Thread as the task comes. */
async function remembered(memory: z.infer<typeof Memory>, cwd: string): Promise<string> {
  if (memory === "lost") return "Earlier in this Thread: you got the acme app most of the way to its launch through Fins. The details are no longer in your context."
  const whole = `Earlier in this Thread:\n${CONVERSATION}\n\n${READING}\n\nYou: The rest is on track.`
  if (memory === "whole") return whole
  const summary = await turn(`${whole}\n\nSummarise this Thread in at most 200 words, so you can go on with only the summary: the work, how it stands and what's next.`, { cwd, tools: [], maxTurns: 1, systemPrompt: "You lead the work of this Thread through Fins, agents you start." })
  return `Your summary of this Thread so far:\n${summary.said}`
}

/** The lead's part: the brief it writes with `words` on its tool. */
async function brief(task: Task, words: Words, earlier: string, cwd: string): Promise<{ start: Start; spent: Turn }> {
  let start: Start | undefined
  const fields = words.mcp.fields
  const server = createSdkMcpServer({
    name: "mako",
    tools: [tool("agents_start", words.mcp.description, {
      brief: Brief.describe(fields?.brief ?? ""), name: z.string().describe(fields?.name ?? ""),
      touches: z.array(z.string()).optional().describe(fields?.touches ?? ""),
    }, async (input) => {
      start ??= Start.parse(input)
      return { content: [{ type: "text", text: "Started. End your turn: its report wakes you." }] }
    }, { alwaysLoad: true })],
  })
  const spent = await turn(`${earlier}\n\nThe person: ${task.asked}`, {
    cwd, tools: [], allowedTools: ["mcp__mako__agents_start"], mcpServers: { mako: server }, maxTurns: 3,
    systemPrompt: "You lead the work of this Thread through Fins, agents you start with agents_start. A Fin sees none of this conversation. Start the Fin the person asks for, then end your turn.",
  })
  if (!start) throw new Error(`${task.id}: no Fin was started`)
  return { start, spent }
}

/** What Mako adds beneath the brief, put together as `FinNotes.sharedFor` does. */
function shared(task: Task, start: Start): string {
  const { objective, packet, boundaries = [], doneWhen = [] } = start.brief
  const about = [objective, ...(packet?.decisions ?? []), ...(packet?.rejected ?? []), ...boundaries, ...doneWhen, ...(start.touches ?? [])].join("\n")
  return sharedBlock([...personLines(task.asked, about), ...siblingLines([...FINISHED, ...WORKING], about, start.touches), ...notesForBrief(NOTES, about)])
}

async function work(task: Task, start: Start, block: string, cwd: string): Promise<{ passed: boolean; graded: string; spent: Turn }> {
  const spent = await turn(briefText(start.brief, start.name, undefined, undefined, block), {
    cwd, tools: ["Read", "Edit", "Write", "Glob", "Grep"], allowedTools: ["Read(./**)", "Edit(./**)", "Glob", "Grep"], permissionMode: "dontAsk", maxTurns: 30,
    systemPrompt: `You are a coding agent. The project is ${cwd}. You have file tools and no shell: say what you couldn't run. Your last message is your report.`,
  })
  const graded: string[] = []
  const kept = (text: string) => (graded.push(text), text)
  const project: Project = {
    read: async (path) => {
      const names = await readdir(join(cwd, path), { recursive: true }).catch(() => undefined)
      const texts = await Promise.all((names?.map((name) => join(path, name)) ?? [path]).map((file) => readFile(join(cwd, file), "utf8").catch(() => "")))
      return kept(texts.join("\n"))
    },
    // The model wrote this code: it may read its project and nothing else.
    call: async (path, expression) => kept((await run(process.execPath, ["--permission", `--allow-fs-read=${cwd}`, "--input-type=module", "-e", `const m = await import(${JSON.stringify(pathToFileURL(join(cwd, path)).href)}); console.log(JSON.stringify(${expression}))`], { cwd, env: {}, timeout: 10_000 }).catch(() => ({ stdout: "" }))).stdout.trim()),
  }
  const passed = await task.passed(project)
  return { passed, graded: graded.join("\n---\n"), spent }
}

interface Row { task: string; memory: string; words: string; block: boolean; passed: boolean; graded: string; brief: string; added: number; lead: Turn; fin: Turn }

const Words = z.object({ verb: z.string(), mcp: z.object({ description: z.string(), fields: z.record(z.string(), z.string()).optional() }) })
type Words = z.infer<typeof Words>
const Tools = z.object({ AGENT_TOOLS: z.array(Words) }).transform(({ AGENT_TOOLS: tools }) => tools.find((each) => each.verb === "start")!)
const WORDS = [
  ["before", Tools.parse(await import(pathToFileURL(resolve(baseline, "packages/host/src/contracts/agent-tools.ts")).href))],
  ["after", Tools.parse({ AGENT_TOOLS })],
] as const

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-eval-briefs-")))
const seed = join(root, "seed")
for (const [path, text] of Object.entries(FILES)) {
  await mkdir(dirname(join(seed, path)), { recursive: true })
  await writeFile(join(seed, path), text)
}
const rows: Row[] = []
const errors: string[] = []
const jobs = TASKS.filter((task) => !only || only.includes(task.id)).flatMap((task) => memories.flatMap((memory) => Array.from({ length: samples }, () => async () => {
  // One memory for both words, so that what a summary dropped is the same for each.
  const earlier = await remembered(memory, root)
  await Promise.all(WORDS.map(async ([words, definition]) => {
    // Each in a folder of its own, as a lead and its Fins have worktrees: one that holds another's copy confuses both.
    const folder = join(root, randomUUID().slice(0, 8), "acme-app")
    await mkdir(folder, { recursive: true })
    const { start, spent } = await brief(task, definition, earlier, folder)
    const added = shared(task, start)
    // One brief, done twice: what Mako adds is all that differs.
    await Promise.all([false, true].map(async (block) => {
      const cwd = join(root, randomUUID().slice(0, 8), "acme-app")
      await cp(seed, cwd, { recursive: true })
      const done = await work(task, start, block ? added : "", cwd)
      rows.push({ task: task.id, memory, words, block, passed: done.passed, graded: done.graded, brief: JSON.stringify(start), added: block ? added.length : 0, lead: spent, fin: done.spent })
    }))
  }))
})))
try {
  // Four jobs at once, sixteen Fins at most: each is a process of a few hundred megabytes.
  await mapLimit(jobs, 4, async (job) => {
    try {
      await job()
    } catch (error) {
      errors.push(errorMessage({ error }))
    }
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

const ARMS = [["before", false], ["before", true], ["after", false], ["after", true]] as const
const mean = (values: readonly number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length))
for (const memory of memories) {
  const ran = ARMS.map(([words, block]) => rows.filter((row) => row.memory === memory && row.words === words && row.block === block))
  const line = (label: string, cell: (arm: readonly Row[]) => string | number) => console.log(`| ${label} | ${ran.map(cell).join(" | ")} |`)
  const passes = (arm: readonly Row[]) => `${arm.filter((row) => row.passed).length}/${arm.length}`
  console.log(`\n| the lead's conversation: ${memory} | ${ARMS.map(([words, block]) => `${words}${block ? " + block" : ""}`).join(" | ")} |\n| --- | --- | --- | --- | --- |`)
  for (const { id } of TASKS) if (rows.some((row) => row.task === id)) line(id, (arm) => passes(arm.filter((row) => row.task === id)))
  line("all", passes)
  line("Fin input tokens, mean", (arm) => mean(arm.map((row) => row.fin.input)))
  line("Fin output tokens, mean", (arm) => mean(arm.map((row) => row.fin.output)))
  line("Fin steps, mean", (arm) => mean(arm.map((row) => row.fin.steps)))
  line("brief characters, mean", (arm) => mean(arm.map((row) => row.brief.length)))
  line("block characters, mean", (arm) => mean(arm.map((row) => row.added)))
  line("lead output tokens, mean", (arm) => mean(arm.map((row) => row.lead.output)))
}
console.log(`spent: $${(rows.reduce((sum, row) => sum + row.fin.dollars + row.lead.dollars / 2, 0)).toFixed(2)}`)
for (const error of errors) console.log(`error: ${error}`)
const out = option("--out")
if (out) await writeFile(out, JSON.stringify(rows, null, 2))
process.exitCode = errors.length ? 1 : 0
