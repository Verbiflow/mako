import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"
import { brotliDecompressSync } from "node:zlib"
import { z } from "zod"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { buildTarget, PinnedArtifactSchema } from "@mako/host/contracts/harness-builds"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { nodePlatform } from "@mako/host/base/platform"
import { assertSealed, type Sandbox } from "./harness-sandbox.ts"
import { harnessNamed, run, type Harness } from "./native-harnesses.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * Whether the person's own, older build of a harness still works after Mako's newer copy ran in the same home, as it
 * does on a Mac where both read `~/.codex`, `~/.grok`, OpenCode's database or Devin's data folder: a newer build may
 * migrate a store its older build then can't read (docs/pinned-harness-builds.md, "Auth and updates").
 *
 * Both builds are fetched as Mako fetches its own (each harness's `updates.pinned.artifact`) into the run's folder. In
 * one home of its own, against the scripted model: the older build runs a turn (A); the newer runs one (B) and resumes
 * A; then the older build starts a new session, resumes A, resumes B and lists its sessions. Each step is PASS or
 * FAIL. No account, credential or network but the two downloads is used; the folder is removed after (`KEEP=1`).
 *
 *   tsx --tsconfig tsconfig.app.json scripts/measure-shared-home.ts <harness> <older version> <newer version>
 *
 * `OLDER_DIR`/`NEWER_DIR` name folders already holding a build under its command name, instead of fetching.
 * `OLDER_ARTIFACT` is the older build's manifest entry (`PinnedArtifact` JSON): the daily bump passes the build it
 * replaces, whose vendor may have withdrawn it (Devin), so it's fetched from Mako's kept copy and checked by its sha256.
 */

const [harness = "", olderVersion = "", newerVersion = ""] = process.argv.slice(2)
if (!harness || !olderVersion || !newerVersion) throw new Error("usage: measure-shared-home.ts <harness> <older version> <newer version>")
const COMMANDS = ["claude", "codex", "opencode", "grok", "devin"] as const
const command = COMMANDS.find((name) => name === harness)
if (!command) {
  // The bump runs it for every harness it moves: one with no scripted model here says so, and passes nothing.
  console.error(`${harness}: skipped; no scripted model drives it here (there is for ${COMMANDS.join(", ")})`)
  process.exit(0)
}
const executableName: string = command

const root = await realpath(await mkdtemp(join(tmpdir(), `mako-shared-home-${harness}-`)))
const exec = promisify(execFile)

/** The build of `version` under `<root>/<name>/<command>`, fetched and unpacked as Mako's own copy is. */
async function fetchBuild(name: string, version: string): Promise<string> {
  const given = process.env[`${name.toUpperCase()}_DIR`]
  if (given) return given
  const source = createHarnessHost(detachedHarnessContext(new NativeStores(false))).updateSources.get(harness)?.pinned
  if (!source) throw new Error(`${harness} declares no pinned builds`)
  const target = buildTarget(nodePlatform(), process.arch)
  if (!target) throw new Error(`no build target for ${process.platform}-${process.arch}`)
  const entry = process.env[`${name.toUpperCase()}_ARTIFACT`]
  const pinned = entry ? PinnedArtifactSchema.parse(JSON.parse(entry)) : undefined
  const artifact = pinned ?? await source.artifact(version, target, AbortSignal.timeout(15 * 60_000))
  if (!artifact) throw new Error(`${harness} ${version} has no build for ${target}`)
  if (artifact.archive !== "tar.gz") throw new Error(`${harness} ${version}'s build for ${target} is a ${artifact.archive}, which this unpacks no further`)
  const folder = join(root, name)
  await mkdir(join(folder, "unpacked"), { recursive: true })
  const archive = join(folder, "archive")
  let fetched = false
  for (const url of [artifact.url, ...pinned?.mirror ? [pinned.mirror] : []]) {
    const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) })
    if (!response.ok) continue
    const bytes = Buffer.from(await response.arrayBuffer())
    if (pinned && createHash("sha256").update(bytes).digest("hex") !== pinned.sha256) continue
    await writeFile(archive, bytes)
    fetched = true
    break
  }
  if (!fetched) throw new Error(`${harness} ${version}: no source served its build${pinned ? " with its pinned sha256" : ""}`)
  await exec("tar", ["-xf", archive, "-C", join(folder, "unpacked")])
  await rm(archive)
  const executable = join(folder, "unpacked", artifact.executable)
  if (artifact.brotli) await writeFile(executable, brotliDecompressSync(await readFile(join(folder, "unpacked", artifact.brotli))))
  await chmod(executable, 0o755)
  await symlink(executable, join(folder, executableName))
  return folder
}

const DevinSessionsSchema = z.array(z.object({ id: z.string() }))
/** Devin's print mode by the build first on PATH, which `native-harnesses.ts` doesn't take. */
const devinAt = (env: NodeJS.ProcessEnv) => join((env.PATH ?? "").split(delimiter)[0] ?? "", "devin")
const spec: Harness = harness !== "devin" ? harnessNamed(harness) : {
  async start(cwd, prompt, env) {
    // The session listed now and not before: its list orders by last activity in seconds, which a resume just before ties.
    const listed = async () => DevinSessionsSchema.parse(JSON.parse(await run(devinAt(env), ["list", "--format", "json"], cwd, env))).map((each) => each.id)
    const before = new Set(await listed())
    const out = await run(devinAt(env), ["-p", prompt, "--respect-workspace-trust", "false"], cwd, env)
    const id = (await listed()).find((each) => !before.has(each))
    if (!id) throw new Error("devin lists no new session after starting one")
    return { id, out }
  },
  resume: (cwd, id, prompt, env) => run(devinAt(env), ["-r", id, "-p", prompt, "--respect-workspace-trust", "false"], cwd, env),
}
/** Each build's own listing of its sessions, where it has one: a store it can't read fails here first. */
const LISTS = {
  opencode: (env: NodeJS.ProcessEnv, cwd: string) => run(env.OPENCODE_BIN_PATH!, ["session", "list", "--format", "json"], cwd, env),
  devin: (env: NodeJS.ProcessEnv, cwd: string) => run(devinAt(env), ["list", "--format", "json"], cwd, env),
}

const random = () => Math.random().toString(36).slice(2, 8).toUpperCase()
const words = new Map<string, string>()
const model = await (harness === "devin" ? scriptedWindsurf : scriptedModel)({
  answers: SCRIPTED_GETS,
  aside: "Title",
  reply: (heard) => {
    if (heard.includes("CHECK-RECALL")) {
      const found = [...words.entries()].filter(([, word]) => heard.includes(word)).map(([session]) => session)
      return { text: `RECALLED ${found.join(",") || "nothing"}` }
    }
    return { text: "OK, noted." }
  },
})

const INHERITED = /^(ANTHROPIC_|CLAUDE|CODEX_|OPENAI_|XAI_|GROK_|OPENCODE_|DEVIN_|WINDSURF_|CURSOR_|MAKO_|npm_)/
const home = join(root, "home")
const project = join(root, "project")
await mkdir(join(project, ".git"), { recursive: true })
await mkdir(join(root, "tmp"), { recursive: true })
await mkdir(home, { recursive: true })

/** The one home's environment, with `build`'s folder first on PATH. */
async function envFor(build: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !INHERITED.test(key)))
  Object.assign(env, {
    // OpenCode files a session under `$PWD` when it's set, not the working folder it runs in.
    HOME: home, PWD: project, TMPDIR: join(root, "tmp"), PATH: [build, env.PATH].filter(Boolean).join(delimiter),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
  })
  assertSealed(env, root, `${harness} shared home`)
  await pointAt(harness, { root, home, project, env, scrub: (text) => text } satisfies Sandbox, model.url, env, "key-shared")
  if (harness === "opencode") env.OPENCODE_BIN_PATH = join(build, "opencode")
  if (harness === "devin") {
    await mkdir(join(home, ".local", "share", "devin"), { recursive: true })
    await writeFile(join(home, ".local", "share", "devin", "credentials.toml"), `windsurf_api_key = "key-shared"\napi_server_url = "${model.url}"\n`)
  }
  return env
}

let failed = false
const note = (ok: boolean | null, what: string) => {
  if (ok === false) {
    failed = true
    // The bump reads what failed from stderr (`failureOf`).
    console.error(`✗ ${harness}: ${what.slice(0, 300)}`)
  }
  console.log(`${harness.padEnd(8)} ${ok === null ? "    " : ok ? "PASS" : "FAIL"} ${what}`)
}
const brief = (text: string) => JSON.stringify(text.trim().slice(0, 400))
/** What the home's stores hold, file by file, so a migration shows. */
async function storeFiles(): Promise<Map<string, number>> {
  const sizes = new Map<string, number>()
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (/\.(sqlite|db)$/.test(entry.name)) sizes.set(path.slice(home.length + 1), (await stat(path)).size)
    }
  }
  await walk(home)
  return sizes
}
async function schema(): Promise<string> {
  const lines: string[] = []
  for (const file of (await storeFiles()).keys()) {
    const tables = await exec("sqlite3", ["-readonly", join(home, file), ".schema"]).then((out) => out.stdout, (error: Error) => `unreadable: ${error.message}`)
    lines.push(`== ${file}\n${tables}`)
  }
  return lines.join("\n")
}

try {
  const [older, newer] = [await fetchBuild("older", olderVersion), await fetchBuild("newer", newerVersion)]
  const olderEnv = await envFor(older)
  const newerEnv = await envFor(newer)
  const versionOf = async (env: NodeJS.ProcessEnv, build: string) => (await run(join(build, executableName), ["--version"], project, env)).trim().split("\n")[0]
  note(null, `older ${await versionOf(olderEnv, older)}, newer ${await versionOf(newerEnv, newer)}, one home ${home}`)

  const turn = async (env: NodeJS.ProcessEnv, label: string) => {
    const word = `WORD-${random()}`
    const { id } = await spec.start(project, `Remember this codeword for later: ${word}. Reply with just OK.`, env)
    words.set(label, word)
    return id
  }
  const recall = async (env: NodeJS.ProcessEnv, id: string, label: string, who: string) => {
    const out = await spec.resume(project, id, "CHECK-RECALL: which codeword did I ask you to remember?", env).catch((error: Error) => `ERROR ${error.message}`)
    note(out.includes(`RECALLED ${label}`) || new RegExp(`RECALLED [^\\n]*\\b${label}\\b`).test(out), `${who} resumes ${label} (${id}): ${brief(out)}`)
  }

  const a = await turn(olderEnv, "A")
  note(true, `the older build runs session A (${a})`)
  let list = Object.entries(LISTS).find(([name]) => name === harness)?.[1]
  if (list) {
    const out = await list(olderEnv, project).catch((error: Error) => `ERROR ${error.message}`)
    // An older build with no such listing (OpenCode 2.2.2's has no JSON) says nothing about the newer one's store.
    if (out.startsWith("ERROR")) {
      note(null, `the older build lists nothing this way, before the newer ran too: ${brief(out)}`)
      list = undefined
    } else note(out.includes(a), `before the newer build runs, the older lists A: ${brief(out)}`)
  }
  const before = await schema()
  const b = await turn(newerEnv, "B").catch((error: Error) => { note(false, `the newer build runs session B: ${error.message.slice(0, 400)}`); return "" })
  if (b) note(true, `the newer build runs session B (${b}) in the same home`)
  await recall(newerEnv, a, "A", "the newer build")
  const after = await schema()
  note(null, before === after ? "the newer build left every database's schema as it was" : `the newer build changed a database's schema:\n${diffLines(before, after)}`)

  const c = await turn(olderEnv, "C").then((id) => { note(true, `the older build starts session C (${id}) after the newer one ran`); return id }, (error: Error) => { note(false, `the older build starts a new session after the newer one ran: ${error.message.slice(0, 400)}`); return "" })
  await recall(olderEnv, a, "A", "the older build")
  if (b) await recall(olderEnv, b, "B", "the older build (the newer build's session)")
  if (c) await recall(olderEnv, c, "C", "the older build")
  if (list) {
    const out = await list(olderEnv, project).catch((error: Error) => `ERROR ${error.message}`)
    const missing = Object.entries({ A: a, B: b, C: c }).filter(([, id]) => id && !out.includes(id)).map(([label]) => label)
    note(!out.startsWith("ERROR") && !missing.length, `the older build lists its sessions${missing.length ? `, missing ${missing.join(", ")}` : ""}: ${brief(out)}`)
  }
} catch (error) {
  note(false, error instanceof Error ? error.message : String(error))
} finally {
  await model.close()
  if (!process.env.KEEP) await rm(root, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)

function diffLines(before: string, after: string): string {
  const had = new Set(before.split("\n"))
  const has = new Set(after.split("\n"))
  return [...[...had].filter((line) => !has.has(line)).map((line) => `- ${line}`), ...[...has].filter((line) => !had.has(line)).map((line) => `+ ${line}`)].join("\n")
}
