import "./lib/scratch-git.mjs"
import "./test-copy-install-seed.ts"
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { installKey, npmInstallMatches, SharedInstalls } from "@mako/host/workspaces/shared-installs"
import { disk } from "@mako/host/base/physical-files"
import { carryOutputs, LINKED_MARK, matchedEntries } from "@mako/host/workspaces/worktree-carry"
import { installsDue } from "@mako/host/workspaces/checkout-install"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { environmentTools } from "@mako/host/workspaces/environment-tools"
import { portListening } from "@mako/host/workspaces/thread-environment"
import { ThreadProcesses } from "@mako/host/workspaces/thread-processes"
import { publishDraft, recipePath, RecipeSchema, saveDraft } from "@mako/host/workspaces/thread-recipe"
import { TraceRefresh } from "@mako/host/workspaces/app-probe"
import { reapApps } from "./lib/reap-apps.ts"
import { LinkWrites } from "@mako/host/workspaces/link-writes"
import { childBackend } from "@mako/host/workspaces/watch-backend"

/**
 * Shared installs: a checkout's linked packages are the install of its own lockfile, never whatever the main checkout
 * last installed. One install per key, built once from the nearest one and the step's own command, linked by every
 * checkout with that key, swapped in whole when the lockfile changes, never changed after, and removed once unused.
 */

const gitRunner = new Git()
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-shared-installs-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim()
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}
const main = join(root, "shop")
const ran = join(root, "ran.log")
const store = join(root, "store")

/**
 * The project's install, standing in for npm without a network: it writes each locked package that isn't already
 * there at its version, links workspaces, and records what it installed as npm does, so a catch-up writes only what
 * changed. Every package it writes is logged.
 */
const INSTALLER = `
const fs = require("node:fs"), path = require("node:path")
if (process.env.INSTALL_FAIL) { console.error("registry unreachable"); process.exit(3) }
if (process.platform !== "win32" && fs.readFileSync("line\\nbreak", "utf8") !== "input") throw Error("missing staged input")
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"))
fs.mkdirSync("node_modules/.bin", { recursive: true })
for (const [name, entry] of Object.entries(lock.packages)) {
  if (!name.startsWith("node_modules/")) continue
  if (entry.link) {
    fs.rmSync(name, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(name), { recursive: true })
    // As npm links a workspace: a relative link, or on Windows a junction.
    if (process.platform === "win32") fs.symlinkSync(path.resolve(entry.resolved), name, "junction")
    else fs.symlinkSync(path.relative(path.dirname(name), entry.resolved), name)
    continue
  }
  let have
  try { have = JSON.parse(fs.readFileSync(path.join(name, "package.json"), "utf8")).version } catch {}
  if (have === entry.version) continue
  fs.rmSync(name, { recursive: true, force: true })
  fs.mkdirSync(name, { recursive: true })
  fs.writeFileSync(path.join(name, "package.json"), JSON.stringify({ name: name.slice(13), version: entry.version }))
  fs.writeFileSync(path.join(name, "index.js"), "module.exports = " + JSON.stringify(entry.version) + "\\n")
  fs.appendFileSync(process.env.INSTALL_LOG, fs.realpathSync(process.cwd()) + " " + name + "@" + entry.version + "\\n")
}
fs.rmSync("node_modules/.bin/left-pad", { force: true })
// npm writes a shim file on Windows, where a symbolic link needs Developer Mode.
if (process.platform === "win32") fs.writeFileSync("node_modules/.bin/left-pad", "../left-pad/index.js")
else fs.symlinkSync("../left-pad/index.js", "node_modules/.bin/left-pad")
fs.writeFileSync("node_modules/.package-lock.json", JSON.stringify({ packages: Object.fromEntries(Object.entries(lock.packages).filter(([name, entry]) => name.startsWith("node_modules/") && !entry.optional)) }))
`

const lockfile = (packages: Record<string, string>) => JSON.stringify({
  packages: {
    "": { name: "shop", workspaces: ["packages/*"] },
    "packages/ui": { name: "@shop/ui" },
    "node_modules/@shop/ui": { resolved: "packages/ui", link: true },
    ...Object.fromEntries(Object.entries(packages).map(([name, version]) => [`node_modules/${name}`, { version, integrity: `sha-${name}-${version}` }])),
  },
}, null, 1)

mkdirSync(main)
git(main, "init", "-q", "-b", "main")
// The fixture writes the main checkout's files by hand; Git on Windows would check out worktrees' with other line endings.
git(main, "config", "core.autocrlf", "false")
write(join(main, ".gitignore"), "node_modules/\n")
write(join(main, "package.json"), JSON.stringify({ name: "shop", workspaces: ["packages/*"], scripts: { postinstall: "node install.cjs" } }))
write(join(main, "install.cjs"), INSTALLER)
if (process.platform !== "win32") write(join(main, "line\nbreak"), "input")
write(join(main, "packages", "ui", "package.json"), JSON.stringify({ name: "@shop/ui", description: "the shop's components" }))
write(join(main, "packages", "ui", "index.js"), "module.exports = 'main ui'\n")
write(join(main, "package-lock.json"), lockfile({ "left-pad": "1.0.0", "right-pad": "2.0.0" }))
git(main, "add", "-A")
git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
const step = { command: "node install.cjs", inputs: ["package-lock.json"], outputs: ["**/node_modules"], link: true }
const env = () => ({ ...process.env, INSTALL_LOG: ran })
/** The project's install run by hand in `cwd`, as a person runs it in their own checkout. */
const installHere = (cwd: string) => execFileSync(process.execPath, ["install.cjs"], { cwd, env: env(), stdio: ["ignore", "pipe", "pipe"] })
/** Whether `path` leads into `folder`, by where it really is: a link's text differs between platforms. */
const reaches = (path: string, folder: string) => realpathSync(path).startsWith(`${realpathSync(folder)}${sep}`)
const worktree = (name: string) => {
  const path = join(root, name)
  git(main, "worktree", "add", "-q", "--detach", path)
  write(join(path, "packages", "ui", "index.js"), `module.exports = '${name} ui'\n`)
  return path
}
/**
 * An Electron archive with one file. Under Electron's Node (the host's runtime) `node:fs` reads one as a folder and
 * can't remove a tree holding it, which every `node_modules/electron` does. Run this file with `ELECTRON_RUN_AS_NODE=1`
 * and Electron's binary (`--import tsx`) to hold the removals to that.
 */
const asar = () => {
  const json = Buffer.from(JSON.stringify({ files: { "index.js": { size: 1, offset: "0" } } }))
  const header = Buffer.alloc(8 + Math.ceil(json.length / 4) * 4)
  header.writeUInt32LE(header.length - 4, 0)
  header.writeUInt32LE(json.length, 4)
  json.copy(header, 8)
  const size = Buffer.alloc(8)
  size.writeUInt32LE(4, 0)
  size.writeUInt32LE(header.length, 4)
  return Buffer.concat([size, header, Buffer.from("x")])
}
const builds = () => readFileSync(ran, "utf8").split("\n").filter(Boolean)
/** What `require(name)` gives in `checkout`, asked of a new process: this one caches how it resolved a name. */
const version = (checkout: string, name: string) => execFileSync(process.execPath, ["-p", `require(${JSON.stringify(name)})`], { cwd: checkout }).toString().trim()

const processes = new ThreadProcesses({ root: join(root, "records"), listening: portListening })
const reap = reapApps(processes)
try {
  // The main checkout installed once, then pulled forward to a new lockfile without installing again.
  installHere(main)
  // The package the new lockfile changes holds an archive, as `electron` does: the build takes it out of its seed.
  disk.writeFileSync(join(main, "node_modules", "left-pad", "app.asar"), asar())
  write(join(main, "package-lock.json"), lockfile({ "left-pad": "1.1.0", "right-pad": "2.0.0" }))
  git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "left-pad 1.1.0")
  assert.equal(await npmInstallMatches(join(main, "package-lock.json"), join(main, "node_modules")), false, "npm's record shows the main checkout's install is behind its lockfile")
  writeFileSync(ran, "")

  // Keys: the same inputs share one; a lockfile, an install field or the install's own script makes another.
  const a = worktree("a")
  const b = worktree("b")
  const key = await installKey(gitRunner, a, step)
  assert.equal(await installKey(gitRunner, b, step), key, "two checkouts of one commit share a key")
  assert.equal(await installKey(gitRunner, main, step), key, "the main checkout's inputs say the same, whatever it installed")
  const probe = worktree("probe")
  write(join(probe, "packages", "ui", "package.json"), JSON.stringify({ name: "@shop/ui", description: "reworded" }))
  assert.equal(await installKey(gitRunner, probe, step), key, "a manifest field no install reads changes nothing")
  write(join(probe, "packages", "ui", "package.json"), JSON.stringify({ name: "@shop/ui", dependencies: { "left-pad": "^1" } }))
  const withDependency = await installKey(gitRunner, probe, step)
  assert.notEqual(withDependency, key, "a workspace's dependencies are part of the key")
  write(join(probe, "install.cjs"), `${INSTALLER}\n// patched differently\n`)
  assert.notEqual(await installKey(gitRunner, probe, step), withDependency, "so is the script the install runs")

  // A worktree linked to the stale main checkout, as one made before shared installs was.
  await carryOutputs(gitRunner, main, a, [step])
  assert.equal(version(a, "left-pad"), "1.0.0", "linked to the main checkout, it runs the old package")
  const installs = new SharedInstalls(store, { env })
  assert.equal(await installs.fits(gitRunner, a, step), false, "detected: its links don't hold its lockfile's install")
  assert.equal((await installsDue(gitRunner, a, [step], {}, installs)).length, 1, "so its install step is due")
  write(join(a, "node_modules", ".vite", "deps.json"), "{\"cached\":true}")

  // A folder the person set aside beside the main checkout's packages is no output of this install.
  write(join(main, "node_modules.old", "left-pad", "node_modules", "stray", "index.js"), "module.exports = 'stray'\n")
  assert.ok((await matchedEntries(gitRunner, main, step.outputs)).includes("node_modules.old/left-pad/node_modules"), "the seed's own listing names it")
  // A build stopped part way left its folder, an archive in it: the next build clears it.
  mkdirSync(join(store, key, "node_modules", "electron"), { recursive: true })
  disk.writeFileSync(join(store, key, "node_modules", "electron", "default_app.asar"), asar())
  const first = await installs.fit(gitRunner, a, step, [main])
  assert.equal(first.kind, "linked", JSON.stringify(first))
  assert.ok(first.kind === "linked" && first.built, "the first checkout of a key builds its install")
  assert.equal(version(a, "left-pad"), "1.1.0", "now it runs the package its lockfile names")
  assert.equal(version(a, "@shop/ui"), "a ui", "its workspace packages are still its own")
  assert.ok(reaches(join(a, "node_modules", "left-pad"), join(store, key)), "each package links into the shared install")
  assert.equal(readFileSync(join(a, "node_modules", ".vite", "deps.json"), "utf8"), "{\"cached\":true}", "its own caches came along")
  if (process.platform !== "win32") assert.equal(readlinkSync(join(a, "node_modules", ".bin", "left-pad")), "../left-pad/index.js")
  else assert.equal(readFileSync(join(a, "node_modules", ".bin", "left-pad"), "utf8"), "../left-pad/index.js", "a shim file is linked as it is")
  assert.deepEqual(builds(), [`${join(store, key)} node_modules/left-pad@1.1.0`], "the build cloned the main checkout's packages and caught up only the one that changed")
  assert.equal(version(main, "left-pad"), "1.0.0", "the main checkout's own install is untouched")
  assert.ok(disk.existsSync(join(main, "node_modules", "left-pad", "app.asar")) && !disk.existsSync(join(store, key, "node_modules", "left-pad", "app.asar")), "the changed package went whole, its archive too")
  assert.ok(!disk.existsSync(join(store, key, "node_modules", "electron")), "and nothing of the stopped build stayed")
  assert.deepEqual(readdirSync(join(store, key)).sort(), [".mako-install.json", ".users", "node_modules", "package-lock.json"], "only the outputs and inputs stay in the install")
  assert.deepEqual(first.kind === "linked" ? first.entries : [], ["node_modules"], "nothing from the folder set aside")
  rmSync(join(main, "node_modules.old"), { recursive: true })
  assert.equal(await installs.fits(gitRunner, a, step), true)
  assert.equal((await installsDue(gitRunner, a, [step], {}, installs)).length, 0, "nothing is due once it fits")

  // The next checkout of the same key links the same install, in milliseconds, with nothing run.
  const began = performance.now()
  const second = await installs.fit(gitRunner, b, step, [main])
  const linkMs = performance.now() - began
  assert.ok(second.kind === "linked" && !second.built, "a second checkout of the key doesn't build")
  assert.ok(linkMs < 2_000, `linking took ${Math.round(linkMs)} ms`)
  assert.equal(builds().length, 1)
  assert.equal(version(b, "@shop/ui"), "b ui")
  assert.equal((await installs.fit(gitRunner, b, step, [main])).kind, "current", "asked again, it already fits")

  // A lockfile change in one checkout: a new install beside the old, the checkout pointed at it, the others untouched.
  const oldInstall = join(store, key, "node_modules", "right-pad", "index.js")
  write(join(a, "package-lock.json"), lockfile({ "left-pad": "1.1.0", "right-pad": "3.0.0", "is-even": "1.0.0" }))
  const moved = await installs.fit(gitRunner, a, step, [main])
  assert.ok(moved.kind === "linked" && moved.built && moved.key !== key)
  assert.equal(version(a, "right-pad"), "3.0.0")
  assert.equal(version(a, "is-even"), "1.0.0")
  assert.deepEqual(builds().slice(1).sort(), [`${join(store, moved.kind === "linked" ? moved.key : "")} node_modules/is-even@1.0.0`, `${join(store, moved.kind === "linked" ? moved.key : "")} node_modules/right-pad@3.0.0`], "seeded from the install it had, so only what changed was written")
  assert.equal(version(b, "right-pad"), "2.0.0", "the other checkout keeps its install")
  assert.equal(readFileSync(oldInstall, "utf8"), "module.exports = \"2.0.0\"\n", "and the old install wasn't changed under it")

  // A checkout that owns its packages is left to its own install.
  const own = worktree("own")
  installHere(own)
  assert.deepEqual(await installs.fit(gitRunner, own, step, [main]), { kind: "own" })
  assert.ok(!existsSync(join(own, "node_modules", LINKED_MARK)))

  // Two checkouts asking for one new key at once share one build.
  const c = worktree("c")
  const d = worktree("d")
  for (const path of [c, d]) write(join(path, "package-lock.json"), lockfile({ "left-pad": "1.2.0", "right-pad": "2.0.0" }))
  const before = builds().length
  const [fitC, fitD] = await Promise.all([installs.fit(gitRunner, c, step, [main]), installs.fit(gitRunner, d, step, [main])])
  assert.equal(fitC.kind, "linked")
  assert.equal(fitD.kind, "linked")
  assert.equal(builds().length, before + 1, "one build for both")
  assert.equal(version(c, "left-pad"), "1.2.0")
  assert.equal(version(d, "left-pad"), "1.2.0")

  // Another host building the same key: asked without waiting, the checkout is told it's being built.
  const e = worktree("e")
  write(join(e, "package-lock.json"), lockfile({ "left-pad": "1.3.0", "right-pad": "2.0.0" }))
  const eKey = await installKey(gitRunner, e, step)
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
  mkdirSync(join(store, `${eKey}.lock`))
  writeFileSync(join(store, `${eKey}.lock`, "owner.json"), JSON.stringify({ pid: holder.pid, at: Date.now() }))
  const busy = await installs.fit(gitRunner, e, step, [main])
  assert.equal(busy.kind, "building", "another host holds the build")
  holder.kill()
  await new Promise((resolve) => holder.once("exit", resolve))
  assert.equal((await installs.fit(gitRunner, e, step, [main])).kind, "linked", "a lock whose holder is gone is taken over")
  assert.equal(version(e, "left-pad"), "1.3.0")

  // A build that fails leaves nothing behind and the checkout's links as they were.
  const failing = new SharedInstalls(store, { env: () => ({ ...env(), INSTALL_FAIL: "1" }) })
  write(join(b, "package-lock.json"), lockfile({ "left-pad": "9.9.9", "right-pad": "2.0.0" }))
  const failed = await failing.fit(gitRunner, b, step, [main])
  assert.equal(failed.kind, "failed")
  assert.match(failed.kind === "failed" ? failed.why : "", /registry unreachable/, "the failure carries the install's own words")
  assert.ok(!existsSync(join(store, failed.kind === "failed" ? failed.key : "")), "no half-built install is left")
  assert.equal(version(b, "left-pad"), "1.1.0", "its links still reach the install it had")
  git(b, "checkout", "--", "package-lock.json")

  // Cleanup: an install no checkout links to goes once it has been unused for the keep time; one in use stays.
  let now = Date.now()
  const aging = new SharedInstalls(store, { env, now: () => now })
  assert.deepEqual(await aging.prune(), [], "nothing just used goes")
  rmSync(e, { recursive: true, force: true })
  write(join(c, "package-lock.json"), lockfile({ "left-pad": "1.1.0", "right-pad": "2.0.0" }))
  assert.equal((await installs.fit(gitRunner, c, step, [main])).kind, "linked")
  mkdirSync(join(store, "0".repeat(32)))
  now += 4 * 24 * 60 * 60_000
  const removed = await aging.prune()
  assert.deepEqual(removed.sort(), [eKey, "0".repeat(32)].sort(), "the gone checkout's install, and a folder a stopped build left")
  assert.ok(existsSync(join(store, key)), "the install a and b no longer both use, but b and c do, stays")
  assert.equal(version(d, "left-pad"), "1.2.0", "d's install stays: d still links to it")
  assert.deepEqual((await aging.users(key)).sort(), [b, c].sort())

  // A new worktree's carry links the shared install of its key straight away, never the stale main checkout's.
  const fresh = worktree("fresh")
  const setup = { prepared: async () => ({ done: {} }), savePrepared: async () => {}, installs }
  const carried = await carryOutputs(gitRunner, main, fresh, [step], setup)
  assert.deepEqual(carried.carried.map((entry) => entry.entries), [["node_modules"]])
  assert.equal(version(fresh, "left-pad"), "1.1.0", "a fresh worktree runs its lockfile's packages")
  assert.ok(lstatSync(join(fresh, "node_modules", "left-pad")).isSymbolicLink())

  // Through the app tools: a check in a worktree linked to the stale main checkout links its own install first, and
  // runs no install in the checkout itself.
  const recipes = join(root, "recipes")
  const recipe = RecipeSchema.parse({ prepare: [{ ...step, command: process.platform === "win32" ? `if exist .git (exit 1) else ${step.command}` : `test ! -e .git && ${step.command}` }], checks: { quick: "node -e \"if (require('left-pad') !== '1.1.0') process.exit(1)\"" } })
  const environment = (dataDir: string): ThreadEnvironment => ({ app: AppKeySchema.parse("folder-00000000000000cc"), host: "g.thread.localhost", port: 20_030, ports: 10, dataDir })
  const saved = await saveDraft(gitRunner, recipes, main, recipe, environment(join(root, "data")), {})
  await publishDraft(await recipePath(gitRunner, recipes, main), environment(join(root, "data")).app, saved.version.version, { at: Date.now(), on: "this Mac", checkout: main, steps: [] })
  const g = worktree("g")
  await carryOutputs(gitRunner, main, g, recipe.prepare)
  assert.equal(version(g, "left-pad"), "1.0.0", "linked to the stale main checkout, as before")
  const tools = environmentTools({ git: gitRunner, cwd: () => g, environment: async () => environment(join(root, "data")), launchedWith: () => undefined, processes, traces: new TraceRefresh(), recipesRoot: recipes, settleMs: 15_000, installs })
  assert.match(await tools.status("c1"), /links the shared install of its inputs before the next start or check/, "app_status says the packages don't fit yet")
  assert.match(await tools.status("c1"), /package-lock\.json changed since they were linked/)
  const recipeKey = await installKey(gitRunner, g, recipe.prepare[0]!)
  const beforeCheck = builds().length
  assert.match(await tools.check("c1", "quick"), /passed/i, "the check ran on the packages its lockfile names")
  assert.equal(builds().length, beforeCheck + 1, "the recipe's command is another key, built once in the store")
  assert.ok(builds().at(-1)!.startsWith(`${join(store, recipeKey)} `), "in the shared install, not the checkout")
  assert.ok(reaches(join(g, "node_modules", "left-pad"), join(store, recipeKey)))
  assert.match(await tools.status("c1"), /: up to date\n/)
  assert.match(await tools.check("c1", "quick"), /passed/i)
  assert.equal(builds().length, beforeCheck + 1, "nothing more to install once it fits")

  // A write through a checkout's links into its shared install is heard there, not looked for in the main checkout.
  if (process.platform === "darwin") {
    const writes = new LinkWrites(childBackend())
    const app = AppKeySchema.parse("folder-00000000000000dd")
    await writes.begin(app, [
      { root: main, entries: [] },
      { root: installs.folder(recipeKey), entries: [{ entry: "node_modules", folder: true }] },
    ])
    writeFileSync(join(g, "node_modules", "left-pad", "index.js"), "module.exports = 'written through the link'\n")
    let written = await writes.written(app)
    for (let tries = 0; tries < 40 && !written?.paths.length; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      written = await writes.written(app)
    }
    writes.end(app)
    assert.equal(written?.root, installs.folder(recipeKey), "the write is reported in the shared install")
    assert.deepEqual(written?.paths, ["node_modules/left-pad/index.js"])
  }

  console.log("shared installs: a checkout's packages are its own lockfile's, detected by key, built once per key from the nearest install, linked in milliseconds by the next checkout, swapped whole on a lockfile change with other checkouts and the old install untouched, one build for concurrent asks, a busy or stale lock handled, a failed build leaving nothing, unused installs removed, and a fresh worktree linked to its own")
} finally {
  await reap()
  rmSync(root, { recursive: true, force: true })
}
