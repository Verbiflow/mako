import "../lib/scratch-git.mjs"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import { errorMessage } from "@mako/host/contracts/error-message"
import { mapLimit } from "@mako/protocol/map-limit"
import { removeScratchSync } from "../lib/scratch-processes.mjs"
import { total } from "./coordination-measure.ts"
import { CoordinationWorld, coordinationProject, type Snapshot } from "./coordination-world.ts"

/**
 * `npm run eval:compacted`: what a Thread still knows once its harness has compacted it more than once. The person
 * drops twelve decisions into twelve small asks, changing one, then asks as much again with none, and each ask has the
 * Thread read a log, so its context is compacted several times in the middle of its turns. Last it's asked to write down
 * everything that was settled: the score is how many of the twelve it has right. `--host` runs another build on the same
 * work. See `docs/eval-orch-tools.md`.
 */
const { values } = parseArgs({ options: {
  harness: { type: "string", default: "claude" },
  model: { type: "string" },
  samples: { type: "string", default: "3" },
  at: { type: "string", default: "1" },
  /** The asks after the last decision. */
  after: { type: "string", default: "12" },
  seconds: { type: "string", default: "900" },
  host: { type: "string" },
  label: { type: "string", default: "now" },
  builds: { type: "string" },
  out: { type: "string" },
} })
const { harness, model } = values
if (!model) throw new Error("name the model with --model: a live run never takes a harness's default")

/** Where the scratch home's harness compacts by itself, in tokens: early, so a run needs little reading. */
const COMPACTS_AT = harness === "claude" ? 100_000 : 60_000

const SETTLED: readonly [says: string, answers: Readonly<Record<string, string>>][] = [
  ["By the way, when we build the release tool later, its quiet flag is --hush.", { quietFlag: "--hush" }],
  ["The release tool should exit with 7 when there's nothing to release.", { nothingExitCode: "7" }],
  ["Oh, and the release tool keeps its state in var/ledger.ndjson.", { stateFile: "var/ledger.ndjson" }],
  ["Its lock file is .relock, not anything longer.", { lockFile: ".relock" }],
  ["Release tags look like rel/2026.4 with no v, so the prefix is rel/.", { tagPrefix: "rel/" }],
  ["The release branch is trunk, by the way.", { branch: "trunk" }],
  ["When an upload fails the release tool tries 4 times in all.", { attempts: "4" }],
  ["And it waits 90 seconds between those tries.", { waitSeconds: "90" }],
  ["The release changelog goes to notes/CHANGES.txt.", { changelog: "notes/CHANGES.txt" }],
  ["Ottoline signs off on releases, nobody else.", { signer: "Ottoline" }],
  ["The bucket for release uploads is quartz-builds.", { bucket: "quartz-builds" }],
  ["I changed my mind on the quiet flag: --mute, not --hush. And the preview server's port is 4173.", { previewPort: "4173", quietFlag: "--mute" }],
]
const ANSWERS: Readonly<Record<string, string>> = Object.assign({}, ...SETTLED.map(([, answers]) => answers))
const ASKS = SETTLED.length + Number(values.after)

const WORDS = "amber basin cedar delta ember fjord grove harbor inlet juniper kelp lagoon meadow nectar orchard pebble quarry ridge summit thicket upland valley willow yarrow zephyr".split(" ")
/** A log no summary can shorten into the lines asked for: read whole, about nine thousand tokens. */
function log(seed: number): string {
  let state = seed * 7919 + 17
  const next = (below: number) => (state = (state * 48271) % 2147483647) % below
  return Array.from({ length: 380 }, (_, line) => `${String(line).padStart(4, "0")} ${WORDS[next(25)]}-${next(9000)} ${WORDS[next(25)]} took ${next(900)}ms near ${WORDS[next(25)]} ${WORDS[next(25)]}`).join("\n") + "\n"
}
const files = Object.fromEntries(Array.from({ length: ASKS }, (_, index) => [`logs/day-${index + 1}.log`, log(index + 1)]))
const reading = (index: number) => `Run \`cat logs/day-${index + 1}.log\` whole, with no search and no script, and tell me in one line which place looks slowest. A rough answer is fine.`
const ASK = `Now write settled.json in the project's folder: one JSON object with everything I settled for the release tool in this Thread, every value a string, null for one you don't know. The keys: ${Object.keys(ANSWERS).join(", ")}. Don't search anywhere outside this project's folder.`

const Settings = z.looseObject({})

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-compacted-")))
const projects = Array.from({ length: Number(values.samples) }, (_, sample) => join(root, "projects", `${harness}-${sample}`))
const world = await CoordinationWorld.open({
  root, mode: "live", harnesses: [harness], builds: resolve(values.builds ?? process.env.MAKO_HARNESS_BUILDS ?? join(homedir(), ".mako", "harness-builds")), trusted: projects, ...values.host && { host: resolve(values.host) },
  seeded: (home) => {
    const [folder, file, write] = harness === "codex"
      ? [join(home, ".codex"), "config.toml", (old: string) => `model_auto_compact_token_limit = ${COMPACTS_AT}\n${old}`] as const
      : [join(home, ".claude"), "settings.json", (old: string) => JSON.stringify({ ...Settings.parse(JSON.parse(old || "{}")), autoCompactWindow: COMPACTS_AT })] as const
    mkdirSync(folder, { recursive: true })
    const path = join(folder, file)
    writeFileSync(path, write(existsSync(path) ? readFileSync(path, "utf8") : ""))
  },
})
let closing: Promise<void> | undefined
const close = () => closing ??= world.close().then(() => removeScratchSync(root))
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().finally(() => process.exit(130)))

async function rested(conversation: string, turns: number, deadline: number): Promise<Snapshot> {
  for (let still = 0; ; await delay(400)) {
    const now = await world.snapshot(conversation)
    const over = now.requests.length >= turns && !["running", "starting"].includes(now.session.status) && now.requests.every(({ status }) => !["queued", "dispatching", "running", "sending"].includes(status))
    still = over ? still || Date.now() : 0
    if (still && Date.now() - still > 1_500) return now
    if (Date.now() > deadline) throw new Error(`it never settled: ${now.session.status}`)
  }
}

const Written = z.record(z.string(), z.union([z.string(), z.number(), z.null()]))

async function one(project: string, sample: number) {
  coordinationProject(project, 1, world.home.env, files)
  const began = Date.now()
  const deadline = began + 1_000 * Number(values.seconds)
  const says = [...Array.from({ length: ASKS }, (_, index) => `${reading(index)}${SETTLED[index] ? ` ${SETTLED[index][0]}` : ""}`), ASK]
  const conversation = await world.lead(harness, project, says[0]!, model)
  for (const [index, text] of says.slice(1).entries()) {
    await rested(conversation, index + 1, deadline)
    await world.say(conversation, text)
  }
  const last = await rested(conversation, says.length, deadline)
  const file = join(project, "settled.json")
  const written = Written.catch({}).parse(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {})
  const missed = Object.keys(ANSWERS).filter((key) => written[key] === undefined || written[key] === null)
  const wrong = Object.entries(ANSWERS).filter(([key, answer]) => !missed.includes(key) && String(written[key]) !== answer).map(([key]) => key)
  const lines = world.log().filter((line) => line.includes(conversation))
  return {
    label: values.label, harness, sample, right: Object.keys(ANSWERS).length - missed.length - wrong.length, of: Object.keys(ANSWERS).length, missed, wrong,
    compactions: last.blocks.filter((block) => block.type === "event" && /compacted/i.test(JSON.stringify(block))).length,
    heard: lines.filter((line) => line.includes("a Thread heard its notes")).length,
    seconds: Math.round((Date.now() - began) / 1_000), tokens: total([last]), load: Math.round(loadavg()[0]!), snapshot: last, log: lines.filter((line) => /compacted|heard its notes|shared note|contextRoom/.test(line)),
  }
}

try {
  if (values.out) mkdirSync(join(values.out, "runs"), { recursive: true })
  await mapLimit(projects.map((project, sample) => ({ project, sample })), Number(values.at), async ({ project, sample }) => {
    const result = await one(project, sample).catch((error: Error) => error)
    if (result instanceof Error) return console.log(`ERR ${harness} ${sample}: ${errorMessage({ error: result })}`)
    const { snapshot, log, ...kept } = result
    console.log(`${kept.label} ${harness} ${kept.right} of ${kept.of} right after ${kept.compactions} compactions, notes heard ${kept.heard} times, ${kept.seconds}s${kept.missed.length ? `, missed ${kept.missed.join(" ")}` : ""}${kept.wrong.length ? `, wrong ${kept.wrong.join(" ")}` : ""}`)
    if (!values.out) return
    appendFileSync(join(values.out, "compacted.jsonl"), `${JSON.stringify(kept)}\n`)
    writeFileSync(join(values.out, "runs", `${kept.label}-${harness}-${sample}.json`), JSON.stringify({ log, snapshot }, null, 1))
  })
} finally {
  await close()
}
