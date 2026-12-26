import "./lib/harness-launch-guard.mjs"
import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { CheckoutBuilder, prepareCheckout } from "../electron/windows-checkout.js"
import { hostCommand } from "@mako/host/base/host-command"

const home = await realpath(await mkdtemp(join(tmpdir(), "checkout update ")))
const source = join(home, "original")
const builds = join(home, "builds")
const remote = join(home, "official")
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_CONFIG_GLOBAL: join(home, "empty"), GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" },
}).trim()
const commit = () => git(remote, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-am", "Version")
try {
  await mkdir(builds)
  await mkdir(remote)
  git(remote, "init", "-b", "main")
  const pkg = { name: "candidate", version: "0.0.1", main: "dist-electron/entry.js" }
  await writeFile(join(remote, "package.json"), JSON.stringify({ ...pkg, scripts: { postinstall: "node -e \"process.exit(1)\"", build: "node build.mjs" } }))
  await writeFile(join(remote, "package-lock.json"), JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { "": pkg } }))
  await writeFile(join(remote, ".gitignore"), "dist/\ndist-electron/\nnode_modules/\npackages/host/dist/\n")
  await writeFile(join(remote, "build.mjs"), `
    import { mkdirSync, writeFileSync } from "node:fs"
    import { dirname } from "node:path"
    for (const path of ["dist-electron/entry.js","dist-electron/client-main.js","dist-electron/preload.cjs",
      "packages/host/dist/mako-host.js","dist/index.html","dist/assets/index-test.js","node_modules/electron/dist/electron.exe"]) {
      mkdirSync(dirname(path), {recursive:true})
      writeFileSync(path, "// fixture")
    }
    writeFileSync("dist/index.html", '<script src="./assets/index-test.js"></script>')
    writeFileSync("dist-electron/entry.js", 'const fs=require("node:fs");if(process.argv[2]!=="--mako-prod")process.exit(2);console.log(fs.readFileSync(process.env.TEST_PROFILE,"utf8"))')
  `)
  await writeFile(join(remote, "file"), "base")
  git(remote, "add", ".")
  commit()
  git(home, "clone", remote, source)
  await writeFile(join(source, "file"), "staged")
  git(source, "add", "file")
  await writeFile(join(source, "file"), "unstaged")
  await writeFile(join(source, "other"), "untracked")
  const original = git(source, "status", "--porcelain")
  await writeFile(join(remote, "file"), "new")
  commit()
  const revision = git(remote, "rev-parse", "HEAD")
  let moved = false, fail = false, installs = 0, probes = 0
  const run: NonNullable<Parameters<typeof prepareCheckout>[4]> = async (file, args, { cwd, env }) => {
    assert.equal(env.GIT_ALLOW_PROTOCOL, "https")
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1")
    for (const key of ["MAKO_CLOUD_URL", "GIT_DIR", "NODE_OPTIONS", "NODE_PATH", "ELECTRON_MIRROR"]) assert.ok(!(key in env))
    if (args.includes("ls-remote") || args.includes("clone")) {
      const index = args.indexOf("https://github.com/Verbiflow/mako.git")
      assert.ok(index >= 0)
      args[index] = pathToFileURL(remote).href
      if (moved && args.includes("ls-remote")) return "a".repeat(40) + "\trefs/heads/main"
    }
    if (args.includes("ci")) {
      assert.ok(args.includes("--ignore-scripts"))
      installs++
      if (fail) throw new Error("Test build failure")
    }
    // The tiny fixture has no Electron. Exercise the probe with Node, never the person's app.
    if (args[0] === "-p") return "Downloading Electron binary...\r\n" + join(cwd, "node_modules/electron/dist/electron.exe")
    if (args[0] === "--check") {
      assert.equal(env.ELECTRON_RUN_AS_NODE, "1")
      probes++
      file = process.execPath
    }
    const node = args[0]?.endsWith("npm-cli.js")
    if (node && process.platform !== "win32") {
      args[0] = join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js")
      env.npm_config_script_shell = "/bin/sh"
    }
    const { stdout } = await hostCommand(file, args, { cwd, env: { ...env, GIT_ALLOW_PROTOCOL: "file", npm_config_offline: "true" }, windowsHide: true })
    return stdout.trim()
  }
  const builder = new CheckoutBuilder(source, "original.exe", builds, run)
  const yes = async () => true
  const no = async () => false
  let restarts = 0
  const restart = async (arm: () => void) => { arm(); restarts++ }
  assert.equal((await builder.request("build", no, restart)).kind, "idle")
  git(source, "config", "filter.something.clean", "invalid")
  assert.equal((await builder.request("build", yes, restart)).kind, "error")
  git(source, "config", "--remove-section", "filter.something")
  moved = true
  assert.equal((await builder.request("build", yes, restart)).kind, "error")
  assert.equal(installs, 0)
  moved = false
  fail = true
  assert.equal((await builder.request("build", yes, restart)).kind, "error")
  assert.deepEqual(await readdir(builds), [])
  fail = false
  const first = builder.request("build", async (_message, detail) => detail.includes(revision) && detail.includes("2 changed paths") && detail.includes("other"), restart)
  const duplicate = builder.request("build", no, restart)
  const built = await first
  assert.deepEqual(built, await duplicate)
  assert.equal(built.kind, "ready")
  assert.equal(installs, 2)
  assert.equal(probes, 1)
  const receipt = JSON.parse(await readFile(join(dirname(built.root), "launch.json"), "utf8"))
  assert.deepEqual(receipt.previous.args, [source, "--mako-prod"])
  assert.equal(receipt.profile, "default")
  await builder.request("switch", no, restart)
  assert.equal(builder.take(), undefined)
  await builder.request("switch", yes, async (arm) => {
    assert.equal(builder.take(), undefined)
    arm()
    throw new Error("Draft unavailable")
  })
  assert.equal(builder.take(), undefined)
  await builder.request("switch", yes, restart)
  builder.cancel()
  assert.equal(builder.take(), undefined)
  await builder.request("switch", yes, restart)
  const next = await builder.take()
  assert.ok(next)
  assert.deepEqual(next, receipt.launch)
  const profile = join(home, "synthetic profile")
  await writeFile(profile, "same profile")
  const reopened = await hostCommand(process.execPath, next.args, { cwd: source, env: { TEST_PROFILE: profile }, windowsHide: true })
  assert.equal(reopened.stdout.trim(), "same profile")
  assert.equal(builder.take(), undefined)
  await builder.request("switch", yes, restart)
  await writeFile(join(built.root, "dist/assets/index-test.js"), "// changed")
  await assert.rejects(async () => builder.take(), /Build changed/)
  assert.equal((await builder.request("switch", yes, restart)).kind, "error")
  assert.equal(restarts, 3)
  assert.equal(git(source, "status", "--porcelain"), original)
  assert.equal(git(source, "show", ":file"), "staged")
  assert.equal(await readFile(join(source, "file"), "utf8"), "unstaged")
  assert.equal(await readFile(join(source, "other"), "utf8"), "untracked")
  console.log("PASS: offline checkout, revision race, canceled review, failed install, duplicate build, profile, cancellation, one switch, tamper refusal, dirty original")
} finally {
  await rm(home, { recursive: true, force: true })
}
