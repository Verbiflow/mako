import "./lib/scratch-git.mjs"
// A skill in `~/.agents/skills` reaches every harness, proven on Mako's own pinned build of each harness as Mako's
// live driver launches it, in a sealed home against a scripted model (no account; nothing leaves this machine). The
// skill is written as a person or an agent makes one, and the model's first request must carry its description: a
// harness that declares it reads `~/.agents/skills` loads it from there with nothing copied, and for the others Mako's
// account follow runs first, as the host runs it every ten minutes (here with no account), and the harness loads the
// copy it made in that harness's own folder. A project's skill (`.agents/skills`, as `skill create` at project writes
// one) reaches each harness as Mako's rule says: loaded where it's `native`, read with `skill read` where it's handed
// over.
//
//   npx tsgo -b packages/host && npm run harness:skills -- [harness ...]
//
// The builds are Mako's own, downloaded as Settings installs them (`PinnedBuilds`, held to the manifest's sha256) into
// a scratch folder named by `MAKO_HARNESS_BUILDS`, with `PATH` holding only Node and the system's folders and no
// `*_EXECUTABLE` selector, so no install of the person's can answer. Cursor's model sits behind Cursor's service, so
// it has no sealed run here.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { mkdir, mkdtemp, readdir, realpath, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import type { Sandbox } from "./harness-sandbox.ts"

const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const named = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const harnesses = named.length ? named : [...HARNESSES]
const SKILL = "mako-skill-probe"
const PROJECT_SKILL = "mako-project-probe"

// Mako's copies only: the resolvers read the process's own environment, as a host's do once it names its folder.
const scratch = await realpath(await mkdtemp(join(tmpdir(), "mako-skills-builds-")))
const store = join(scratch, "harness-builds")
await mkdir(store, { recursive: true })
// The builds go with the run, however it ends.
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }))
// Node's own folder can hold the person's global installs (a `grok` there answered a launch by name, 2026-12-03), so
// `PATH` names a folder holding only `node`. `/usr/sbin` holds no harness, only `lsof`, which the sandbox's cleanup reads
// open files with.
const nodeOnly = join(scratch, "node")
await mkdir(nodeOnly)
await symlink(process.execPath, join(nodeOnly, "node"))
Object.assign(process.env, { MAKO_HARNESS_BUILDS: store, PATH: `${nodeOnly}:/usr/bin:/bin:/usr/sbin` })
for (const name of ["CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "OPENCODE_BIN_PATH", "DEVIN_CLI_PATH", "GROK_EXECUTABLE", "AGY_EXECUTABLE"]) delete process.env[name]

const { PinnedBuilds, isPinnedBuild } = await import("@mako/host/harnesses/pinned-builds")
const { HARNESS_BUILDS } = await import("@mako/host/harnesses/harness-builds")
const { claudeRuntime } = await import("@mako/host/harnesses/claude/runtime")
const { skillDelivery } = await import("@mako/host/contracts/skill-reach")
const { createHarnessHost, detachedHarnessContext } = await import("@mako/host/harnesses/harness-host")
const { toolHarnesses } = await import("@mako/host/harnesses/tool-harnesses")
const { SkillAccount } = await import("@mako/host/tools/skill-account")
const { skillText } = await import("@mako/host/tools/skill-tool")
const { skillRegistry } = await import("@mako/host/tools/skill-registry")
const { skillSync } = await import("@mako/host/tools/skill-sync")
const { NativeStores } = await import("@mako/sessions/read-only-sqlite")
const { admitted } = await import("./fixtures/admitted-start.ts")
const { sealedDrivers } = await import("./fixtures/sealed-drivers.ts")
const { sandboxed } = await import("./harness-sandbox.ts")
const { pointAt, SCRIPTED_GETS } = await import("./scripted-harness-env.ts")
const { scriptedModel } = await import("./scripted-model.ts")
const { scriptedWindsurf } = await import("./scripted-windsurf.ts")
const { startConversationMcp } = await import("@mako/host/tools/conversation-mcp")
const { AppKeySchema } = await import("@mako/host/contracts/thread-environments")

// Claude loads a project's `.agents/skills` through Mako's plugin (`claudeThreadPlugin`), which a launch gets only as a
// Thread's start is made by a host: Mako's tools granted and the Thread's own folder named. Its start here is one; the
// others start bare, as a Thread's would hand them a project's skill in Mako's note instead of their own listing.
const makoTools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}])

// Claude runs the build its SDK ships, the version Mako pins in its lockfile; the rest run the copies Mako downloads.
const builds = new PinnedBuilds({ root: store, progress: () => {} })
const versions = new Map<string, string>()
for (const harness of harnesses) {
  const started = Date.now()
  const executable = harness === "claude" ? claudeRuntime()?.executable : (await builds.install(harness)).executable
  console.log(`${harness}: Mako's copy in place in ${Math.round((Date.now() - started) / 1000)} s`)
  assert.ok(executable, `${harness} has a build of Mako's`)
  let says = "?"
  try {
    says = execFileSync(executable, ["--version"], { encoding: "utf8", env: process.env, timeout: 30_000 }).trim().split("\n").at(-1) ?? "?"
  } catch {
    // A harness without --version still runs; the pinned version is what was checked.
  }
  versions.set(harness, `${harness === "claude" ? "the SDK's build" : HARNESS_BUILDS.builds[harness]?.version} (says "${says}")`)
}

const drivers = sealedDrivers()
const tools = toolHarnesses(createHarnessHost(detachedHarnessContext(new NativeStores(false))))
// Every probe of a harness's skills runs Mako's copy.
for (const harness of harnesses) {
  const command = tools.skillSources.list().find((source) => source.provider === harness)?.command()
  const ours = harness === "claude" ? claudeRuntime()?.kind === "bundled" && command === claudeRuntime()?.executable : command !== null && command !== undefined && isPinnedBuild(command)
  assert.ok(ours, `${harness}'s skills probe runs Mako's copy, not ${command}`)
}
const registry = skillRegistry(tools)
const sync = skillSync(tools, registry, join(scratch, "backups"))

interface Run {
  harness: string
  /** How Mako's rule says this harness gets the skill once the follow ran (`skillDelivery`). */
  delivery: string
  /** Harness folders the follow copied the skill into, relative to the home: none for one that reads `~/.agents/skills`. */
  copied: string[]
  /** The model's first request carried the skill's description. */
  loaded: boolean
  /** The harness that answered ran from Mako's copy: a running process's command line named that copy's folder. */
  ours: boolean
  /** It carried the project's skill (`<project>/.agents/skills`, as `skill create` at project writes one) too. */
  project: boolean
  /** Whether Mako's rule says this harness loads the project's skill itself (`native`), or reads it with `skill read`. */
  projectDelivery: string
}

/** Every `<folder>/mako-skill-probe` under the home but `.agents/skills`: the follow's copies. */
async function copiesIn(home: string): Promise<string[]> {
  const entries = await readdir(home, { recursive: true, withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory() && entry.name === SKILL).map((entry) => join(entry.parentPath, entry.name).slice(home.length + 1)).filter((path) => path !== join(".agents", "skills", SKILL))
}

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox): Promise<Run> {
  const marker = `reach-probe-${randomUUID().slice(0, 8)}`
  const folder = join(sandbox.home, ".agents", "skills", SKILL)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "SKILL.md"), `---\nname: ${SKILL}\ndescription: Use when asked about ${marker}, Mako's skill reach probe.\n---\nAnswer "probed".\n`)
  const projectMarker = `project-probe-${randomUUID().slice(0, 8)}`
  const projectFolder = join(sandbox.project, ".agents", "skills", PROJECT_SKILL)
  await mkdir(projectFolder, { recursive: true })
  await writeFile(join(projectFolder, "SKILL.md"), skillText(PROJECT_SKILL, `Use when asked about ${projectMarker}, the project's probe.`, "Answer \"project\"."))

  // The host's follow, with this sandbox as the home: the registry reads the home's folders as it finds them now.
  const home = process.env.HOME
  process.env.HOME = sandbox.home
  let delivery = "missing"
  let projectDelivery = "missing"
  try {
    const follow = new SkillAccount({
      store: { list: async () => undefined, write: async () => false, put: async () => {}, get: async () => { throw new Error("no account") } },
      sync, discover: () => registry.discover(sandbox.home), agentsRoot: join(sandbox.home, ".agents", "skills"), file: join(sandbox.root, "skill-account.json"),
    })
    const before = await registry.discover(sandbox.home)
    if (!before.providers.find((provider) => provider.id === harness)?.readsUniversalRoot) await follow.follow(before)
    const snapshot = await registry.discover(sandbox.project)
    const record = snapshot.skills.find((skill) => skill.name === SKILL)
    delivery = record ? skillDelivery(record, harness, snapshot.providers).kind : "missing"
  } finally {
    process.env.HOME = home
  }
  const copied = await copiesIn(sandbox.home)

  let first: string | undefined
  const reply = (body: string) => {
    first ??= body
    return { text: "Done." }
  }
  // The sandbox drops every MAKO_ variable; the launch names Mako's folder again, as a host's every child inherits it,
  // and puts its copy first on `PATH` as a host's admission does (`PinnedBuilds.launch`), so a launch by name runs it.
  const env: NodeJS.ProcessEnv = await builds.launch(harness, { ...sandbox.env, MAKO_HARNESS_BUILDS: store }, true)
  let close: () => Promise<void>
  if (harness === "antigravity") {
    const model = await scriptedModel({ reply })
    Object.assign(env, { GEMINI_API_KEY: "skill-probe", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
    close = model.close
  } else if (harness === "devin") {
    const model = await scriptedWindsurf({ reply })
    await pointAt(harness, sandbox, model.url, env, "skill-probe")
    close = model.close
  } else {
    const model = await scriptedModel({ reply, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "skill-probe")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const id = randomUUID()
  let ours = false
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full",
      ...harness === "claude" && {
        conversationTools: makoTools.mint(id, id),
        threadEnvironment: {
          app: AppKeySchema.parse("folder-0000000000000001"), host: "127.0.0.1", port: 45_000, ports: 10,
          dataDir: join(sandbox.root, "data"), threadDataDir: join(sandbox.root, "thread"), commits: { hooks: join(sandbox.root, "hooks") }, variables: {},
        },
      },
      // A harness's own asks (Grok's folder trust for the scratch project) are allowed, as the person would.
      emit: (event) => {
        if (event.type !== "live-permission") return
        const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
        if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Say done.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline && first === undefined) await delay(100)
    console.log(`${harness}: ${first === undefined ? "no request in 120 s" : "the model's first request came"}`)
    // While it runs: a process of the harness's from Mako's copy (Claude's, the SDK's own build).
    const folder = harness === "claude" ? dirname(claudeRuntime()?.executable ?? "/nowhere") : join(store, harness)
    const running = execFileSync("ps", ["-axww", "-o", "args="], { encoding: "utf8" }).split("\n")
    ours = running.some((line) => line.includes(folder))
    if (!ours) console.log(`${harness}: no process ran from ${folder}; its own: ${running.filter((line) => line.includes(harness) && !line.includes("prove-skills-live")).join(" | ").slice(0, 900) || "none"}`)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
  }
  // The project's skill as Mako's rule reads it once the run is over: a harness that asks to trust a folder (Grok)
  // loads its project's skills only once trusted, as this run allowed.
  process.env.HOME = sandbox.home
  try {
    const snapshot = await registry.discover(sandbox.project)
    const project = snapshot.skills.find((skill) => skill.name === PROJECT_SKILL)
    projectDelivery = project ? skillDelivery(project, harness, snapshot.providers).kind : "missing"
  } finally {
    process.env.HOME = home
  }
  // Claude's comes as the plugin's skill, `mako:<name>`, not from anywhere else in the request.
  const project = (first?.includes(projectMarker) ?? false) && (harness !== "claude" || (first?.includes(`mako:${PROJECT_SKILL}`) ?? false))
  return { harness, delivery, copied, ours, loaded: first?.includes(marker) ?? false, project, projectDelivery }
}

const runs: Run[] = []
try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver) throw new Error(`no driver for ${harness}`)
    if (!driver.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    const run = await sandboxed("mako-skills", harness, (sandbox) => prove(harness, driver, sandbox))
    runs.push(run)
    console.log(`${run.ours && run.loaded && run.project === (run.projectDelivery === "native") ? "PASS" : "FAIL"} ${harness} ${versions.get(harness)}, ran from Mako's copy: ${run.ours}; delivery ${run.delivery}, copied to ${run.copied.join(", ") || "nothing"}, in the model's first request: ${run.loaded}; the project's skill: ${run.projectDelivery}, in the request: ${run.project}`)
  }
} finally {
  for (const driver of drivers.values()) await driver.stop?.()
  makoTools.close()
}
assert.deepEqual(runs.filter((run) => !run.ours).map((run) => run.harness), [], "every harness ran from Mako's copy")
assert.deepEqual(runs.filter((run) => !run.loaded || run.delivery !== "native").map((run) => run.harness), [], "every harness loads a skill made in ~/.agents/skills itself")
// The project's skill: a harness Mako's rule says loads it does, and one it hands over (reads with `skill read`) doesn't.
assert.deepEqual(runs.filter((run) => run.project !== (run.projectDelivery === "native")).map((run) => run.harness), [], "the project's skill reaches each harness as Mako's rule says")
