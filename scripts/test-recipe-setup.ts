import "./lib/scratch-git.mjs"
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { environmentTools } from "@mako/host/workspaces/environment-tools"
import { EnvironmentSetups, type SetupBuildsStore, type SetupCloud } from "@mako/host/workspaces/environment-setup"
import { portListening } from "@mako/host/workspaces/thread-environment"
import { ThreadProcesses } from "@mako/host/workspaces/thread-processes"
import { TraceRefresh } from "@mako/host/workspaces/app-probe"
import { RecipeRefresh, runBaseSetup, runSetupSteps, logTail, SETUP_LOG_MAX } from "@mako/host/workspaces/setup-runs"
import { CheckoutRefreshes } from "@mako/host/workspaces/checkout-refresh"
import { publishDraft, publishedVersion, recipeFingerprint, recipePath, RecipeSchema, saveDraft, writtenRecipe, type Recipe } from "@mako/host/workspaces/thread-recipe"
import { RecipeApprovals, recipeProjectKey } from "@mako/host/workspaces/recipe-approvals"
import type { RecipeApproved } from "@mako/host/contracts/preferences"
import type { SetupStatus } from "@mako/protocol/setup-builds"
import { freeThreadBlock } from "./lib/thread-ports.ts"

/**
 * The recipe's setup and refresh: `setup` is the name of what `prepare` was, read either way and written as `setup`;
 * refresh steps run before a Thread's app starts, a failure said and the app started anyway; a snapshot's builder runs
 * the setup's base steps of the version it was given, else of the committed recipe, and keeps them done; a rollback
 * publishes the version before again with its proof; and Settings' setup view says what the cloud's builds say.
 */

const web = { command: "node server.mjs", port: "{port}" }

// The schema: `setup` and `prepare` are one field under two names, never both; refresh steps are named, once each.
{
  const step = { command: "npm install", inputs: ["package-lock.json"] }
  const named = RecipeSchema.parse({ processes: { web }, setup: [step] })
  const legacy = RecipeSchema.parse({ processes: { web }, prepare: [step] })
  assert.deepEqual(named.prepare, legacy.prepare, "setup reads as prepare did")
  assert.equal("setup" in named, false, "inside Mako the steps have one name")
  const both = RecipeSchema.safeParse({ processes: { web }, setup: [step], prepare: [step] })
  assert.equal(both.success, false)
  assert.match(JSON.stringify(both.error?.issues), /setup and prepare are the same steps under two names/)
  const thread = RecipeSchema.safeParse({ processes: { web }, setup: [{ command: "createdb app_{thread}", inputs: ["package.json"] }] })
  assert.equal(thread.success, false)
  assert.match(JSON.stringify(thread.error?.issues), /"setup",0,"command"/, "a setup step's problem names the field as written")
  const refresh = RecipeSchema.parse({ processes: { web }, refresh: [{ name: "migrate", command: "npm run migrate", timeoutSeconds: 30 }] })
  assert.deepEqual(refresh.refresh, [{ name: "migrate", command: "npm run migrate", timeoutSeconds: 30 }])
  assert.equal(RecipeSchema.safeParse({ processes: { web }, refresh: [{ name: "a", command: "x" }, { name: "a", command: "y" }] }).success, false, "two steps, one name")
  assert.equal(RecipeSchema.safeParse({ processes: { web }, refresh: [{ name: "Migrate", command: "x" }] }).success, false, "names are lowercase")
  assert.equal(RecipeSchema.safeParse({ processes: { web }, refresh: [{ name: "slow", command: "x", timeoutSeconds: 3_601 }] }).success, false, "an hour at most")
  // Written out, it says `setup`, and reads back as the same recipe.
  const written = writtenRecipe(legacy)
  assert.equal("prepare" in written, false)
  assert.deepEqual(written.setup, legacy.prepare)
  assert.deepEqual(RecipeSchema.parse(written), legacy)
  assert.equal("setup" in writtenRecipe(RecipeSchema.parse({ processes: { web } })), false, "a recipe with no setup writes none")
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-recipe-setup-")))
const git = new Git()
const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } }).toString()

try {
  // Steps: in order, output and errors together, the first failure stopping the rest, a timeout said as such.
  {
    const cwd = join(root, "steps")
    mkdirSync(cwd)
    const passed = await runSetupSteps([{ name: "one", command: "echo out; echo err >&2", timeoutMs: 10_000 }, { name: "two", command: "echo two", timeoutMs: 10_000 }], { cwd, env: process.env, why: "test" })
    assert.equal(passed.ok, true)
    assert.match(passed.log, /\$ one: echo out; echo err >&2\nout\nerr\n\$ two: echo two\ntwo\n/)
    const failed = await runSetupSteps([{ name: "bad", command: "echo trying; exit 3", timeoutMs: 10_000 }, { name: "never", command: "touch never", timeoutMs: 10_000 }], { cwd, env: process.env, why: "test" })
    assert.equal(failed.ok, false)
    assert.deepEqual(failed.steps.map((step) => [step.name, step.code]), [["bad", 3]], "the rest don't run")
    assert.equal(existsSync(join(cwd, "never")), false)
    assert.match(failed.log, /Exited with 3/)
    const slow = await runSetupSteps([{ name: "slow", command: "sleep 5", timeoutMs: 300 }], { cwd, env: process.env, why: "test" })
    assert.equal(slow.steps[0]?.timedOut, true)
    assert.match(slow.log, /Stopped after 0 s/)
    const long = logTail("x\n".repeat(SETUP_LOG_MAX))
    assert.ok(Buffer.byteLength(long) <= SETUP_LOG_MAX + 2, "a log keeps its end")
  }

  // A refresh: none for a recipe without one, one run at a time per checkout, its last run kept.
  {
    const checkout = join(root, "refresh")
    mkdirSync(checkout)
    const refresh = new RecipeRefresh({ root: join(root, "refresh-runs") })
    assert.equal(await refresh.run(checkout, RecipeSchema.parse({ processes: { web } }), process.env, "start"), undefined)
    const recipe = RecipeSchema.parse({ processes: { web }, refresh: [{ name: "count", command: "sleep 0.2; echo x >> count" }] })
    const [first, second] = await Promise.all([refresh.run(checkout, recipe, process.env, "start"), refresh.run(checkout, recipe, process.env, "start")])
    assert.equal(first, second, "asked twice while it runs, one run answers both")
    assert.equal(readFileSync(join(checkout, "count"), "utf8"), "x\n")
    assert.equal((await refresh.last(checkout))?.ok, true)
  }

  // A machine's controls: the refresh as it last ran, running while it runs, its log, and a run again that ends it well.
  {
    const checkout = join(root, "controls")
    mkdirSync(checkout)
    let recipe = RecipeSchema.parse({ processes: { web }, refresh: [{ name: "install", command: "echo cannot resolve react; exit 1" }] })
    const refreshes = new CheckoutRefreshes({ recipe: async () => recipe, refresh: new RecipeRefresh({ root: join(root, "controls-runs") }) })
    assert.deepEqual(await refreshes.view(checkout), { recipe: true, running: false }, "before any run: none to say")
    const opened = refreshes.run(checkout, "the workspace opened")
    assert.equal((await refreshes.view(checkout)).running, true)
    assert.equal((await opened)?.ok, false)
    const failed = await refreshes.view(checkout)
    assert.equal(failed.last?.ok, false)
    assert.equal(failed.last?.failed, "install exited with 1")
    assert.equal(failed.last?.why, "the workspace opened")
    assert.match(await refreshes.log(checkout), /\$ install: echo cannot resolve react[\s\S]*Exited with 1\./)
    recipe = RecipeSchema.parse({ processes: { web }, refresh: [{ name: "install", command: "echo resolved" }] })
    await refreshes.run(checkout, "its person ran it again")
    const fixed = await refreshes.view(checkout)
    assert.equal(fixed.last?.ok, true)
    assert.equal(fixed.last?.failed, undefined)
    recipe = RecipeSchema.parse({ processes: { web } })
    assert.equal(await refreshes.run(checkout, "woke"), undefined, "a recipe without a refresh runs nothing")
    assert.equal((await refreshes.view(checkout)).recipe, false)
  }

  // A snapshot's builder: the version given, else the committed recipe, its base steps run and kept done.
  {
    const clone = join(root, "clone")
    mkdirSync(clone)
    gitIn(clone, "init", "-q")
    writeFileSync(join(clone, "package-lock.json"), "{}")
    mkdirSync(join(clone, ".mako"))
    writeFileSync(join(clone, ".mako", "recipe.json"), JSON.stringify({ processes: { web }, setup: [{ command: "echo committed > installed", inputs: ["package-lock.json"] }, { command: "echo thread > thread-step", inputs: ["package-lock.json"], phase: "thread" }] }))
    gitIn(clone, "add", "-A")
    gitIn(clone, "commit", "-qm", "init")
    const kept: Record<string, Record<string, string>> = {}
    const done = { read: async (checkout: string) => kept[checkout] ?? {}, save: async (checkout: string, next: Record<string, string>) => void (kept[checkout] = next) }
    // On a cloud machine the snapshot builder reads the person's approvals and never writes them: a committed recipe
    // they haven't approved builds the snapshot as if the project had none, running nothing of it.
    let approved: RecipeApproved = {}
    let reads = 0
    const machine = new RecipeApprovals(git, { read: () => approved, refresh: async () => void (reads += 1) })
    const waiting = await runBaseSetup({ git, path: clone, env: process.env, done, approvals: machine })
    assert.deepEqual([waiting.source, waiting.ok, waiting.steps.length], ["none", true, 0], "an unapproved committed recipe runs no step")
    assert.match(waiting.log, /\.mako\/recipe\.json waits for the person's approval, so none of it ran/)
    assert.equal(existsSync(join(clone, "installed")), false, "nothing of it ran")
    assert.deepEqual(kept, {}, "and nothing is kept done")
    assert.equal(reads, 1, "the machine read the account's approvals again before building without it")
    const text = RecipeSchema.parse(JSON.parse(readFileSync(join(clone, ".mako", "recipe.json"), "utf8")))
    approved = { [await recipeProjectKey(git, clone)]: { prints: [recipeFingerprint(text)], at: 1 } }
    const committed = await runBaseSetup({ git, path: clone, env: process.env, done, approvals: machine })
    assert.equal(committed.source, "committed")
    assert.equal(committed.ok, true)
    assert.equal(readFileSync(join(clone, "installed"), "utf8"), "committed\n")
    assert.equal(existsSync(join(clone, "thread-step")), false, "a Thread's step waits for the Thread")
    assert.deepEqual(Object.keys(kept[clone] ?? {}), ["echo committed > installed"], "what ran is kept done, so a Thread's start skips it")
    const given = await runBaseSetup({ git, path: clone, env: process.env, given: { version: 7, recipe: { processes: { web }, prepare: [{ command: "echo account > installed", inputs: ["package-lock.json"] }] } } })
    assert.deepEqual([given.source, given.version, given.ok], ["account", 7, true], "the account's version comes first")
    assert.equal(readFileSync(join(clone, "installed"), "utf8"), "account\n")
    const broken = await runBaseSetup({ git, path: clone, env: process.env, given: { version: 8, recipe: { processes: { web }, setup: [{ command: "echo nope; exit 2", inputs: ["package-lock.json"] }] } } })
    assert.equal(broken.ok, false)
    assert.match(broken.log, /nope\n\nExited with 2/)
    const unreadable = await runBaseSetup({ git, path: clone, env: process.env, given: { version: 9, recipe: { nonsense: true } } })
    assert.equal(unreadable.ok, false)
    assert.match(unreadable.log, /Version 9 of the recipe can't be read here/)
    const bare = join(root, "bare")
    mkdirSync(bare)
    writeFileSync(join(clone, ".mako", "recipe.json"), JSON.stringify({ processes: { web }, setup: [{ command: "echo edited > installed", inputs: ["package-lock.json"] }] }))
    const edited = await runBaseSetup({ git, path: clone, env: process.env, approvals: machine })
    assert.deepEqual([edited.source, edited.steps.length], ["none", 0], "an edit since the approval builds without it again")
    assert.equal(readFileSync(join(clone, "installed"), "utf8"), "account\n")
    assert.deepEqual([(await runBaseSetup({ git, path: bare, env: process.env })).source, (await runBaseSetup({ git, path: bare, env: process.env })).ok], ["none", true])
  }

  // Before an app starts: its refresh runs, and a failure is said beside the start, which goes on.
  const project = join(root, "app")
  mkdirSync(project)
  gitIn(project, "init", "-q")
  writeFileSync(join(project, "server.mjs"), `
import { createServer } from "node:http"
createServer((_, response) => response.end("ok")).listen(Number(process.env.PORT), "127.0.0.1")
process.on("SIGTERM", () => process.exit(0))
`)
  const id = ThreadIdSchema.parse(randomUUID())
  const dataDir = join(root, "data")
  mkdirSync(dataDir)
  const environment: ThreadEnvironment = { thread: id, app: AppKeySchema.parse(id), host: "setup.thread.localhost", port: await freeThreadBlock(), ports: 10, dataDir }
  const recipesRoot = join(root, "recipes")
  const refresh = new RecipeRefresh({ root: join(root, "app-refresh") })
  const tools = environmentTools({
    git,
    cwd: () => project,
    environment: async () => environment,
    launchedWith: () => undefined,
    folder: async () => ({ app: environment.app, checkout: project, project: "app", root: project, environment }),
    processes: new ThreadProcesses({ root: join(root, "records"), listening: portListening }),
    traces: new TraceRefresh(),
    recipesRoot,
    refresh,
    where: { place: "local", platform: process.platform === "darwin" ? "mac" : "linux" },
    settleMs: 10_000,
    pressure: async () => "normal",
  })
  try {
    const first: Recipe = RecipeSchema.parse({ values: { PORT: "{port}" }, processes: { web }, refresh: [{ name: "stamp", command: "echo \"$PORT\" > refreshed" }] })
    await tools.save("thread", first, "The app, refreshed at each start")
    const started = await tools.start("thread", ["web"])
    assert.doesNotMatch(started, /refresh step/, "a refresh that passed says nothing")
    assert.equal(readFileSync(join(project, "refreshed"), "utf8"), `${environment.port}\n`, "it ran with the Thread's values")
    await tools.stop("thread")
    const failing: Recipe = RecipeSchema.parse({ values: { PORT: "{port}" }, processes: { web }, refresh: [{ name: "migrate", command: "echo cannot migrate; exit 1" }] })
    await tools.save("thread", failing, "A refresh that fails")
    const anyway = await tools.start("thread", ["web"])
    assert.match(anyway, /The recipe's refresh step migrate exited with 1 before the app started, which started anyway/)
    assert.match(anyway, /cannot migrate/)
    await tools.stop("thread")

    // Two published versions; a rollback publishes the first again, with its proof, as a new version.
    const file = await recipePath(git, recipesRoot, project)
    const proof = { at: Date.now(), on: "this computer", place: "local" as const, checkout: project, steps: [{ name: "start", passed: true }] }
    const one = await saveDraft(git, recipesRoot, project, RecipeSchema.parse({ values: { PORT: "{port}" }, processes: { web }, setup: [{ command: "echo one", inputs: ["server.mjs"] }] }), environment, { reason: "one" })
    await publishDraft(one.file, environment.app, one.version.version, proof, Date.now() - 2_000)
    const two = await saveDraft(git, recipesRoot, project, RecipeSchema.parse({ values: { PORT: "{port}" }, processes: { web }, setup: [{ command: "echo two", inputs: ["server.mjs"] }] }), environment, { reason: "two" })
    await publishDraft(two.file, environment.app, two.version.version, proof, Date.now() - 1_000)
    assert.deepEqual(await tools.desk.rollbackTarget(project), { from: two.version.version, to: one.version.version })
    const rolled = await tools.desk.rollback(project)
    assert.deepEqual([rolled.from, rolled.to], [two.version.version, one.version.version])
    assert.equal(await publishedVersion(file), rolled.version, "the rollback is published, a new version")
    const setup = await tools.desk.setup(project)
    assert.equal(setup.recipe.kind === "ready" && setup.recipe.recipe.prepare[0]?.command, "echo one", "every Thread runs the version brought back")
    assert.deepEqual(await tools.desk.rollbackTarget(project), { from: rolled.version, to: two.version.version }, "and a rollback again undoes it")

    // Settings' setup view: the cloud's builds as they are, or why there are none.
    const status: SetupStatus = { state: "ready", current: { madeAt: Date.now(), commit: "abc1234", setup: { source: "account", version: 2, ok: true } }, builds: [] }
    const asked: string[] = []
    const store: SetupBuildsStore = {
      status: async () => status,
      log: async (_, build) => `log of ${build}`,
      rebuild: async (repository) => {
        asked.push(`rebuild ${repository.url}`)
        return status
      },
      test: async (repository, ref) => {
        asked.push(`test ${repository.url} ${ref}`)
        return status
      },
    }
    let cloud: SetupCloud = { kind: "on", store }
    const setups = new EnvironmentSetups({
      app: (folder) => tools.desk.setup(folder),
      rollbackTarget: (folder) => tools.desk.rollbackTarget(folder),
      rollback: (folder) => tools.desk.rollback(folder),
      repository: async () => ({ url: "https://github.com/example/app" }),
      cloud: async () => cloud,
      lastRefresh: (checkout) => refresh.last(checkout),
    })
    const view = await setups.view(project)
    assert.deepEqual(view.cloud, { status })
    assert.equal(view.repository, "https://github.com/example/app")
    assert.equal(view.refresh?.ok, false, "this Mac's last refresh, as it went")
    assert.equal(view.refresh?.failed, "migrate exited with 1")
    assert.equal(await setups.log(project, "b1"), "log of b1")
    await setups.test(project, "feature/x")
    await setups.rollback(project)
    assert.deepEqual(asked, ["test https://github.com/example/app feature/x", "rebuild https://github.com/example/app"], "a rollback builds the snapshot again with it")
    cloud = { kind: "off", why: "no-cloud" }
    assert.deepEqual((await setups.view(project)).cloud, { off: "no-cloud" })
    await assert.rejects(setups.test(project, "main"), /doesn't have Mako Cloud/)
    cloud = { kind: "on", store: { ...store, status: async () => { throw new Error("unreachable") } } }
    assert.deepEqual((await setups.view(project)).cloud, { problem: "unreachable" })
  } finally {
    await tools.stop("thread").catch(() => undefined)
  }
  console.log("recipe setup: setup and prepare, refresh, snapshot setup, rollback and the setup view hold")
} finally {
  rmSync(root, { recursive: true, force: true })
}
