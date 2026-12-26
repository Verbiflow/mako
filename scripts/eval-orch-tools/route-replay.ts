import "../lib/harness-launch-guard.mjs"
import { spawn } from "node:child_process"
import { appendFile, mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { ROUTER_INSTRUCTIONS, RouteVerdictSchema, routePrompt, type RouteApex } from "@mako/host/contracts/routing"

// The router's prompt, replayed on recorded tasks (`cases-route.ndjson`): each case's task and Apexes, as the host
// sends them (`routePrompt`), to a small model through the person's own Claude Code sign-in (`claude -p`), graded on
// the level and the Apex. Two samples, a third when they disagree. By hand, never in CI:
//
//   npx tsx scripts/eval-orch-tools/route-replay.ts [--model claude-haiku-5-5] [--case <ids>] [--out <dir>]
/** One answer from `claude -p`, the prompt on its stdin. */
function ask(prompt: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn("claude", ["-p", "--model", model], { stdio: ["pipe", "pipe", "pipe"] })
    let text = ""
    const timer = setTimeout(() => child.kill(), 120_000)
    child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()))
    child.once("error", fail)
    child.once("exit", (code) => {
      clearTimeout(timer)
      if (code === 0) done(text)
      else fail(new Error(`claude -p exited ${code}`))
    })
    child.stdin.end(prompt)
  })
}
const args = process.argv.slice(2)
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const model = option("--model") ?? "claude-haiku-5-5"
const only = new Set((option("--case") ?? "").split(",").filter(Boolean))
const out = option("--out")

const Level = z.enum(["clear", "likely", "unsure", "none"])
const RouteCase = z.object({
  id: z.string(),
  task: z.string(),
  folder: z.string().optional(),
  apexes: z.array(z.object({ handle: z.string(), name: z.string(), description: z.string().optional(), folder: z.string().optional(), working: z.boolean(), recent: z.array(z.string()) })),
  expect: z.object({ level: z.union([Level, z.array(Level)]), to: z.union([z.string(), z.array(z.string()), z.null()]) }),
})
type RouteCase = z.infer<typeof RouteCase>

const cases = (await readFile(join(import.meta.dirname, "cases-route.ndjson"), "utf8")).split("\n").filter(Boolean).map((line) => RouteCase.parse(JSON.parse(line))).filter((each) => !only.size || only.has(each.id))

/** One answer, as the host would read it after its guards: a folder that doesn't match leaves no Apex to ask. */
async function sample(routeCase: RouteCase): Promise<{ level: string; to: string | null; why: string }> {
  const apexes: RouteApex[] = routeCase.apexes.filter((apex) => !routeCase.folder || !apex.folder || apex.folder === routeCase.folder)
  if (!apexes.length) return { level: "none", to: null, why: "no Apex in this folder (the host's guard; no call)" }
  const prompt = `${ROUTER_INSTRUCTIONS}\n\nReturn only the JSON object.\n\n${routePrompt({ task: routeCase.task, source: "composer", ...(routeCase.folder && { folder: routeCase.folder }), apexes })}`
  const stdout = await ask(prompt)
  const json = /\{[\s\S]*\}/.exec(String(stdout))?.[0]
  const verdict = json ? RouteVerdictSchema.safeParse(JSON.parse(json)).data : undefined
  if (!verdict) return { level: "unsure", to: null, why: `not in the shape asked: ${String(stdout).slice(0, 80)}` }
  const offered = verdict.to && apexes.some((apex) => apex.handle === verdict.to)
  return { level: offered || verdict.level === "unsure" || verdict.level === "none" ? verdict.level : "none", to: offered ? verdict.to : null, why: verdict.why }
}

function passes(routeCase: RouteCase, answer: { level: string; to: string | null }): boolean {
  const levels: string[] = [routeCase.expect.level].flat()
  const tos: (string | null)[] = routeCase.expect.to === null ? [null] : [routeCase.expect.to].flat()
  return levels.includes(answer.level) && (answer.level === "unsure" || answer.level === "none" ? true : tos.includes(answer.to))
}

let passed = 0
for (const routeCase of cases) {
  const answers: { level: string; to: string | null; why: string }[] = []
  const results: boolean[] = []
  while (results.length < 2 || (results.length === 2 && results[0] !== results[1])) {
    const answer = await sample(routeCase).catch((error: Error) => ({ level: "error", to: null, why: error.message.slice(0, 120) }))
    answers.push(answer)
    results.push(passes(routeCase, answer))
  }
  const pass = results.filter(Boolean).length > results.length / 2
  if (pass) passed += 1
  console.log(`${routeCase.id}: ${results.map((each) => (each ? "pass" : "fail")).join(" ")} · ${answers.map((each) => `${each.level}${each.to ? ` ${each.to}` : ""}`).join(" | ")}`)
  if (out) {
    await mkdir(out, { recursive: true })
    await appendFile(join(out, "route-results.jsonl"), `${JSON.stringify({ id: routeCase.id, model, results, answers })}\n`)
  }
}
console.log(`route replay on ${model}: ${passed}/${cases.length} cases pass`)
