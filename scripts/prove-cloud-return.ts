import "./lib/scratch-git.mjs"
// Whether each harness opens a session again on the device it left, after a machine that holds the device's folder at
// another path ran it: a Windows folder, or one outside a Mac's home (`cloudRootOf`). The real harness, through Mako's
// own live driver, in two sealed homes against the scripted model (no account; nothing leaves this computer).
//
// The device records a session in its folder and sends its records, as a move does. The machine takes them, goes on in
// its own folder and sends them back. The device takes them, files the session under its own folder (`resume.refile`),
// and goes on. The model must hear every turn before, be told the device's folder and have its command run there, and
// the device's list of sessions must name one session, in the device's folder.
//
// Cursor's model has no stand-in: `test-cursor-relocate.ts` moves an agent of its store there and back.
//
// It runs the built host, so build that first (`npx tsgo -b packages/host`).
//
//   MAKO_HARNESS_BUILDS=<Mako's own copies> npx tsx --tsconfig tsconfig.app.json scripts/prove-cloud-return.ts [<harness>...]
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { z } from "zod"
import { defaultCatalog } from "@mako/sessions"
import { MOVE_RECORD_BASE, moveFolder, type RecordsLink } from "@mako/sessions/record-sync"
import { Opened, Resumed, turn } from "./fixtures/harness-turn.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"

const HARNESSES = ["claude", "codex", "opencode", "grok", "devin", "antigravity"]
/** The one move both sides name, as the cloud's Thread is one remote for both. */
const MOVE = "a".repeat(64)

const Told = z.object({ prompt: z.string(), command: z.string(), answer: z.string(), resume: Opened.optional() })
const Given = z.object({
  sandbox: z.object({ root: z.string(), home: z.string(), project: z.string(), env: z.record(z.string(), z.string()) }),
  ask: Told.optional(),
  session: Opened.optional(),
})
type Given = z.infer<typeof Given>
/** What the device lists of the session: where, and the folder it says it's in. */
const Taken = z.object({ kind: z.string(), reason: z.string().optional(), path: z.string(), listed: z.array(z.object({ path: z.string(), cwd: z.string().optional() })) })

const link: RecordsLink = { id: MOVE, base: MOVE_RECORD_BASE, authorization: "local" }
const recordsOf = (home: string) => join(home, ".mako", "records")

/** Each step in a process of its own, as two devices are: nothing a harness or Mako holds in memory crosses. */
const [step = "", harness = "", given = ""] = process.argv.slice(2)
if (step.startsWith("--")) {
  const { sandbox: { root, home, project, env }, ask, session } = Given.parse(JSON.parse(readFileSync(given, "utf8")))
  const answer = (value: z.infer<typeof Resumed> | z.infer<typeof Taken> | { sent: number }) => {
    writeFileSync(`${given}.out`, JSON.stringify(value))
    process.exit(0)
  }
  if (step === "--turn") answer(await turn(harness, { root, home, project, env, scrub: (text) => text }, project, ask!))
  const catalog = defaultCatalog({ recordsPath: recordsOf(home), userRoot: join(home, ".mako") })
  await catalog.scan()
  if (step === "--send") {
    const path = catalog.list().find((ref) => ref.harness === harness && ref.nativeId === session!.nativeId)?.path
    if (!path) throw new Error("the session isn't listed where it ran")
    answer({ sent: (await catalog.sendRecords(link, [path])).length })
  }
  const [received] = await catalog.receiveRecords(link, [{ harness, nativeId: session!.nativeId }])
  const { restored } = received!
  let path = "path" in restored ? restored.path : ""
  const resume = sealedDrivers().get(harness)?.resume
  if (path && step === "--return" && resume?.kind === "native") path = await resume.refile?.({ nativeId: session!.nativeId, path, cwd: project }) ?? path
  await catalog.scan()
  const listed = catalog.list().filter((ref) => ref.harness === harness && ref.nativeId === session!.nativeId).map((ref) => ({ path: ref.path, cwd: ref.cwd }))
  answer({ kind: restored.kind, ...restored.kind === "refused" && { reason: restored.reason }, path, listed })
}

const run = promisify(execFile)
const bare = (path: string) => path.replace(/^\/private/, "")

async function prove(harness: string): Promise<{ ok: boolean; says: string }> {
  if (!sealedDrivers().get(harness)?.available(process.cwd())) return { ok: true, says: "skipped, not installed" }
  let result = { ok: false, says: "did not finish" }
  await sandboxed("mako-return-device", harness, (device) => sandboxed("mako-return-machine", harness, async (machine) => {
    const says = (text: string) => machine.scrub(device.scrub(text))
    const call = async (kind: string, { root, home, env }: Sandbox, project: string, more: Omit<Given, "sandbox">): Promise<string> => {
      const file = join(root, `${kind.slice(2)}-${randomUUID().slice(0, 8)}.json`)
      writeFileSync(file, JSON.stringify({ sandbox: { root, home, project, env }, ...more }))
      // A turn's child keeps its own environment: the driver runs the harness on the sandbox's alone. Mako's list reads the home it runs in.
      await run(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), kind, harness, file], { timeout: 100_000, maxBuffer: 50_000_000, ...kind !== "--turn" && { env: { ...env, PATH: process.env.PATH } } })
      return readFileSync(`${file}.out`, "utf8")
    }
    const ask = async (at: Sandbox, project: string, more: z.infer<typeof Told>) => Resumed.parse(JSON.parse(await call("--turn", at, project, { ask: more })))
    const hand = (from: Sandbox, to: Sandbox) => {
      rmSync(moveFolder(recordsOf(to.home), MOVE), { recursive: true, force: true })
      cpSync(moveFolder(recordsOf(from.home), MOVE), moveFolder(recordsOf(to.home), MOVE), { recursive: true })
    }
    const here = join(device.root, "volume", "app"), there = join(machine.root, "repos", "acme", "app")
    for (const folder of [here, there]) {
      mkdirSync(join(folder, ".git"), { recursive: true })
      mkdirSync(join(folder, "src"))
      writeFileSync(join(folder, "src", "note.md"), "a note\n")
    }
    const first = await ask(device, here, { prompt: "Remember WORD-HERON.", command: `cat ${join(here, "src", "note.md")}`, answer: "Noted SAID-AMBER." })
    if (first.heard.length < 2 || !first.nativeId) throw new Error(`recorded nothing to move: ${first.error ?? first.stop ?? "no turn"}`)
    await call("--send", device, here, { session: first })
    hand(device, machine)
    const arrived = Taken.parse(JSON.parse(await call("--arrive", machine, there, { session: first })))
    if (!arrived.path) throw new Error(`the machine couldn't take it: ${arrived.kind} ${arrived.reason ?? ""}`)
    const second = await ask(machine, there, { prompt: "Remember WORD-FALCON too.", command: `cat ${join(there, "src", "note.md")}`, answer: "Noted SAID-COBALT.", resume: { nativeId: first.nativeId, nativePath: arrived.path } })
    if (second.heard.length < 2) throw new Error(`the machine didn't go on with it: ${second.error ?? second.stop ?? "no turn"}`)
    await call("--send", machine, there, { session: first })
    hand(machine, device)
    const back = Taken.parse(JSON.parse(await call("--return", device, here, { session: first })))
    if (!back.path) throw new Error(`the device couldn't take it back: ${back.kind} ${back.reason ?? ""}`)
    const third = await ask(device, here, { prompt: "Which words did I ask you to remember, and where are you?", command: "pwd", answer: "Heron and falcon.", resume: { nativeId: first.nativeId, nativePath: back.path } })
    if (process.env.EVIDENCE) writeFileSync(join(process.env.EVIDENCE, `${harness}.json`), says(JSON.stringify({ first, arrived, second, back, third }, null, 1)))
    const [asked = "", answered = ""] = third.heard
    const checks = {
      "same session": second.nativeId === first.nativeId && third.nativeId === first.nativeId,
      "heard the turns before": ["WORD-HERON", "SAID-AMBER", "WORD-FALCON", "SAID-COBALT"].every((word) => asked.includes(word)),
      "told the device's folder": asked.includes(bare(here)),
      "ran its command there": answered.split(bare(here)).length > asked.split(bare(here)).length,
      "listed once": back.listed.length === 1,
    }
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)
    const named = back.listed.map(({ cwd }) => cwd && bare(cwd) === bare(here) ? "the device's folder" : cwd && bare(cwd) === bare(there) ? "the machine's folder" : says(cwd ?? "no folder"))
    result = { ok: !failed.length, says: `${failed.length ? `NOT ${failed.join(", ")}${third.error ? ` (${says(third.error)})` : ""}` : "goes on where it left with every turn"}; listed under ${named.join(" and ")} at ${back.listed.map(({ path }) => says(path)).join(" and ")}; its next request names the machine's folder ${asked.split(bare(there)).length - 1} times` }
  }))
  return result
}

const named = process.argv.slice(2)
const results = await Promise.all((named.length ? named : HARNESSES).map(async (harness) => {
  const result = await prove(harness).catch((error: Error) => ({ ok: false, says: `FAILED ${error.message.slice(0, 1500)}` }))
  console.log(`${result.ok ? "PASS" : "FAIL"} ${harness}: ${result.says}`)
  return result
}))
process.exit(results.every(({ ok }) => ok) ? 0 : 1)
