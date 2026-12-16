import "./lib/scratch-git.mjs"
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { ChildProcess, execFileSync } from "node:child_process"
import { subscribe, unsubscribe, type ChannelListener } from "node:diagnostics_channel"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installCommand } from "@mako/host/workspaces/checkout-install"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { environmentTools } from "@mako/host/workspaces/environment-tools"
import { portListening, threadEnvironmentInstructions } from "@mako/host/workspaces/thread-environment"
import { ThreadProcesses } from "@mako/host/workspaces/thread-processes"
import { perThreadValues, publishDraft, recipePath, RecipeSchema, saveDraft, withLinkDefault } from "@mako/host/workspaces/thread-recipe"
import { childHistory, type FileHistory } from "@mako/host/workspaces/watch-backend"
import { carryFiles, carryOutputs, carryReport, ignoredEntries, LINKED_MARK, linkedEntries, matchedEntries, missingEntries, ownPackages } from "@mako/host/workspaces/worktree-carry"
import { z } from "zod"
import { parse as parseYaml } from "yaml"
import { TraceRefresh } from "@mako/host/workspaces/app-probe"
import { reapApps } from "./lib/reap-apps.ts"

const gitRunner = new Git()

const traces = new TraceRefresh()

/**
 * A new checkout's packages linked to the main checkout's instead of
 * cloned: the links reach the main checkout's packages, its workspace
 * packages and `.bin` reach its own, caches stay its own, and no install
 * runs over the links, by Mako's own step or by an agent that asked first.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-package-links-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim()
const main = join(root, "shop")
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}
mkdirSync(main)
git(main, "init", "-q", "-b", "main")
write(join(main, ".gitignore"), "node_modules/\ndist/\n")
write(join(main, "package.json"), JSON.stringify({ name: "shop", workspaces: ["packages/*"] }))
write(join(main, "package-lock.json"), "{\"v\":1}\n")
write(join(main, "packages", "ui", "index.js"), "module.exports = 'main ui'\n")
write(join(main, "node_modules", "left-pad", "index.js"), "module.exports = 'left-pad'\n")
write(join(main, "node_modules", "left-pad", "cli.js"), "#!/usr/bin/env node\n")
write(join(main, "node_modules", "@scope", "tiny", "index.js"), "module.exports = 'tiny'\n")
write(join(main, "node_modules", ".vite", "deps.json"), "{}\n")
write(join(main, "node_modules", ".package-lock.json"), "{}\n")
symlinkSync("../../packages/ui", join(main, "node_modules", "@scope", "ui"))
symlinkSync(join(main, "packages", "ui"), join(main, "node_modules", "absolute-ui"))
write(join(main, "node_modules", ".cache", "tool"), "local")
mkdirSync(join(main, "node_modules", ".bin"))
symlinkSync("../left-pad/cli.js", join(main, "node_modules", ".bin", "left-pad"))
git(main, "add", "-A")
git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
const worktree = (name: string, ui: string) => {
  const path = join(root, name)
  git(main, "worktree", "add", "-q", "--detach", path)
  write(join(path, "packages", "ui", "index.js"), `module.exports = '${ui}'\n`)
  return path
}

const install = { command: "npm install", inputs: ["package-lock.json"], outputs: ["**/node_modules"], link: true }
const reap = reapApps(new ThreadProcesses({ root: join(root, "records"), listening: portListening }))
try {
  // Every install step starts in the checkout's root, whatever the one before it changed into.
  const steps = join(root, "steps")
  mkdirSync(join(steps, "app"), { recursive: true })
  mkdirSync(join(steps, "api"))
  const due = ["app", "api"].map((folder) => ({ step: { ...install, command: `cd ${folder} && pwd > ran` }, command: `cd ${folder} && pwd > ran`, digest: "" }))
  execFileSync("/bin/sh", ["-c", installCommand(due)], { cwd: steps })
  assert.equal(readFileSync(join(steps, "api", "ran"), "utf8").trim(), join(steps, "api"), "the second step changes into its folder from the root, not from the first step's")
  assert.equal(installCommand(due.slice(0, 1)), "cd app && pwd > ran", "one step runs as written")
  assert.throws(() => execFileSync("/bin/sh", ["-c", installCommand([{ ...due[0]!, command: "exit 3" }, due[1]!])], { cwd: steps, stdio: "ignore" }), "a failing step stops the rest")

  // link is for any outputs; a step without outputs has nothing to link.
  assert.ok(RecipeSchema.safeParse({ prepare: [install] }).success)
  assert.ok(RecipeSchema.safeParse({ prepare: [{ ...install, outputs: ["**/node_modules", "dist"] }] }).success)
  assert.match(JSON.stringify(RecipeSchema.safeParse({ prepare: [{ command: "npm install", inputs: ["package-lock.json"], link: true }] }).error?.issues), /link is for a step's outputs/)
  // Saving fills in the default, so every stored version says; one that doesn't, written before the default, clones.
  const { link: _, ...unsaid } = install
  assert.equal(RecipeSchema.parse({ prepare: [unsaid] }).prepare[0]!.link, undefined, "a stored version without link keeps its meaning: cloned")
  assert.equal(withLinkDefault(RecipeSchema.parse({ prepare: [unsaid] })).prepare[0]!.link, true, "linking is the default a save writes out")
  assert.equal(withLinkDefault(RecipeSchema.parse({ prepare: [{ command: "cargo fetch", inputs: ["Cargo.lock"], outputs: ["target"] }] })).prepare[0]!.link, true, "for any outputs")
  assert.equal(withLinkDefault(RecipeSchema.parse({ prepare: [{ ...install, link: false }] })).prepare[0]!.link, false, "link: false clones them instead")
  assert.equal(withLinkDefault(RecipeSchema.parse({ prepare: [{ command: "make", inputs: ["Makefile"] }] })).prepare[0]!.link, undefined, "a step without outputs has nothing to link")
  const bare = RecipeSchema.parse({ prepare: [{ ...install, link: false }] })
  assert.equal(withLinkDefault(bare), bare, "nothing to fill in returns the recipe as it is")
  assert.deepEqual(
    perThreadValues(RecipeSchema.parse({
      values: { PORT: "{port}", DB: "app_{thread}", SCOPE: "local-{thread}" },
      processes: { web: { command: "npm run dev", port: "{port}", values: { PROFILE: "app-{thread}", DB: "app_{thread}" } } },
    })),
    ["DB (app_{thread})", "SCOPE (local-{thread})", "PROFILE (app-{thread})"],
    "values that name something for the Thread, top-level and a process's, each once",
  )
  assert.deepEqual(perThreadValues(RecipeSchema.parse({ values: { PORT: "{port}" } })), [], "nothing named for the Thread")
  assert.match((await carryReport(gitRunner, RecipeSchema.parse({ prepare: [install] }), main)).join("\n"), /npm install: a new worktree's node_modules link each entry to the main checkout's when package-lock.json is the same there/)

  // What a new worktree wouldn't get is named at every save, until each has a place: carried, installed, or left.
  write(join(main, ".git", "info", "exclude"), ".env*\n")
  write(join(main, ".env.local"), "")
  write(join(main, "server", ".env.production"), "")
  write(join(main, "dist", "app.js"), "")
  const bareRecipe = RecipeSchema.parse({})
  assert.deepEqual(await missingEntries(gitRunner, main, bareRecipe), { credentials: [".env.local", "server/.env.production"], dependencies: ["node_modules"] }, "build output isn't named")
  const gaps = (await carryReport(gitRunner, bareRecipe, main)).join("\n")
  assert.match(gaps, /A new worktree won't get \.env\.local, server\/\.env\.production \(credentials, by their names\) and node_modules \(installed packages\)/)
  assert.match(gaps, /carry a file .*; a prepare step .*; or leave/)
  const placed = RecipeSchema.parse({ prepare: [install], carry: [".env.local"], leave: ["server/.env.production"] })
  assert.deepEqual(await missingEntries(gitRunner, main, placed), { credentials: [], dependencies: [] })
  assert.doesNotMatch((await carryReport(gitRunner, placed, main)).join("\n"), /won't get/, "nothing more is said once each has a place")
  // In a worktree, what's here counts: a brought file stops being named; leave still holds.
  const lacking = worktree("lacking", "lacking ui")
  assert.deepEqual(await missingEntries(gitRunner, main, bareRecipe, lacking), { credentials: [".env.local", "server/.env.production"], dependencies: ["node_modules"] })
  write(join(lacking, ".env.local"), "")
  assert.deepEqual(await missingEntries(gitRunner, main, placed, lacking), { credentials: [], dependencies: ["node_modules"] })
  const lackingNote = threadEnvironmentInstructions({ host: "x.thread.localhost", port: 20010, ports: 10, dataDir: "/tmp/x", app: AppKeySchema.parse("00000000-0000-4000-8000-000000000000"), recipe: { kind: "none" }, missing: { main, credentials: [], dependencies: ["node_modules"] } })
  assert.match(lackingNote, /it lacks node_modules \(installed packages\), which the main checkout \([^)]+\) has\. If your work needs one, call worktree_bring with it.*set up the project's recipe with recipe_guide/)
  rmSync(join(main, "dist"), { recursive: true })
  rmSync(join(main, "server"), { recursive: true })
  rmSync(join(main, ".env.local"))

  // Other outputs link entry by entry: what's made in the folder later stays the checkout's own.
  const built = worktree("built", "built ui")
  mkdirSync(join(main, "dist", "assets"), { recursive: true })
  writeFileSync(join(main, "dist", "index.html"), "<html></html>\n")
  const build = { command: "npm run build", inputs: ["package-lock.json"], outputs: ["dist"], link: true }
  assert.deepEqual((await carryOutputs(gitRunner, main, built, [build])).carried.map((entry) => entry.entries), [["dist"]])
  assert.equal(readlinkSync(join(built, "dist", "index.html")), join(main, "dist", "index.html"))
  assert.equal(readlinkSync(join(built, "dist", "assets")), join(main, "dist", "assets"))
  const [owned] = await ownPackages(gitRunner, built, [build])
  assert.equal(owned?.entry, "dist", "app_own_packages makes any linked output the checkout's own")
  // A volume that clones (APFS) gets a copy; one that can't (ext4, as CI's) loses the links, for the install to make it in full.
  if (owned.cloned) assert.ok(lstatSync(join(built, "dist", "index.html")).isFile())
  else assert.equal(existsSync(join(built, "dist")), false, "never a half-linked folder")
  // With nothing to copy (the main checkout's output gone, or a volume that can't clone), the links go and it says so.
  const gone = worktree("gone", "gone ui")
  await carryOutputs(gitRunner, main, gone, [build])
  rmSync(join(main, "dist"), { recursive: true })
  assert.deepEqual(await ownPackages(gitRunner, gone, [build]), [{ entry: "dist", cloned: false }])
  assert.equal(existsSync(join(gone, "dist")), false)

  // Linking: each package a link to the main checkout's, the rest this checkout's own.
  const fix = worktree("fix", "fix ui")
  const carried = await carryOutputs(gitRunner, main, fix, [install])
  assert.deepEqual(carried.carried.map((entry) => entry.entries), [["node_modules"]])
  const modules = join(fix, "node_modules")
  assert.ok(lstatSync(modules).isDirectory() && !lstatSync(modules).isSymbolicLink(), "the folder is the checkout's own")
  assert.equal(readlinkSync(join(modules, "left-pad")), join(main, "node_modules", "left-pad"))
  assert.equal(readlinkSync(join(modules, "@scope", "tiny")), join(main, "node_modules", "@scope", "tiny"))
  assert.equal(readFileSync(join(modules, "@scope", "ui", "index.js"), "utf8"), "module.exports = 'fix ui'\n", "a workspace package is this checkout's own code")
  assert.equal(readlinkSync(join(modules, "absolute-ui")), "../packages/ui", "the workspace link still works after a spare moves")
  assert.equal(realpathSync(join(modules, ".bin", "left-pad")), realpathSync(join(main, "node_modules", "left-pad", "cli.js")))
  assert.equal(readlinkSync(join(modules, ".bin", "left-pad")), "../left-pad/cli.js")
  assert.equal(existsSync(join(modules, ".vite")), false, "caches stay each checkout's")
  assert.equal(existsSync(join(modules, ".package-lock.json")), false)
  assert.equal(execFileSync("node", ["-p", "require('left-pad') + ' ' + require('@scope/ui')"], { cwd: fix }).toString().trim(), "left-pad fix ui")
  assert.deepEqual(await linkedEntries(gitRunner, fix, [install]), ["node_modules"])
  assert.deepEqual(await linkedEntries(gitRunner, fix, [{ ...install, link: false }]), [], "only a linking step's folders count")

  // The agent is told, in its note and in app_status.
  const note = threadEnvironmentInstructions({ app: AppKeySchema.parse("folder-0123456789abcdef"), host: "fix.thread.localhost", port: 20_020, ports: 10, dataDir: join(root, "data"), recipe: { kind: "ready", processes: [], checks: [], linked: ["node_modules"] } })
  assert.match(note, /node_modules link each entry to the main checkout's/)
  assert.match(note, /call app_own_packages/)

  // Mako's own install step doesn't run over the links while the lockfile matches the main checkout's.
  const ran = join(root, "installs.log")
  const recipes = join(root, "recipes")
  const recipe = RecipeSchema.parse({
    // As an install would: never over the links, and making what's missing.
    prepare: [{ ...install, command: `test ! -e node_modules/${LINKED_MARK} && echo "$PWD" >> ${JSON.stringify(ran)} && mkdir -p node_modules/left-pad && { test -e node_modules/left-pad/index.js || echo "module.exports = 'left-pad'" > node_modules/left-pad/index.js; }` }],
    checks: { quick: "node -e \"require('left-pad')\"" },
  })
  const environment = (dataDir: string): ThreadEnvironment => ({ app: AppKeySchema.parse("folder-00000000000000aa"), host: "fix.thread.localhost", port: 20_020, ports: 10, dataDir })
  const saved = await saveDraft(gitRunner, recipes, main, recipe, environment(join(root, "data")), {})
  await publishDraft(await recipePath(gitRunner, recipes, main), environment(join(root, "data")).app, saved.version.version, { at: Date.now(), on: "this Mac", checkout: main, steps: [] })
  const processes = new ThreadProcesses({ root: join(root, "records"), listening: portListening })
  const linking = recipe.prepare.map((step) => ({ ...step, link: true }))
  const tools = (checkout: string) => environmentTools({ git: gitRunner, cwd: () => checkout, environment: async () => environment(join(root, "data")), launchedWith: () => undefined, processes, traces, recipesRoot: recipes, settleMs: 15_000 })
  const inFix = tools(fix)
  assert.match(await inFix.check("c1", "quick"), /passed/i)
  assert.equal(existsSync(ran), false, "no install ran over the links")
  assert.match(await inFix.status("c1"), /node_modules link each entry to the main checkout's\. Call app_own_packages/)
  assert.match(await inFix.status("c1"), /prepare:\n {2}.*: up to date\n/, "a linked checkout whose lockfile matches the main checkout's has nothing to install")

  // Asked first, the checkout gets its own copy and the main checkout's stays as it was.
  const answer = await inFix.ownPackages("c1")
  assert.equal(existsSync(join(modules, LINKED_MARK)), false)
  if (owned.cloned) {
    assert.match(answer, /node_modules is now this checkout's own/)
    assert.ok(lstatSync(join(modules, "left-pad")).isDirectory() && !lstatSync(join(modules, "left-pad")).isSymbolicLink())
    writeFileSync(join(modules, "left-pad", "index.js"), "module.exports = 'changed here'\n")
    assert.equal(readFileSync(join(main, "node_modules", "left-pad", "index.js"), "utf8"), "module.exports = 'left-pad'\n", "a change in the copy stays out of the main checkout")
    assert.equal(readFileSync(join(modules, "@scope", "ui", "index.js"), "utf8"), "module.exports = 'fix ui'\n")
    assert.equal(realpathSync(join(modules, "absolute-ui")), join(fix, "packages", "ui"))
    assert.equal(existsSync(join(modules, ".cache")), false, "taking ownership leaves the main checkout's tool state behind")
  } else {
    assert.match(answer, /^node_modules no longer links to the main checkout's, and is gone here: this volume can't copy them cheaply, so run the install \(.*\) to make it in full before using it\.$/, "never told it has a copy it doesn't")
    assert.equal(existsSync(modules), false)
  }
  assert.match(await inFix.ownPackages("c1"), /its own already/)
  assert.match(await inFix.status("c1"), /\npackages: This checkout's own/)

  // A changed lockfile: Mako makes the folder the checkout's own before its install step runs.
  const bump = worktree("bump", "bump ui")
  await carryOutputs(gitRunner, main, bump, linking)
  assert.deepEqual(await linkedEntries(gitRunner, bump, linking), ["node_modules"])
  writeFileSync(join(bump, "package-lock.json"), "{\"v\":2}\n")
  const inBump = tools(bump)
  assert.match(await inBump.check("c2", "quick"), /passed/i)
  assert.deepEqual(readFileSync(ran, "utf8").trim().split("\n"), [bump], "the install ran once, on the checkout's own copy")
  assert.deepEqual(await linkedEntries(gitRunner, bump, linking), [])
  assert.equal(readFileSync(join(main, "node_modules", "left-pad", "index.js"), "utf8"), "module.exports = 'left-pad'\n")

  // The main checkout is never linked, and owning there changes nothing.
  assert.deepEqual(await ownPackages(gitRunner, main, linking), [])
  assert.equal(existsSync(join(main, "node_modules", LINKED_MARK)), false)

  // A different lockfile prunes only the private clone. An install might have finished here first.
  const lock = (version: string) => JSON.stringify({ packages: {
    "node_modules/left-pad": { version },
    "node_modules/absolute-ui/node_modules/tiny": { version },
  } })
  const installed = worktree("installed", "installed ui")
  const fresh = worktree("fresh", "fresh ui")
  const nested = join(main, "packages", "ui", "node_modules", "tiny", "file")
  write(nested, "original")
  write(join(main, "package-lock.json"), lock("1"))
  const local = join(installed, "node_modules", "left-pad", "file")
  const record = join(installed, "node_modules", ".package-lock.json")
  write(local, "mine")
  write(record, "{}")
  for (const checkout of [installed, fresh]) {
    write(join(checkout, "package-lock.json"), lock("2"))
    await carryOutputs(gitRunner, main, checkout, [install])
  }
  assert.equal(readFileSync(local, "utf8"), "mine")
  assert.equal(readFileSync(record, "utf8"), "{}")
  assert.equal(readFileSync(nested, "utf8"), "original", "cleanup never follows a workspace link into the main checkout")
  assert.equal(existsSync(join(fresh, "node_modules", "left-pad")), false)
  if (owned.cloned) {
    assert.equal(realpathSync(join(fresh, "node_modules", "absolute-ui")), join(fresh, "packages", "ui"))
    const child = worktree("child", "child ui")
    write(join(child, "package-lock.json"), lock("2"))
    await carryOutputs(gitRunner, fresh, child, [{ ...install, link: false }])
    assert.equal(realpathSync(join(child, "node_modules", "absolute-ui")), join(child, "packages", "ui"), "a linked Git checkout can supply a clone too")
  }
  rmSync(join(main, "packages", "ui", "node_modules"), { recursive: true })
  write(join(main, "package-lock.json"), "{\"v\":1}\n")

  // A folder above a nested repository isn't itself an ignored folder, even with Windows separators.
  const project = join(root, "nested")
  const app = join(project, "group", "app")
  write(join(project, "group", "AGENTS.md"), "instructions")
  write(join(app, ".gitignore"), "local/data\nnode_modules/\n")
  write(join(app, "local", "tracked"), "tracked")
  write(join(app, "local", "data"), "copy")
  write(join(app, "local", "node_modules", "pkg", "index.js"), "pkg")
  git(app, "init", "-q", "-b", "main")
  git(app, "add", "local/tracked")
  assert.deepEqual(await ignoredEntries(gitRunner, project), ["group/AGENTS.md", "group/app/local/data", "group/app/local/node_modules"])
  assert.deepEqual(await matchedEntries(gitRunner, project, ["group/app/local/tracked"]), [])

  if (process.platform === "darwin") {
    // Finish a local install during clonefile, after carry has already seen that the path was free.
    const file = join(installed, "local", "data")
    const started = z.object({ process: z.instanceof(ChildProcess) })
    const installDuringClone: ChannelListener = (message) => {
      const child = started.parse(message).process
      queueMicrotask(() => {
        if (child.spawnfile === "/usr/bin/osascript") write(file, "installed")
      })
    }
    subscribe("child_process", installDuringClone)
    try {
      const result = await carryOutputs(gitRunner, app, installed, [{ ...install, inputs: [], outputs: ["local/data"], link: false }])
      assert.equal(readFileSync(file, "utf8"), "installed")
      assert.deepEqual(result.carried, [])
    } finally {
      unsubscribe("child_process", installDuringClone)
      rmSync(join(installed, "local"), { recursive: true, force: true })
    }
  }

  // The destination branch can have a link where the source had a real directory.
  const outside = join(root, "outside")
  mkdirSync(outside)
  symlinkSync(outside, join(installed, "local"), "junction")
  await assert.rejects(carryFiles(gitRunner, app, installed, [{ path: "local/data", link: false }]), /outside this worktree/)
  await assert.rejects(carryOutputs(gitRunner, app, installed, [{ ...install, inputs: [] }]), /outside this worktree/)
  assert.equal(existsSync(join(outside, "data")), false)
  assert.equal(existsSync(join(outside, "node_modules")), false)

  // Proving a draft reads the file system's history under what the links reach in the main checkout:
  // an app that only runs its linked packages passes, one that writes through a link fails, naming the file.
  if (process.platform === "darwin") {
    const history = childHistory()
    const proving = worktree("prove", "prove ui")
    await carryOutputs(gitRunner, main, proving, linking)
    const provingEnvironment = { ...environment(join(root, "data-prove")), app: AppKeySchema.parse("folder-00000000000000bb") }
    mkdirSync(provingEnvironment.dataDir, { recursive: true })
    // app_status is asserted on what the history says (here and below), so it waits for the read, not its 1.5 s budget.
    const inProve = environmentTools({ git: gitRunner, cwd: () => proving, environment: async () => provingEnvironment, launchedWith: () => undefined, processes, traces, recipesRoot: recipes, settleMs: 15_000, history, linkWritesWaitMs: 60_000 })
    const server = (write: boolean) => RecipeSchema.parse({
      ...recipe,
      processes: { web: {
        command: `node -e "require('left-pad'); require('@scope/ui'); ${write ? "require('fs').appendFileSync('node_modules/left-pad/index.js', '// written here\\n');" : ""} require('fs').writeFileSync(process.env.MAKO_THREAD_DATA_DIR + '/up', ''); setInterval(() => {}, 1e9)"`,
        ready: "test -f \"$MAKO_THREAD_DATA_DIR/up\"",
      } },
      verify: { run: "node -e \"require('left-pad')\"" },
    })
    await inProve.save("c3", server(false), "Only reads its packages")
    const clean = await inProve.publish("c3")
    assert.match(clean, /^Published version \d+ in [\d.]+ s: (install passed in [\d.]+ s, )?start passed in [\d.]+ s, verify passed in [\d.]+ s, links passed\./, "running and reading linked packages writes nothing through them")
    assert.deepEqual(await linkedEntries(gitRunner, proving, linking), ["node_modules"], "the proof ran on the links")
    await inProve.stop("c3")
    rmSync(join(provingEnvironment.dataDir, "up"), { force: true })
    await inProve.save("c3", server(true), "Writes into a package")
    const dirty = await inProve.publish("c3")
    assert.match(dirty, /while it was proven, node_modules\/left-pad\/index\.js changed in the main checkout \(.*\/shop\), inside what the recipe links, through this checkout's links or another worktree's\./, dirty)
    assert.match(dirty, /Set "link": false/)
    assert.match(parseYaml(await inProve.status("c3")).writesThroughLinks, /^Since this app came up, node_modules\/left-pad\/index\.js changed in the main checkout/, "app_status says so while the app runs")
    await inProve.stop("c3")
    // A history that lost events there, or a fseventsd restart since the app came up, can't prove nothing wrote: said, never passed.
    // Its reads take 2 s, past app_status's 1.5 s budget, as a loaded machine's did: app_status waits for what it's asserted on.
    const losing: FileHistory = { mark: () => history.mark(), since: async (mark, roots, options) => {
      await new Promise((settle) => setTimeout(settle, 2_000))
      return { ...(await history.since(mark, roots, options)), lost: [...roots] }
    } }
    const inLost = environmentTools({ git: gitRunner, cwd: () => proving, environment: async () => provingEnvironment, launchedWith: () => undefined, processes, traces, recipesRoot: recipes, settleMs: 15_000, history: losing, linkWritesWaitMs: 60_000 })
    rmSync(join(provingEnvironment.dataDir, "up"), { force: true })
    await inLost.save("c4", RecipeSchema.parse({ ...server(false), verify: { run: "node -e \"require('@scope/ui')\"" } }), "Only reads its packages, with the history incomplete")
    const unproven = await inLost.publish("c4")
    assert.match(unproven, /macOS's file-change history lost events in the main checkout \(.*\/shop\), so Mako can't tell whether anything wrote through the links/, unproven)
    assert.match(parseYaml(await inLost.status("c4")).writesThroughLinks, /lost events in the main checkout .* whether anything wrote through the links isn't known/, "app_status says so too")
    await inLost.stop("c4")
  }
  console.log("package links: each package linked, not copied, with workspace packages, .bin and caches this checkout's own; the agent told; no install over the links; owned on request or before a changed lockfile's install, leaving the main checkout's packages as they were; any outputs link entry by entry; a proof that writes through the links fails, one that only runs them passes, and one whose history lost events says links weren't checked")
} finally {
  await reap()
  rmSync(root, { recursive: true, force: true })
}
