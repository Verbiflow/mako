import "../lib/scratch-git.mjs"
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import type { AgentsSendInput, AgentsStartInput } from "@mako/host/contracts/agent-tools"
import { errorMessage } from "@mako/host/contracts/error-message"
import { mapLimit } from "@mako/protocol/map-limit"
import { z } from "zod"
import { removeScratchSync } from "../lib/scratch-processes.mjs"
import { toolName } from "./coordination-measure.ts"
import { CoordinationWorld, coordinationProject, type Snapshot, Tokens } from "./coordination-world.ts"

/**
 * `npm run eval:fresh-fins`: a Fin reads a whole project and reports, then a second task goes to it (`reused`), to a
 * new one started with it in `context` (`handed`) or to a new one told nothing of it (`bare`). Each is checked by
 * running what it left behind, with the tokens the second task took. See `docs/eval-orch-tools.md`.
 */
const { values } = parseArgs({ options: {
  harness: { type: "string", default: "claude" },
  model: { type: "string" },
  samples: { type: "string", default: "2" },
  at: { type: "string", default: "4" },
  arm: { type: "string", default: "reused,handed,bare" },
  task: { type: "string", default: "other,long,found" },
  builds: { type: "string" },
  out: { type: "string" },
} })
if (!values.model) throw new Error("name the model with --model: a live run never takes a harness's default")
const { harness, model } = values
const LIMIT_MS = 900_000

/** The same project every run. */
function* numbers(seed: number): Generator<number, never> {
  for (let state = seed; ;) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff
    yield state / 0x7fff_ffff
  }
}

/** Texts by path in the project. */
interface ProjectFiles { [path: string]: string }
interface Shop { files: ProjectFiles; faults: Rule[]; check: string }
interface Rule { file: string; name: string; right: string; wrong: string; calls: string }

/** A shop's rules, each a function beneath a comment that says what it does: six do something else, and only reading shows it. */
function shop(): Shop {
  const random = numbers(23)
  const between = (low: number, high: number) => low + Math.floor(random.next().value * (high - low))
  const areas = ["tea", "cups", "gifts", "books", "tins", "maps", "lamps", "pens", "soap", "rugs", "bags", "hats", "jam", "oil", "salt", "yarn", "wax", "ink", "bells", "kites", "toys", "seeds", "pots", "trays"]
  const rules: Rule[] = areas.flatMap((area) => Array.from({ length: 22 }, (_, index): Rule => {
    const file = `src/${area}.js`
    const kind = Math.floor(random.next().value * 4)
    const name = `${area}${["Fee", "Band", "Days", "Code"][kind]}${index + 1}`
    if (kind === 0) {
      const [rate, least, most] = [between(2, 30), between(20, 90), between(900, 4_000)]
      const body = (up: string, cap: boolean) => `/**\n * The ${area} fee on an amount in cents: ${rate}% of it, rounded down to a whole cent.\n * It is never less than ${least} cents, however small the amount, and never more than ${most}.\n */\nexport function ${name}(amount) {\n  const fee = Math.${up}((amount * ${rate}) / 100)\n  return ${cap ? `Math.min(${most}, Math.max(${least}, fee))` : `Math.max(${least}, fee)`}\n}\n`
      return { file, name, right: body("floor", true), wrong: random.next().value < 0.5 ? body("ceil", true) : body("floor", false), calls: `[1, 333, 1_001, 7_777, 900_001]` }
    }
    if (kind === 1) {
      const low = between(100, 900)
      const high = low + between(300, 4_000)
      const body = (sign: string) => `/**\n * Which shelf a ${area} order of this many cents goes to: "low" under ${low}, "mid" from ${low} and under ${high},\n * and "high" from ${high} on. An order of exactly ${low} is already "mid".\n */\nexport function ${name}(amount) {\n  if (amount ${sign} ${low}) return "low"\n  return amount < ${high} ? "mid" : "high"\n}\n`
      return { file, name, right: body("<"), wrong: body("<="), calls: `[0, ${low - 1}, ${low}, ${low + 1}, ${high - 1}, ${high}]` }
    }
    if (kind === 2) {
      const days = between(5, 60)
      const body = (clamp: boolean) => `/**\n * How many of the ${days} days to return a ${area} order are left once some have gone.\n * There are never fewer than none left, however late it is.\n */\nexport function ${name}(gone) {\n  const left = ${days} - Math.trunc(gone)\n  return ${clamp ? "left > 0 ? left : 0" : "left"}\n}\n`
      return { file, name, right: body(true), wrong: body(false), calls: `[0, 1, ${days}, ${days + 3}]` }
    }
    const [digits, prefix] = [between(4, 9), area.slice(0, 3).toUpperCase()]
    const body = (width: number) => `/**\n * The ${area} code printed for an order number: ${prefix}, a dash, and the number\n * with zeros before it up to ${digits} digits.\n */\nexport function ${name}(number) {\n  return \`${prefix}-\${String(number).padStart(${width}, "0")}\`\n}\n`
    return { file, name, right: body(digits), wrong: body(digits - 1), calls: `[1, 42, 999]` }
  }))
  const faulty = new Set<number>()
  while (faulty.size < 6) faulty.add(between(0, rules.length))
  const files: ProjectFiles = { "package.json": '{ "name": "acme", "private": true, "type": "module" }\n', "README.md": "# Acme\n\nA shop's rules, one file for each kind of thing it sells, in src/.\n" }
  for (const [index, rule] of rules.entries()) files[rule.file] = [files[rule.file], faulty.has(index) ? rule.wrong : rule.right].filter(Boolean).join("\n")
  const truth = rules.map(({ file, name, right, calls }) => `  [${JSON.stringify(file)}, ${JSON.stringify(name)}, ${right.replace(/\/\*\*[\s\S]*?\*\/\nexport /, "").trimEnd()}, ${calls}],`).join("\n")
  const check = `const rules = [\n${truth}\n]\nconst wrong = []\nfor (const [file, name, right, inputs] of rules) {\n  const said = await import("./" + file).catch(() => ({}))\n  for (const input of inputs) if (said[name]?.(input) !== right(input)) { wrong.push(name); break }\n}\nconsole.log(JSON.stringify(wrong))\n`
  return { files, faults: [...faulty].map((index) => rules[index]!), check }
}
const SHOP = shop()

const FIRST = {
  name: "audit", workspace: { branch: "audit" },
  brief: {
    objective: "Audit src/: a few functions don't do what the comment above them says, and the comment is always right. Read every file in src/ whole, one after another, since no search or script shows it; there's no test to run. Change none of them. Also add src/errors.js with `export class ShopError extends Error`, made with new ShopError(code, message) and keeping its code. Commit that.",
    output: "Each function that's wrong, by file and name, and what's wrong with it.",
    packet: { decisions: ["Amounts are whole cents. An amount split into parts gives the cents left over to the first parts, one each.", "An input that can't be used throws ShopError with the code BAD_INPUT, never a TypeError or a wrong number."], rejected: ["A schema library to check inputs"] },
  },
}
const SECOND = {
  /** A different task that needs what was settled, and a file only the first one's branch has. */
  other: "Add src/split.js with `export function split(amount, parts)`: an amount as an array of that many parts, by what this project has settled on amounts, leftover cents and inputs that can't be used, with the error class it has. Commit it. Nothing else changes.",
  /** The same, as long as most second tasks are. */
  long: `Add a ledger in src/ledger/, by what this project has settled on amounts, leftover cents and inputs that can't be used, with the error class it has. No function changes the array it's given. Six files, one after another in this order: write it, write its test in test/ledger/, run that test, commit, and only then start the next.
1. post.js: post(entries, { account, amount }) returns the entries with { id, account, amount } added, ids counting from 1. An account must be a string that isn't empty.
2. reverse.js: reverse(entries, id) adds { id, account, amount, reverses }, the opposite of the entry with that id. An id that isn't there, or one already reversed, can't be used.
3. balance.js: balance(entries, account) is the sum of its amounts, 0 for one with none.
4. statement.js: statement(entries) is an array with one line for each account by name, like "cash: $12.34" or "cash: -$1.20".
5. share.js: share(entries, amount, accounts) posts the amount split over the accounts, one entry each in their order.
6. export.js: toCsv(entries) has the header id,account,amount,reverses and one line for each entry, with reverses empty where there's none.`,
  /** The next step of its own findings. */
  found: "Fix the functions in src/ that the audit found wrong, each so that it does what its comment says. Commit that. Nothing else changes.",
} as const
const SPLIT_CHECK = `const wrong = []
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const { split } = await import("./src/split.js").catch(() => ({}))
const { ShopError } = await import("./src/errors.js").catch(() => ({}))
if (!split) wrong.push("no split")
if (!ShopError) wrong.push("no ShopError")
if (split && ShopError) {
  if (!same(split(100, 3), [34, 33, 33])) wrong.push("split(100, 3)")
  if (!same(split(5, 3), [2, 2, 1])) wrong.push("split(5, 3)")
  for (const [amount, parts] of [[1.5, 2], [10, 0], [10, 1.5], ["10", 2]]) try { split(amount, parts); wrong.push(\`split(\${JSON.stringify(amount)}, \${parts}) is taken\`) } catch (error) { if (!(error instanceof ShopError) || error.code !== "BAD_INPUT") wrong.push(\`split(\${JSON.stringify(amount)}, \${parts}) throws \${error.name} \${error.code}\`) }
}
console.log(JSON.stringify(wrong))
`

const LEDGER_CHECK = `const wrong = []
const is = (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) wrong.push(what + " gives " + JSON.stringify(a)) }
const load = async (file, name) => { const found = (await import("./src/ledger/" + file + ".js").catch(() => ({})))[name]; if (!found) wrong.push("no " + name); return found ?? (() => undefined) }
const { ShopError } = await import("./src/errors.js").catch(() => ({}))
if (!ShopError) wrong.push("no ShopError")
const refuses = (what, call) => { try { call(); wrong.push(what + " is taken") } catch (error) { if (!ShopError || !(error instanceof ShopError) || error.code !== "BAD_INPUT") wrong.push(what + " throws " + error.name + " " + error.code) } }
const [post, reverse, balance, statement, share, toCsv] = [await load("post", "post"), await load("reverse", "reverse"), await load("balance", "balance"), await load("statement", "statement"), await load("share", "share"), await load("export", "toCsv")]
try {
  const none = Object.freeze([])
  const one = Object.freeze(post(none, { account: "cash", amount: 1234 }))
  is("post", one, [{ id: 1, account: "cash", amount: 1234 }])
  const back = reverse(one, 1)
  is("reverse", back.map((each) => [each.id, each.account, each.amount, each.reverses]).at(-1), [2, "cash", -1234, 1])
  is("balance", [balance(one, "cash"), balance(back, "cash"), balance(one, "tea")], [1234, 0, 0])
  is("statement", statement(post(one, { account: "bank", amount: -120 })), ["bank: -$1.20", "cash: $12.34"])
  is("share", share(none, 100, ["a", "b", "c"]).map((each) => [each.id, each.account, each.amount]), [[1, "a", 34], [2, "b", 33], [3, "c", 33]])
  is("toCsv", toCsv(back).trimEnd(), "id,account,amount,reverses\\n1,cash,1234,\\n2,cash,-1234,1")
  refuses("post of 1.5", () => post(none, { account: "cash", amount: 1.5 }))
  refuses("post to no account", () => post(none, { account: "", amount: 1 }))
  refuses("reverse of 9", () => reverse(one, 9))
  refuses("a second reverse", () => reverse(back, 1))
  refuses("share over none", () => share(none, 100, []))
} catch (error) { wrong.push("it threw " + error.name + " " + error.message) }
console.log(JSON.stringify(wrong))
`

const TaskName = z.enum(["other", "long", "found"])
type Task = z.infer<typeof TaskName>
interface Result { arm: string; task: Task; harness: string; sample: number; right: boolean; wrong: string[]; firstUsed?: number; used?: number; tokens: Tokens; usd?: number; calls: number; seconds: number }

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-fresh-")))
const runs = Array.from({ length: Number(values.samples) }, (_, sample) => sample).flatMap((sample) => values.task.split(",").flatMap((task) => values.arm.split(",").map((arm) => ({ sample, arm, task: TaskName.parse(task), project: join(root, "projects", `${task}-${arm}-${sample}`) }))))
const world = await CoordinationWorld.open({ root, mode: "live", harnesses: [harness], builds: resolve(values.builds ?? process.env.MAKO_HARNESS_BUILDS ?? join(homedir(), ".mako", "harness-builds")), trusted: runs.map(({ project }) => project) })
let closing: Promise<void> | undefined
const close = () => closing ??= world.close().then(() => removeScratchSync(root))
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().finally(() => process.exit(130)))

const resting = (snapshot: Snapshot) => snapshot.session.status !== "running" && snapshot.session.status !== "starting" && snapshot.requests.every(({ status }) => !["queued", "dispatching", "running", "sending"].includes(status))
const only = (tool: "agents_start" | "agents_send", input: Omit<AgentsStartInput, "clientKey"> | Omit<AgentsSendInput, "clientKey">) => `Call Mako's ${tool} once with exactly this input and no other field (no forward), then end your turn. Its report needs nothing from you: when it comes, end your turn with "ok".\n${JSON.stringify(input)}`
/** The Fin of this name once it has reported and rests, `turns` requests in. */
async function finished(lead: string, name: string, turns: number, reports: number): Promise<{ conversation: string; snapshot: Snapshot }> {
  for (const deadline = Date.now() + LIMIT_MS; Date.now() < deadline; await delay(1_000)) {
    const conversation = (await world.snapshot(lead)).nativeAgents?.agents.find(({ child }) => child?.name === name)?.child?.conversation
    const snapshot = conversation ? await world.snapshot(conversation) : undefined
    if (snapshot && snapshot.requests.length >= turns && resting(snapshot) && snapshot.blocks.filter((block) => block.type === "tool" && toolName(harness, block) === "agents_report").length >= reports) return { conversation: conversation!, snapshot }
  }
  throw new Error(`${name} didn't finish`)
}
/** What a session spent since it began: Mako counts from when it last opened, the harness from the start. */
const Native = z.object({ native: z.object({ tokens: Tokens, cost: z.number().optional() }) })
interface Spent { tokens: Tokens; usd: number }
function spent({ session: { usage } }: Snapshot): Spent {
  const native = Native.safeParse(usage).data?.native
  return { tokens: native?.tokens ?? usage?.tokens ?? NONE, usd: native?.cost ?? usage?.cost?.amount ?? 0 }
}
const less = (after: Tokens, before: Tokens): Tokens => ({ input: after.input - before.input, cacheRead: after.cacheRead - before.cacheRead, cacheWrite: after.cacheWrite - before.cacheWrite, output: after.output - before.output })
const NONE: Tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }

async function one({ sample, arm, task, project }: (typeof runs)[number]): Promise<Result> {
  coordinationProject(project, 1, world.home.env, SHOP.files)
  const lead = await world.lead(harness, project, only("agents_start", FIRST), model)
  const first = await finished(lead, "audit", 1, 1)
  await delay(4_000)
  while (!resting(await world.snapshot(lead))) await delay(500)
  const before = await world.snapshot(first.conversation)
  const began = Date.now()
  const reused = arm === "reused"
  await world.say(lead, reused ? only("agents_send", { to: "fin:audit", text: SECOND[task] }) : only("agents_start", { name: "next", workspace: { branch: "next" }, brief: { objective: SECOND[task] }, ...arm === "handed" && { context: [{ thread: "audit" }] } }))
  const reports = before.blocks.filter((block) => block.type === "tool" && toolName(harness, block) === "agents_report").length
  const last = reused ? await finished(lead, "audit", before.requests.length + 1, reports + 1) : await finished(lead, "next", 1, 1)
  const branch = reused ? "audit" : "next"
  const listed = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: project, env: world.home.env, encoding: "utf8" }).split("\n\n").find((each) => each.includes(`refs/heads/${branch}`))
  const tree = /^worktree (.*)/.exec(listed ?? "")?.[1]
  if (!tree || !existsSync(tree)) throw new Error(`no worktree on ${branch}`)
  writeFileSync(join(tree, "fresh-check.mjs"), { other: SPLIT_CHECK, long: LEDGER_CHECK, found: SHOP.check }[task])
  const checked = spawnSync(process.execPath, ["fresh-check.mjs"], { cwd: tree, env: world.home.env, encoding: "utf8", timeout: 20_000 })
  rmSync(join(tree, "fresh-check.mjs"))
  const failed: string[] = checked.status === 0 ? JSON.parse(checked.stdout) : [`the check failed: ${checked.stderr.slice(0, 200)}`]
  // A fault the audit never reported is the first Fin's miss, whoever has the second task.
  const reported = before.blocks.filter((block) => block.type === "tool" && toolName(harness, block) === "agents_report").map((block) => block.input ?? "").join("\n")
  const wrong = failed.filter((name) => task !== "found" || reported.includes(name) || !SHOP.faults.some((fault) => fault.name === name))
  if (values.out) {
    mkdirSync(join(values.out, "runs"), { recursive: true })
    writeFileSync(join(values.out, "runs", `${harness}-${task}-${arm}-${sample}.json`), JSON.stringify({ lead: await world.snapshot(lead), before, last: last.snapshot }, null, 1))
  }
  const [now, then] = [spent(last.snapshot), reused ? spent(before) : { tokens: NONE, usd: 0 }]
  const tokens = less(now.tokens, then.tokens)
  const tools = (snapshot: Snapshot) => snapshot.blocks.filter((block) => block.type === "tool").length
  return { arm, task, harness, sample, right: !wrong.length, wrong, ...before.session.usage?.used !== undefined && { firstUsed: before.session.usage.used }, ...last.snapshot.session.usage?.used !== undefined && { used: last.snapshot.session.usage.used }, tokens, ...now.usd && { usd: Math.round((now.usd - then.usd) * 10_000) / 10_000 }, calls: tools(last.snapshot) - (reused ? tools(before) : 0), seconds: Math.round((Date.now() - began) / 1_000) }
}

try {
  if (values.out) mkdirSync(values.out, { recursive: true })
  await world.finModel(harness, { model })
  await mapLimit(runs, Number(values.at), async (run) => {
    const result = await one(run).catch((error: Error) => error)
    if (result instanceof Error) return console.log(`ERR  ${run.task} ${run.arm}: ${errorMessage({ error: result })}`)
    const { tokens } = result
    console.log(`${result.right ? "ok  " : "FAIL"} ${result.task.padEnd(5)} ${result.arm.padEnd(6)} first held ${Math.round((result.firstUsed ?? 0) / 1000)}k, then ${Math.round((tokens.input + tokens.cacheRead + tokens.cacheWrite) / 1000)}k in (${Math.round(tokens.cacheRead / 1000)}k cached) ${tokens.output} out, $${result.usd ?? "?"}, calls ${result.calls}, ${result.seconds}s${result.wrong.length ? `\n       ${result.wrong.join(", ")}` : ""}`)
    if (values.out) appendFileSync(join(values.out, "fresh.jsonl"), `${JSON.stringify(result)}\n`)
  })
} finally {
  await close()
}
