import "./lib/scratch-git.mjs"
// A skill in `~/.agents/skills` reaches every harness, proven on each harness's real build as Mako's own live driver
// launches it, in a sealed home against a scripted model (no account; nothing leaves this machine). The skill is
// written as a person or an agent makes one, and the model's first request must carry its description: a harness that
// declares it reads `~/.agents/skills` loads it from there with nothing copied, and for the others Mako's account
// follow runs first, as the host runs it every ten minutes (here with no account), and the harness loads the copy it
// made in that harness's own folder.
//
//   npx tsgo -b packages/host && npm run harness:skills -- [harness ...]
//
// It runs the builds the host would find (`CODEX_EXECUTABLE`, `OPENCODE_BIN_PATH`, `DEVIN_CLI_PATH`, or first on
// `PATH` for Grok and agy). Cursor's model sits behind Cursor's service, so it has no sealed run here.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { skillDelivery } from "@mako/host/contracts/skill-reach"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import { SkillAccount } from "@mako/host/tools/skill-account"
import { skillRegistry } from "@mako/host/tools/skill-registry"
import { skillSync } from "@mako/host/tools/skill-sync"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const named = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const harnesses = named.length ? named : [...HARNESSES]
const SKILL = "mako-skill-probe"

const drivers = sealedDrivers()
const tools = toolHarnesses(createHarnessHost(detachedHarnessContext(new NativeStores(false))))
const registry = skillRegistry(tools)
const sync = skillSync(tools, registry)

interface Run {
  harness: string
  /** How Mako's rule says this harness gets the skill once the follow ran (`skillDelivery`). */
  delivery: string
  /** Harness folders the follow copied the skill into, relative to the home: none for one that reads `~/.agents/skills`. */
  copied: string[]
  /** The model's first request carried the skill's description. */
  loaded: boolean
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

  // The host's follow, with this sandbox as the home: the registry reads the home's folders as it finds them now.
  const home = process.env.HOME
  process.env.HOME = sandbox.home
  let delivery = "missing"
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
  const env: NodeJS.ProcessEnv = { ...sandbox.env }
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
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full",
      emit: () => {},
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Say done.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline && first === undefined) await delay(100)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
  }
  return { harness, delivery, copied, loaded: first?.includes(marker) ?? false }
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
    console.log(`${run.loaded ? "PASS" : "FAIL"} ${harness}: delivery ${run.delivery}, copied to ${run.copied.join(", ") || "nothing"}, in the model's first request: ${run.loaded}`)
  }
} finally {
  for (const driver of drivers.values()) await driver.stop?.()
}
assert.deepEqual(runs.filter((run) => !run.loaded || run.delivery !== "native").map((run) => run.harness), [], "every harness loads a skill made in ~/.agents/skills itself")
