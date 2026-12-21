import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { COORDINATION_CASES } from "./coordination-cases.ts"

/**
 * `npm run eval:coordination:compare -- <run>[,<run>…] [--against <run>[,<run>…]]`: a table of `eval:coordination` runs,
 * scenario by pair, and what got slower or less reliable than an earlier set. It exits with 1 when something did.
 */
const Counts = z.object({ input: z.number(), cacheRead: z.number(), cacheWrite: z.number(), output: z.number() })
const Row = z.object({
  case: z.string(), lead: z.string(), fin: z.string(), mode: z.string(), ok: z.boolean(), load: z.number(),
  toFirstMs: z.number().optional(), toActedMs: z.number().optional(), sendToFinMs: z.number().optional(), wakes: z.number(), leadSteps: z.number(),
  usd: z.number().optional(), tokens: z.object({ lead: Counts, fins: Counts }).optional(),
}).loose()
type Row = z.infer<typeof Row>

const { values, positionals } = parseArgs({ allowPositionals: true, options: { against: { type: "string" } } })
const read = (folders: string): Row[] => folders.split(",").flatMap((folder) => readFileSync(join(folder, "coordination.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => Row.parse(JSON.parse(line))))

const median = (numbers: readonly number[]): number | undefined => numbers.toSorted((a, b) => a - b)[Math.floor((numbers.length - 1) / 2)]
const has = (value: number | undefined): value is number => value !== undefined
/** What the scenario waits for: the lead acting on the report or, for a correction, the Fin acting on it. */
const reaction = (row: Row) => row.toActedMs ?? row.sendToFinMs ?? row.toFirstMs
const sum = ({ input, cacheRead, cacheWrite, output }: z.infer<typeof Counts>) => input + cacheRead + cacheWrite + output
const tokens = (row: Row) => row.tokens && sum(row.tokens.lead) + sum(row.tokens.fins)

interface Cell { runs: number; passed: number; ms?: number; tokens?: number; steps?: number }
function cells(rows: readonly Row[]): Map<string, Cell> {
  const groups = Map.groupBy(rows, (row) => `${row.lead}>${row.fin} ${row.case}`)
  return new Map([...groups].map(([key, group]) => {
    const passed = group.filter(({ ok }) => ok)
    return [key, { runs: group.length, passed: passed.length, ms: median(passed.map(reaction).filter(has)), tokens: median(passed.map(tokens).filter(has)), steps: median(passed.map(({ leadSteps }) => leadSteps)) }]
  }))
}

function shown(cell: Cell | undefined): string {
  if (!cell) return "not run"
  const parts = [`${cell.passed}/${cell.runs}`]
  if (has(cell.ms)) parts.push(`${(cell.ms / 1000).toFixed(1)} s`)
  if (cell.tokens) parts.push(`${Math.round(cell.tokens / 1000)}k`)
  return parts.join(", ")
}

const [folders] = positionals
if (!folders) throw new Error("name the folder an eval:coordination run wrote with --out")
const rows = read(folders)
const now = cells(rows)
const pairs = [...new Set(rows.map(({ lead, fin }) => `${lead}>${fin}`))]
const ids = COORDINATION_CASES.map(({ id }) => id)
console.log(`| Lead > Fin | ${ids.join(" | ")} |`)
console.log(`| ${["---", ...ids.map(() => "---")].join(" | ")} |`)
for (const pair of pairs) console.log(`| ${pair} | ${ids.map((id) => shown(now.get(`${pair} ${id}`))).join(" | ")} |`)
const loads = rows.map(({ load }) => load)
const usd = rows.reduce((spent, row) => spent + (row.usd ?? 0), 0)
console.log(`\nEach cell: runs that passed, the median time to act on the news, and the median tokens of the whole run. ${rows.length} runs; load ${Math.min(...loads).toFixed(0)} to ${Math.max(...loads).toFixed(0)}${usd ? `; $${usd.toFixed(2)} where a harness reports a price` : ""}.`)

if (values.against) {
  const worse: string[] = []
  for (const [key, before] of cells(read(values.against))) {
    const after = now.get(key)
    if (!after) continue
    if (after.passed / after.runs < before.passed / before.runs) worse.push(`${key}: ${after.passed} of ${after.runs} passed, ${before.passed} of ${before.runs} before`)
    // A busy computer moves a run by a second or so: only half as long again, and two seconds more, is said.
    if (has(after.ms) && has(before.ms) && after.ms > before.ms * 1.5 && after.ms - before.ms > 2_000) worse.push(`${key}: acts after ${(after.ms / 1000).toFixed(1)} s, ${(before.ms / 1000).toFixed(1)} s before`)
    if (has(after.steps) && has(before.steps) && after.steps > before.steps) worse.push(`${key}: ${after.steps} model steps for the lead, ${before.steps} before`)
  }
  console.log(worse.length ? `\nWorse than before:\n${worse.map((each) => `- ${each}`).join("\n")}` : "\nNothing got slower, longer or less reliable.")
  if (worse.length) process.exitCode = 1
}
