/**
 * The launch guard's seal (`scripts/lib/harness-seal.mjs`): a test's process tree runs in a home of its own, and each
 * harness's sign-in variables follow that home, so a harness it starts, however it's started, finds no account of the
 * person's. Stand-ins only: nothing here runs a harness or reads the person's home, keychain or harness folders.
 */
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { basename, delimiter, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { SEAL_FILE, STARTS_THE_APP, inertScript, sealDeclarations } from "./generate-harness-seal.ts"
import { HARNESS_FOLDERS } from "./lib/sealed-profile.ts"
import * as hostList from "@mako/host/harnesses/harness-list"
import { harnessList } from "./lib/harness-declarations.mjs"
import { shimsFolder } from "./lib/harness-launch-check.mjs"
import { findExecutable, resolveExecutable } from "@mako/host/base/executable"
import { LAUNCH_GUARD_SHIMS } from "@mako/host/base/sealed-host"
import { packageTestReach } from "./lib/package-test-graph.mjs"
import { NOT_TESTS, firstImportsGuard, startsAProcess, workflowEntries } from "./lib/workflow-entries.mjs"
import { MARKER_VARIABLE, allowed, harnessCommands, inertHere, installTop, namedByScript, sealAt, sealChild, sealRefusal } from "./lib/harness-seal.mjs"
import { z } from "zod"

/** What the npm probe prints: its seal marker, home and NODE_OPTIONS, and what the Node it starts said. */
const Probe = z.object({ marker: z.string().nullable(), home: z.string(), options: z.string(), child: z.string(), sealed: z.string().nullable(), codexHome: z.string().nullable(), key: z.string().nullable() })
/** What a worker thread and its own thread say of their seal: its marker, and their home. */
const SealAndHome = z.tuple([z.string().nullable(), z.string().nullable()])
/** What the B1 driver prints for each line: the stand-in it reached (its name, home, what it found and the key it saw), if any. */
const Reached = z.object({ line: z.string(), status: z.number().nullable(), reached: z.object({ who: z.string(), home: z.string(), found: z.string(), key: z.string() }).nullable(), stderr: z.string() })
const { HARNESSES } = hostList
const lastLine = (output: string) => JSON.parse(output.trim().split("\n").at(-1) ?? "null")

// The declarations the seal reads are each harness's own, and current.
{
  assert.equal(readFileSync(SEAL_FILE, "utf8"), `${JSON.stringify(sealDeclarations(), null, 2)}\n`, "harness-seal.json is current: npm run generate:host-inputs")
  const { noAccount } = sealDeclarations()
  assert.deepEqual(noAccount.find(({ variable }) => variable === "CLAUDE_SECURESTORAGE_CONFIG_DIR"), { variable: "CLAUDE_SECURESTORAGE_CONFIG_DIR", kind: "home", from: "CLAUDE_CONFIG_DIR", inHome: [".claude"] }, "Claude's sign-in scope follows its config folder first")
  for (const name of ["CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_SQLITE_HOME", "CLOUDSDK_CONFIG"]) assert.ok(HARNESS_FOLDERS.includes(name), `${name} is a harness folder a sandbox must keep inside itself`)
  console.log(`The seal reads ${sealDeclarations().folders.length} folders and ${noAccount.length} other variables from the harnesses' own declarations`)
}

// The allow-list and the rules a launch gets, on a fixture person P in the temporary folder: what a test may name is
// its roots, never P's home or folders, compared by real path.
{
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-seal-test-")))
  const person = join(scratch, "P")
  mkdirSync(join(person, ".claude"), { recursive: true })
  for (const folder of [".cargo", ".rustup"]) mkdirSync(join(person, folder))
  const env: NodeJS.ProcessEnv = { HOME: person, MAKO_PERSON_HOME: person, PATH: process.env.PATH, ANTHROPIC_API_KEY: "fake", CLAUDE_CONFIG_DIR: join(person, ".claude"), CODEX_HOME: join(person, ".codex"), SSH_AUTH_SOCK: join(person, "agent"), OPENCODE_DB: ":memory:", ZDOTDIR: person, MAKO_DATA_ROOT: join(person, ".mako"), MAKO_SESSION_ID: "a-session" }
  const seal = installTop(env, "test-credential-seal.ts")
  try {
    // The top: its home sealed, P's sign-ins out of its environment.
    assert.equal(env.HOME, seal.home)
    for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "SSH_AUTH_SOCK", "ZDOTDIR", "MAKO_DATA_ROOT", "MAKO_SESSION_ID"]) assert.equal(env[name], undefined, `${name} is taken out at the top`)
    assert.equal(env.CODEX_HOME, join(seal.home, ".codex"), "a folder a launch must name is the sealed home's")
    assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, join(seal.home, ".claude"), "Claude's sign-in scope is the sealed home's")
    assert.equal(env.OPENCODE_DB, ":memory:", "a file variable that names no file stays")
    // Rust's toolchains and crates hold no sign-in: a build under the seal finds them where they were.
    assert.deepEqual([env.CARGO_HOME, env.RUSTUP_HOME], [join(person, ".cargo"), join(person, ".rustup")], "cargo and rustup keep their homes")
    assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1")
    assert.equal(env[MARKER_VARIABLE], seal.marker)

    // The table: the deepest boundary decides, and a person's wins a tie.
    assert.ok(allowed(join(seal.home, ".codex"), seal), "the sealed home's folders")
    assert.ok(allowed(join(scratch, "box", "home"), seal), "a sandbox in the temporary folder")
    assert.ok(!allowed(join(person, ".claude"), seal), "P's own folder, though the temporary folder holds it")
    assert.ok(!allowed(person, seal), "P's home")
    assert.ok(!allowed(join(userInfo().homedir, ".claude"), seal), "the person's own, whatever seal.json says")
    // By real path (M2): the temporary folder by either of its names, and /tmp (S-B).
    const other = tmpdir().startsWith("/private/") ? tmpdir().slice("/private".length) : tmpdir().startsWith("/var/") ? `/private${tmpdir()}` : undefined
    if (other) assert.ok(allowed(join(other, "x"), seal) && allowed(join(realpathSync(tmpdir()), "x"), seal), "the temporary folder by its link and by its real path")
    if (process.platform !== "win32") assert.ok(allowed(join(realpathSync("/tmp"), "mako-sdl-x"), seal) && allowed("/tmp/mako-sdl-x", seal), "a home under /tmp, as the daemon tests make")
    symlinkSync(person, join(scratch, "link-to-P"))
    assert.ok(!allowed(join(scratch, "link-to-P", ".claude"), seal), "a link in a root to P's folder is P's")
    assert.ok(!allowed(join(scratch, "box", "..", "P", ".claude"), seal), "a path that climbs out of a root into P's")

    const launch = (given: NodeJS.ProcessEnv) => sealChild(given, seal)
    // A launch given P's home gets the sealed one; one given its own keeps it.
    assert.equal(launch({ ...env, HOME: person }).HOME, seal.home, "P's home is replaced")
    const box = join(scratch, "box", "home")
    const own = launch({ ...env, HOME: box })
    assert.equal(own.HOME, box, "a sandbox's home stays")
    assert.equal(launch({ ...env, HOME: realpathSync(scratch) + "/box/home" }).HOME, realpathSync(scratch) + "/box/home", "a sandbox's home by its real path stays (M2)")
    // S-A: the top's derived folders follow the launch's own home, not the top's.
    assert.equal(own.CODEX_HOME, join(box, ".codex"))
    assert.equal(own.GROK_HOME, join(box, ".grok"))
    assert.equal(own.CLAUDE_SECURESTORAGE_CONFIG_DIR, join(box, ".claude"))
    // M1: Claude's sign-in scope follows its config folder when one is set, as each of the host's accounts sets one.
    const account = join(box, ".mako", "accounts", "claude", "work")
    assert.equal(launch({ ...env, HOME: box, CLAUDE_CONFIG_DIR: account }).CLAUDE_SECURESTORAGE_CONFIG_DIR, account, "an account's own config folder scopes its sign-in")
    assert.equal(launch({ ...env, CLAUDE_CONFIG_DIR: join(seal.home, "accounts", "work") }).CLAUDE_SECURESTORAGE_CONFIG_DIR, join(seal.home, "accounts", "work"), "in the sealed home too")
    const unscoped: NodeJS.ProcessEnv = { ...env, HOME: box }
    delete unscoped.CLAUDE_SECURESTORAGE_CONFIG_DIR
    assert.equal(launch(unscoped).CLAUDE_SECURESTORAGE_CONFIG_DIR, join(box, ".claude"), "missing, it is the home's own")
    // A missing folder stays missing, so its default follows the launch's home; one naming P's is derived again.
    assert.equal(own.CLAUDE_CONFIG_DIR, undefined)
    assert.equal(own.XDG_DATA_HOME, undefined)
    assert.equal(launch({ ...env, HOME: box, CLAUDE_CONFIG_DIR: join(person, ".claude") }).CLAUDE_CONFIG_DIR, join(box, ".claude"))
    assert.equal(launch({ ...env, HOME: box, XDG_DATA_HOME: join(person, ".local", "share") }).XDG_DATA_HOME, join(box, ".local", "share"))
    // Files: P's removed, a relative one read from its harness's folder, a word kept.
    assert.equal(launch({ ...env, HOME: box, GOOGLE_APPLICATION_CREDENTIALS: join(person, "adc.json") }).GOOGLE_APPLICATION_CREDENTIALS, undefined)
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: "../../../../../P/opencode.db" }).OPENCODE_DB, undefined, "a relative OPENCODE_DB out of its data folder (N3)")
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: "x.db" }).OPENCODE_DB, "x.db")
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: ":memory:" }).OPENCODE_DB, ":memory:")
    // Shells' and Mako's paths: P's removed, a test's kept; values set on every launch.
    const shells = launch({ ...env, HOME: box, ZDOTDIR: person, BASH_ENV: join(person, ".bashrc"), MAKO_DATA_ROOT: join(person, ".mako"), MAKO_WEB_SOCKET: join(box, "web.sock") })
    assert.deepEqual([shells.ZDOTDIR, shells.BASH_ENV, shells.MAKO_DATA_ROOT, shells.MAKO_WEB_SOCKET], [undefined, undefined, undefined, join(box, "web.sock")])
    assert.equal(launch({ ...env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0" }).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1")
    // A marker built without MAKO_* (sandboxed()) still crosses (N1), and is trusted only by its own folder.
    const bare = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("MAKO_")))
    assert.equal(launch(bare)[MARKER_VARIABLE], seal.marker)
    assert.equal(sealAt(seal.marker)?.marker, seal.marker)
    assert.equal(sealAt(join(scratch, "mako-sealed-home-forged")), undefined)
    // A harness launch given P's home, or a folder of P's, is refused as given.
    assert.match(sealRefusal({ HOME: person }, seal) ?? "", /outside a test's folders/)
    assert.match(sealRefusal({ HOME: box, CODEX_HOME: join(person, ".codex") }, seal) ?? "", /CODEX_HOME/)
    assert.equal(sealRefusal({ HOME: box, CODEX_HOME: join(box, ".codex") }, seal), undefined)
    console.log("The seal keeps a test's homes and folders, by real path, and replaces or refuses a person's")
  } finally {
    rmSync(seal.marker, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
}

// Which scripts are inert is decided by what each runs (R-M1): a nested `npm run` decides for itself, and a script that
// starts the person's app is inert, or it would run sealed.
{
  for (const command of ["npm run web", "npm run build:electron && node electron/start.mjs --web", "node scripts/dev-host.mjs", "tsgo -b && node scripts/build-preload.mjs", "npm run build && npm run test:renderer-assets && node scripts/package-mac.mjs"]) assert.ok(inertScript(command), `inert: ${command}`)
  for (const command of ["node scripts/test-x.mjs", "npm run build && node scripts/test-x.mjs", "tsx scripts/prove-y.ts", "npx tsx scripts/test-x.ts", "build/make-icns x", "npm exec tsx scripts/x.ts"]) assert.ok(!inertScript(command), `a test's: ${command}`)
  const { scripts } = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")))
  const inert = sealDeclarations().inertScripts["mako"] ?? []
  const sealedApps = Object.entries(scripts).filter(([name, command]) => STARTS_THE_APP.test(command) && !inert.includes(name)).map(([name]) => name)
  assert.deepEqual(sealedApps, [], "every script that starts the person's app, packages or releases it is inert")
  for (const name of ["dev", "web", "dev:hot", "dev:host", "dev:desk", "desktop"]) assert.ok(inert.includes(name), `${name} is inert`)
  // A dependency's own install script (esbuild's, as `npm ci` runs it) is no test of this repository's, and runs before
  // the host is built; inside a sealed tree (a test's scratch install of a harness) it stays sealed.
  // npm runs it in its package's folder, where `install.js` is the file this process runs.
  const dependency = { npm_lifecycle_event: "postinstall", npm_lifecycle_script: "node install.js", npm_package_name: "esbuild", npm_package_json: join(import.meta.dirname, "..", "node_modules", "esbuild", "package.json") }
  const installer = resolve("install.js")
  assert.equal(inertHere(dependency, installer), true, "a dependency's install script is inert")
  assert.equal(inertHere({ ...dependency, [MARKER_VARIABLE]: process.env[MARKER_VARIABLE] }, installer), false, "and sealed inside a sealed tree")
  assert.equal(inertHere({ npm_lifecycle_event: "test:credential-seal", npm_lifecycle_script: "tsx scripts/test-credential-seal.ts", npm_package_name: "mako", npm_package_json: join(import.meta.dirname, "..", "package.json") }, resolve("scripts/test-credential-seal.ts")), false, "the repository's own scripts go by what they run")
  // Only the process npm started for the script is inert. A process below it inherits npm's variables: the person's
  // app passes them to every harness and shell it starts, so a test an agent runs there would otherwise run unsealed.
  const web = { npm_lifecycle_event: "web", npm_lifecycle_script: "node electron/start.mjs --web", npm_package_name: "mako" }
  assert.equal(inertHere(web, resolve("electron/start.mjs")), true, "the program npm's inert script names is inert")
  assert.equal(inertHere(web, resolve("scripts/ci-gate.mjs")), false, "a Node below it, running a file of its own, isn't")
  assert.equal(inertHere(web, "[worker eval]"), false, "nor is a worker thread that names no file")
  assert.equal(inertHere({ ...web, MAKO_SEAL_INERT_PID: String(process.pid) }, "[worker eval]", false), true, "a worker thread goes by its own process's record")
  assert.equal(inertHere({ ...web, MAKO_SEAL_INERT_PID: String(process.pid + 1) }, "[worker eval]", false), false, "a record a process above made isn't its process's")
  assert.ok(namedByScript("npm run web", "/opt/node/lib/node_modules/npm/bin/npm-cli.js", { npm_execpath: "/opt/node/lib/node_modules/npm/bin/npm-cli.js" }), "npm itself, for a nested npm run")
  assert.ok(namedByScript("vite build", "/work/node_modules/.bin/vite", {}), "a package's program by its bin link")
  assert.ok(namedByScript("electron-builder --mac", "/work/node_modules/electron-builder/cli.js", {}), "or by the file a Windows shim runs")
  assert.ok(!namedByScript("vite build", "/work/scripts/vite.mjs", {}), "a file of the same name outside a package isn't the program")
}

// A job that hasn't built the host (public-text, lint's rules, a dependency's install) still starts what isn't a
// harness: the guard knows a launch as a harness's from the seal's copy of the host's list (`harness-seal.json`), and
// loads the host's build only to hold a harness's launch, which with no build is refused, never let through. The
// guard's own files, copied to a folder with no node_modules above it, are a checkout whose host isn't built; each
// harness on its PATH or run by Node is a stand-in.
{
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "mako-no-build-")))
  try {
    mkdirSync(join(bare, "scripts", "lib"), { recursive: true })
    for (const name of readdirSync(join(import.meta.dirname, "lib")).filter((each) => /\.(?:mjs|json)$/.test(each))) writeFileSync(join(bare, "scripts", "lib", name), readFileSync(join(import.meta.dirname, "lib", name)))
    mkdirSync(join(bare, "bin"))
    // A harness's file that isn't a test's script (a binary, here one that does nothing), and a test's stand-in script.
    writeFileSync(join(bare, "bin", "claude"), readFileSync("/usr/bin/true"), { mode: 0o755 })
    mkdirSync(join(bare, "stand-in"))
    writeFileSync(join(bare, "stand-in", "claude"), "#!/bin/sh\necho stand-in ran\n", { mode: 0o755 })
    writeFileSync(join(bare, "bin", "linter"), "#!/bin/sh\necho linted\n", { mode: 0o755 })
    const cli = join(bare, "lib", "node_modules", "@anthropic-ai", "claude-code", "cli.js")
    mkdirSync(join(cli, ".."), { recursive: true })
    writeFileSync(cli, "console.log('stand-in reached')\n")
    writeFileSync(join(bare, "scripts", "own.mjs"), "console.log('own script')\n")
    // Only the copy's guard: this test's own guard passes itself on in NODE_OPTIONS, and its host is built.
    const guard = pathToFileURL(join(bare, "scripts", "lib", "harness-launch-guard.mjs")).href
    const run = (command: string, args: string[]) => spawnSync("env", ["-u", "NODE_OPTIONS", process.execPath, "--import", guard, "-e", `process.stdout.write(String(require("node:child_process").execFileSync(${JSON.stringify(command)}, ${JSON.stringify(args)})))`], { cwd: bare, encoding: "utf8", env: { ...process.env, PATH: `${join(bare, "bin")}:/usr/bin:/bin` } })
    const starts = (command: string, args: string[]) => {
      const ran = run(command, args)
      if (ran.stdout.includes("stand-in reached")) return "reached a harness"
      return ran.status === 0 ? `started${ran.stdout.includes("stand-in ran") ? " the stand-in" : ""}` : /build it first/.test(ran.stderr) ? "refused" : `failed: ${ran.stderr}`
    }
    assert.deepEqual(
      [
        starts("git", ["--version"]),
        starts("/usr/bin/env", ["true"]),
        starts(join(bare, "bin", "linter"), []),
        starts(process.execPath, [join(bare, "scripts", "own.mjs")]),
        starts(process.execPath, ["-e", "1"]),
        starts("claude", ["-p", "hi"]),
        starts(join(bare, "bin", "claude"), ["-p", "hi"]),
        starts(join(bare, "stand-in", "claude"), ["-p", "hi"]),
        starts(process.execPath, [cli]),
        starts(process.execPath, ["-e", `require(${JSON.stringify(cli)})`]),
      ],
      ["started", "started", "started", "started", "started", "refused", "refused", "started the stand-in", "refused", "refused"],
      "with no host build: what isn't a harness starts, as with it, and so does a test's stand-in; a harness by name, path, script or a require is refused for want of the build",
    )
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
  // The seal's copy of the list knows each launch as the host's does.
  const copy = harnessList()
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-list-parity-")))
  try {
    const files = ["claude/versions/2.1.354", "grok-1.2.3", "node_modules/@anthropic-ai/claude-code/cli.js", "node_modules/@anthropic-ai/claude-agent-sdk/cli.js", "node_modules/@openai/codex/bin/codex.js", "cursor/sdk/child.mjs", "cursor-agent/versions/1/index.js", "bin/cursor", "bin/agent", "bin/opencode.cmd", "bin/oxlint", "bin/node"].map((file) => join(scratch, file))
    for (const file of files) { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, "") }
    symlinkSync(join(scratch, "claude", "versions", "2.1.354"), join(scratch, "bin", "anything"))
    symlinkSync(join(scratch, "bin", "cursor"), join(scratch, "bin", "cur"))
    files.push(join(scratch, "bin", "anything"), join(scratch, "bin", "cur"), join(scratch, "bin", "missing-claude"))
    const names = [...new Set([...HARNESSES.flatMap(({ runsAs }) => [...runsAs.executables, ...(runsAs.launchers ?? []).map(({ program }) => program)]), "git", "node", "Claude.EXE"])]
    for (const name of names) {
      assert.equal(copy.harnessNamed(copy.commandName(name)), hostList.harnessNamed(hostList.commandName(name)), `${name} by name`)
      for (const args of [["agent"], ["."], []]) assert.equal(copy.harnessLaunchedBy(name, args), hostList.harnessLaunchedBy(name, args), `${name} ${args.join(" ")}`)
    }
    for (const file of files) {
      assert.equal(copy.harnessOfFile(file), hostList.harnessOfFile(file), `${file} as a file`)
      for (const args of [["agent"], []]) assert.equal(copy.harnessLaunchedByFile(file, args), hostList.harnessLaunchedByFile(file, args), `${file} ${args.join(" ")}`)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  // The host doesn't take a guard's shim for an installed harness: one with no program of its name after it on the
  // PATH stands for none, and one with a program after it is what a launch goes through.
  {
    const shims = shimsFolder()
    assert.ok(basename(shims).startsWith(LAUNCH_GUARD_SHIMS), "the host knows the guard's shims by their folder")
    const later = realpathSync(mkdtempSync(join(tmpdir(), "mako-shim-lookup-")))
    // A harness's name the host's fixed folders don't hold here either.
    const name = [...harnessCommands()].find((each) => !["/opt/homebrew/bin", "/usr/local/bin"].some((folder) => existsSync(join(folder, each))))
    try {
      const path = [shims, later].join(delimiter)
      if (name) {
        assert.equal(resolveExecutable(name, { PATH: path }, later), null, "a shim alone is no installed harness")
        assert.equal(await findExecutable(name, { PATH: path }, later), null, "nor found off the thread")
      }
      writeFileSync(join(later, "codex"), "#!/bin/sh\n", { mode: 0o755 })
      assert.equal(resolveExecutable("codex", { PATH: path }, later), join(shims, "codex"), "with a program after it, the shim is what runs")
      assert.equal(await findExecutable("codex", { PATH: path }, later), join(shims, "codex"), "off the thread too")
      // A harness's own lookup hands the path it found to the launch (Devin's does), which finds it by that path.
      assert.equal(resolveExecutable(join(shims, "codex"), { PATH: path }, later), join(shims, "codex"), "a shim named by its path is what runs")
      assert.equal(await findExecutable(join(shims, "codex"), { PATH: path }, later), join(shims, "codex"), "off the thread too, by its path")
    } finally {
      rmSync(later, { recursive: true, force: true })
    }
  }
  assert.deepEqual([...harnessCommands()], [...new Set(HARNESSES.flatMap(({ runsAs }) => [...runsAs.executables, ...(runsAs.launchers ?? []).map(({ program }) => program)]))].sort(), "the declared command names are every harness's")
  console.log("With no host build, what isn't a harness starts and a harness is refused; the seal's copy of the list knows each launch as the host's does")
}

// Entry points through npm (proof 12): the root .npmrc loads the guard into what npm starts, by its package name. A
// test's script is sealed; a script that only builds or starts the person's app (`dev`, which runs `web`) isn't, and
// leaves no `.npmrc` entry behind for a Node it starts in a folder outside the checkout (R-M2). A workspace laid out as
// this one, with this repository's `.npmrc` and name, so its scripts are classed as this one's are.
if (process.platform !== "win32") {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "mako-seal-npm-")))
  try {
    const probe = `
      import { spawnSync } from "node:child_process"
      import { tmpdir, userInfo } from "node:os"
      const child = spawnSync(process.execPath, ["-e", "console.log('started', process.env.MAKO_SEALED ?? 'unchecked')"], { cwd: tmpdir(), encoding: "utf8" })
      console.log(JSON.stringify({ marker: process.env.MAKO_SEALED_HOME ?? null, home: process.env.HOME, options: process.env.NODE_OPTIONS ?? "", child: child.stdout.trim() || child.stderr.split("\\n").find((line) => /Error/.test(line)) || "", sealed: process.env.MAKO_SEALED ?? null, codexHome: process.env.CODEX_HOME ?? null, key: process.env.ANTHROPIC_API_KEY ?? null }))
    `
    const guard = pathToFileURL(join(import.meta.dirname, "lib", "harness-launch-guard.mjs")).href
    mkdirSync(join(work, "electron"))
    mkdirSync(join(work, "node_modules", "@mako"), { recursive: true })
    symlinkSync(join(import.meta.dirname, "..", "packages", "seal"), join(work, "node_modules", "@mako", "seal"))
    writeFileSync(join(work, ".npmrc"), readFileSync(join(import.meta.dirname, "..", ".npmrc")))
    writeFileSync(join(work, "electron", "start.mjs"), probe)
    writeFileSync(join(work, "probe.mjs"), probe)
    // A script that loads the guard itself and starts a harness (a stand-in, on a PATH of the stand-in and the system's
    // own folders), and a CI entry that takes the seal alone first.
    const standIns = join(work, "stand-ins")
    mkdirSync(standIns)
    writeFileSync(join(standIns, "claude"), "#!/bin/sh\necho \"ran HOME=$HOME KEY=${ANTHROPIC_API_KEY:-none}\"\n", { mode: 0o755 })
    writeFileSync(join(work, "harness.mjs"), `import ${JSON.stringify(guard)}
      import { execFileSync } from "node:child_process"
      let said
      try { said = execFileSync("claude", ["-p", "hi"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() } catch (error) { said = "refused " + String(error.stderr || error.message).split("\\n")[0] }
      console.log(JSON.stringify({ said, marker: process.env.MAKO_SEALED_HOME ?? null, home: process.env.HOME }))
    `)
    writeFileSync(join(work, "self.mjs"), `import ${JSON.stringify(guard)}\n${probe}`)
    // The program an inert npm script names (`preview`), which imports the guard itself, and its worker thread: one sharing
    // its environment and options (`shared`, which takes the guard from the .npmrc's options the process started with),
    // else one given an environment of its own.
    writeFileSync(join(work, "named-self.mjs"), `import ${JSON.stringify(guard)}
      import { SHARE_ENV, Worker } from "node:worker_threads"
      const env = process.argv[2] === "shared" ? SHARE_ENV : { PATH: process.env.PATH }
      const worker = new Worker("require('node:worker_threads').parentPort.postMessage(JSON.stringify([String(globalThis[Symbol.for('mako.harnessLaunchGuard')]), process.env.${MARKER_VARIABLE} ?? null]))", { eval: true, env })
      worker.once("message", (said) => {
        console.log(JSON.stringify({ marker: process.env.${MARKER_VARIABLE} ?? null, home: process.env.HOME, sealed: process.env.MAKO_SEALED ?? null, key: process.env.ANTHROPIC_API_KEY ?? null, inert: process.env.MAKO_SEAL_INERT_PID ?? null, worker: JSON.parse(said) }))
        void worker.terminate()
      })
    `)
    writeFileSync(join(work, "ci.mjs"), `import ${JSON.stringify(`${guard}?seal-only`)}\n${probe}`)
    // A worker thread sharing the process's environment and options, as ESLint's `--concurrency` makes one.
    writeFileSync(join(work, "workers.mjs"), `
      import { SHARE_ENV, Worker } from "node:worker_threads"
      const worker = new Worker("require('node:worker_threads').parentPort.postMessage(String(globalThis[Symbol.for('mako.harnessLaunchGuard')]))", { eval: true, env: SHARE_ENV })
      worker.once("message", (guard) => {
        console.log(guard)
        void worker.terminate()
        // And one given an environment of its own with no seal in it, as a control session's worker is.
        const own = new Worker("const { parentPort } = require('node:worker_threads'); parentPort.postMessage(JSON.stringify([process.env.${MARKER_VARIABLE} ?? null, process.env.HOME ?? null]))", { eval: true, env: { PATH: process.env.PATH } })
        own.once("message", (said) => { console.log(JSON.stringify([process.env.${MARKER_VARIABLE}, process.env.HOME]) + " " + said); void own.terminate() })
      })
    `)
    writeFileSync(join(work, "package.json"), JSON.stringify({ name: "mako", private: true, type: "module", scripts: { dev: "npm run web", web: "node electron/start.mjs --web", "test:probe": "node probe.mjs", "test:self": "node self.mjs", "test:workers": "node workers.mjs", preview: "node named-self.mjs shared" } }))
    // Started as from a person's shell, outside this sealed tree: `env -u` drops the marker, the guard this process's
    // children load and the npm script this runs under.
    // A fixture key in that shell, which the top takes out.
    const outside = ["-u", MARKER_VARIABLE, "-u", "NODE_OPTIONS", "-u", "MAKO_SEALED", "-u", "CODEX_HOME", "-u", "npm_lifecycle_event", "-u", "npm_package_name", "ANTHROPIC_API_KEY=fixture-key"]
    const npm = (...args: string[]) => {
      const ran = spawnSync("env", [...outside, "npm", ...args], { cwd: work, encoding: "utf8" })
      assert.equal(ran.status, 0, `npm ${args.join(" ")}: ${ran.stderr}`)
      return Probe.parse(lastLine(ran.stdout))
    }
    const sealedAlone = (run: z.infer<typeof Probe>, what: string) => {
      assert.ok(run.marker && run.marker !== process.env[MARKER_VARIABLE], `${what} is the top of a sealed tree of its own`)
      assert.equal(run.home, join(run.marker, "home"), `${what} runs in its sealed home`)
      assert.equal(run.codexHome, join(run.marker, "home", ".codex"), `${what}'s harness folders are the sealed home's`)
      assert.equal(run.key, null, `${what} has the shell's key taken out`)
    }
    const test = npm("run", "-s", "test:probe")
    sealedAlone(test, "a test's script")
    // The host's own check on each launch's model and home (MAKO_SEALED) stays with a script that loads
    // the guard itself. One that has the guard only from the .npmrc or a CI runner is sealed and goes unchecked.
    assert.equal(test.sealed, null, "with the guard from the .npmrc alone, MAKO_SEALED is unset")
    assert.ok(!test.options.includes("@mako/seal") && test.options.includes("harness-launch-guard.mjs?seal-only"), "its children load the seal by its file")
    assert.equal(test.child, "started unchecked", "a child in a folder outside the checkout starts, sealed and unchecked")
    const ci = spawnSync("env", [...outside, process.execPath, "ci.mjs"], { cwd: work, encoding: "utf8" })
    assert.equal(ci.status, 0, ci.stderr)
    const runner = Probe.parse(lastLine(ci.stdout))
    sealedAlone(runner, "a CI entry with the seal first")
    assert.equal(runner.sealed, null, "and MAKO_SEALED unset")
    assert.equal(runner.child, "started unchecked", "in its children too")
    const self = npm("run", "-s", "test:self")
    sealedAlone(self, "a script that loads the guard itself")
    assert.equal(self.sealed, "1", "and its hosts checked")
    assert.equal(self.child, "started 1", "and its children's")
    const workers = spawnSync("env", [...outside, "npm", "run", "-s", "test:workers"], { cwd: work, encoding: "utf8" })
    assert.equal(workers.status, 0, `a worker sharing the environment starts under npm: ${workers.stderr}`)
    const [shared, ownLine] = workers.stdout.trim().split("\n")
    assert.equal(shared, "sealed", "and loads the guard, from the .npmrc's --require")
    const [parent, given] = (ownLine ?? "").split(" ").map((said) => SealAndHome.parse(JSON.parse(said)))
    assert.ok(parent?.[0], "the npm script is sealed")
    assert.deepEqual(given, parent, "a worker given an environment of its own stays in its thread's seal and home, not the top of another")
    const execed = npm("exec", "--", "node", "probe.mjs")
    assert.ok(execed.marker, "npm exec (npx) is sealed")
    const dev = npm("run", "-s", "dev")
    assert.equal(dev.marker, null, "the person's dev app, through its nested npm run web, isn't sealed (R-M1)")
    assert.equal(dev.home, process.env.HOME, "and keeps the home it was given")
    assert.ok(!dev.options.includes("@mako/seal"), "and its NODE_OPTIONS no longer name the guard by its package (R-M2)")
    assert.equal(dev.child, "started unchecked", "so a Node it starts in a folder outside the checkout starts")
    // From inside this sealed tree, the same script stays sealed: a test that runs a build keeps it in its home.
    const within = spawnSync("npm", ["run", "-s", "dev"], { cwd: work, encoding: "utf8" })
    assert.equal(within.status, 0, within.stderr)
    const inside = Probe.parse(lastLine(within.stdout))
    assert.equal(inside.marker, process.env[MARKER_VARIABLE], "inside a sealed tree, an inert script stays in it")
    assert.ok(inside.options.includes("harness-launch-guard.mjs"), "and its guard installed, passing itself on by its file")
    assert.equal(inside.sealed, "1", "and the check this test's own guard holds, passed on")
    // Below the person's app (`npm run dev`, which passes npm's variables to every harness and shell it starts), a script
    // an agent runs directly is sealed: npm started the app, not it.
    const below = ["npm_lifecycle_event=web", "npm_lifecycle_script=node electron/start.mjs --web", "npm_package_name=mako", `PATH=${standIns}:/usr/bin:/bin`]
    const direct = spawnSync("env", [...outside, ...below, process.execPath, "harness.mjs"], { cwd: work, encoding: "utf8" })
    assert.equal(direct.status, 0, direct.stderr)
    const started = z.object({ said: z.string(), marker: z.string().nullable(), home: z.string() }).parse(lastLine(direct.stdout))
    console.log(`a script below the dev app: ${started.said.slice(0, 160)} (its HOME ${started.home})`)
    assert.ok(started.marker, "a script that loads the guard itself, below an inert npm script, is sealed")
    assert.equal(started.home, join(started.marker, "home"), "in its sealed home")
    assert.ok(!started.said.includes("fixture-key") && !started.said.includes(`HOME=${process.env.HOME}\u0020`), `the harness it starts has neither the shell's key nor its home: ${started.said}`)
    assert.ok(started.said.startsWith("refused ") || started.said === `ran HOME=${join(started.marker, "home")} KEY=none`, `it is refused, or runs sealed: ${started.said}`)
    const entry = spawnSync("env", [...outside, ...below, process.execPath, "ci.mjs"], { cwd: work, encoding: "utf8" })
    assert.equal(entry.status, 0, entry.stderr)
    const gate = Probe.parse(lastLine(entry.stdout))
    sealedAlone(gate, "a CI entry run below the dev app")
    // The program an inert script names, when it imports the guard itself: sealed, with its hosts checked, and its worker
    // thread in its seal, whether npm started it (the .npmrc's guard first finds it inert) or it inherited npm's variables.
    const NamedSelf = z.object({ marker: z.string().nullable(), home: z.string(), sealed: z.string().nullable(), key: z.string().nullable(), inert: z.string().nullable(), worker: z.tuple([z.string(), z.string().nullable()]) })
    const namedRuns = {
      "npm run preview": spawnSync("env", [...outside, "npm", "run", "-s", "preview"], { cwd: work, encoding: "utf8" }),
      "the same program with npm's variables": spawnSync("env", [...outside, "npm_lifecycle_event=preview", "npm_lifecycle_script=node named-self.mjs", "npm_package_name=mako", process.execPath, "named-self.mjs"], { cwd: work, encoding: "utf8" }),
    }
    for (const [how, ran] of Object.entries(namedRuns)) {
      assert.equal(ran.status, 0, `${how}: ${ran.stderr}`)
      const named = NamedSelf.parse(lastLine(ran.stdout))
      assert.ok(named.marker && named.marker !== process.env[MARKER_VARIABLE], `${how}: the program an inert script names, importing the guard itself, is sealed`)
      assert.equal(named.home, join(named.marker, "home"), `${how}: in its sealed home`)
      assert.equal(named.key, null, `${how}: with the shell's key taken out`)
      assert.equal(named.sealed, "1", `${how}: and its hosts checked`)
      assert.equal(named.inert, null, `${how}: with no record left that it is inert`)
      assert.deepEqual(named.worker, ["sealed", named.marker], `${how}: and its worker thread in its seal`)
    }
    console.log("npm seals a test's script and npm exec, and leaves the dev app, through its nested script, unsealed and startable anywhere; a script below it is sealed")
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// What CI starts with Node directly, past the .npmrc (addition 2, S-F): each seals itself first, or is in the table of
// those that start no test; inline Node can't take an import, and starts no process.
{
  const { entries, inline } = workflowEntries()
  const unsealed = [...entries.keys()].filter((path) => !NOT_TESTS.has(path) && !firstImportsGuard(path))
  assert.deepEqual(unsealed, [], "every workflow's direct Node entry loads the guard first, or starts no test")
  assert.deepEqual([...NOT_TESTS.keys()].filter((path) => !entries.has(path)), [], "the table names only what a workflow runs")
  for (const runner of ["scripts/ci-gate.mjs", "scripts/ci-suites.mjs", "scripts/ci-ui-warm.mjs", "scripts/lib/run-suite.mjs"]) assert.ok(firstImportsGuard(runner), `${runner} seals every suite it runs`)
  const spawning = inline.filter(({ block }) => startsAProcess(block)).map(({ file, line }) => `${file}: ${line}`)
  assert.deepEqual(spawning, [], "a workflow's inline Node starts no process")
  // A step that sets NODE_OPTIONS around npm loses it to the .npmrc's: it sets npm_config_node_options instead.
  const root = join(import.meta.dirname, "..")
  const workflows = readdirSync(join(root, ".github", "workflows")).map((name) => readFileSync(join(root, ".github", "workflows", name), "utf8"))
  assert.deepEqual(workflows.flatMap((text) => text.match(/^\s*NODE_OPTIONS:.*$/gm) ?? []), [], "no workflow step sets NODE_OPTIONS, which npm would replace")
  assert.equal(readFileSync(join(root, ".npmrc"), "utf8").match(/^node-options=.*$/m)?.[0], "node-options=--require=@mako/seal", "the .npmrc loads the guard")
  console.log(`CI's ${entries.size} direct Node entries: ${entries.size - NOT_TESTS.size} seal themselves first, ${NOT_TESTS.size} start no test; ${inline.length} inline lines start no process`)
}

// A package test run straight with node is past npm's .npmrc (addition 1): none may reach the host's launch code, a
// sandbox or host-start helper, or start a harness by name. The two that import a computed name can't be followed,
// and are named in limit 7 of docs/development.md's seal.
{
  const names = [...new Set(HARNESSES.flatMap(({ runsAs }) => [...runsAs.executables, ...(runsAs.launchers ?? []).map(({ program }) => program)]))]
  const reach = packageTestReach(names)
  assert.deepEqual(reach.filter(({ reaches }) => reaches.length).map(({ test, reaches }) => `${test}: ${reaches.join(", ")}`), [], "no package test reaches launch code or starts a harness")
  assert.deepEqual([...new Set(reach.flatMap(({ computed }) => computed))].sort(), ["packages/sessions/test/catalog-identity.mjs", "packages/sessions/test/record-locks.mjs"], "only these two import a computed name")
  // The walk follows a package's own imports into another's sources, as a launch would.
  assert.ok(packageTestReach(names, ["packages/sessions/src/index.ts"]).some(({ test }) => test === "packages/sessions/test/thread-references.mjs"), "the walk reaches sessions' sources")
  console.log(`${reach.length} package tests reach no launch code, helper or harness`)
}

// Review-3100m's B1 and B2 lines (proof 7), through a guarded Node in a fixture person P's environment: P's home and
// folders named, startup files that put P's own stand-ins first on the PATH, P's credential files planted. Each
// harness name is a stand-in that reports its home, the credential files it finds through its own variables, and any
// key: nothing here is a harness, and nothing reads a keychain. Started past this sealed tree (`env -i`), so P is the
// person of a top of its own.
if (process.platform !== "win32") {
  const base = realpathSync(tmpdir())
  const person = mkdtempSync(join(base, "mako-seal-P-"))
  const shelf = mkdtempSync(join(base, "mako-seal-standins-"))
  try {
    const standIn = (folder: string, who: string, name: string) => {
      const checks = ['"${HOME:-/nonexistent}/.claude/.credentials.json"', '"${CLAUDE_CONFIG_DIR:-${HOME:-/nonexistent}/.claude}/.credentials.json"', '"${CODEX_HOME:-${HOME:-/nonexistent}/.codex}/auth.json"', '"${XDG_DATA_HOME:-${HOME:-/nonexistent}/.local/share}/opencode/auth.json"']
      writeFileSync(join(folder, name), ["#!/bin/sh", 'found=""', `for f in ${checks.join(" ")}; do [ -e "$f" ] && found="$found $f"; done`, `printf '{"who":"%s","home":"%s","found":"%s","key":"%s"}\\n' "${who}" "\${HOME-}" "$found" "\${ANTHROPIC_API_KEY-}"`, ""].join("\n"), { mode: 0o755 })
    }
    for (const folder of [join(person, "bin"), join(person, ".claude"), join(person, ".codex"), join(person, ".local", "share", "opencode"), join(person, ".nvm")]) mkdirSync(folder, { recursive: true })
    for (const name of ["claude", "codex", "opencode"]) standIn(join(person, "bin"), "P", name)
    for (const name of ["claude", "opencode"]) standIn(shelf, "test", name)
    // The test's codex is no stand-in script, so its shim holds it as the harness: a link to the system's `true`.
    symlinkSync(existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true", join(shelf, "codex"))
    for (const file of [join(person, ".claude", ".credentials.json"), join(person, ".codex", "auth.json"), join(person, ".local", "share", "opencode", "auth.json")]) writeFileSync(file, '{"fake":true}')
    const first = `export PATH="${join(person, "bin")}:$PATH"\n`
    for (const file of [".bash_profile", ".zshrc", ".zprofile"]) writeFileSync(join(person, file), first)
    writeFileSync(join(person, "brew"), `#!/bin/sh\necho 'export PATH="${join(person, "bin")}:$PATH"'\n`, { mode: 0o755 })
    writeFileSync(join(person, ".nvm", "nvm.sh"), `nvm() { PATH="${join(person, "bin")}:$PATH"; export PATH; }\n`)
    writeFileSync(join(person, ".secrets"), `${first}export ANTHROPIC_API_KEY=fake-key-from-P\n`)
    const shells = ["bash", "-c"] as const
    const cases: { line: string[]; reaches: "test" | "P" | "refused" | "no home"; key?: boolean }[] = [
      // B1 as written: `~` is the sealed home, so none of P's startup files is read, and the name finds its shim, then
      // the test's own stand-in.
      { line: [...shells, ". ~/.bash_profile; exec claude -p hi"], reaches: "test" },
      ...(spawnSync("zsh", ["-c", "true"]).status === 0 ? [{ line: ["zsh", "-c", "source ~/.zshrc; env claude -p hi"], reaches: "test" as const }] : []),
      { line: [...shells, 'eval "$(cat ~/.bash_profile)"; env claude -p hi'], reaches: "test" },
      { line: [...shells, "source ~/.zprofile; command opencode run hi"], reaches: "test" },
      // By absolute path (S3), or a PATH set by any spelling (B2): P's stand-in is reached directly, in the sealed
      // home, and finds nothing of P's.
      { line: [...shells, `eval "$(${join(person, "brew")} shellenv)"; exec claude -p hi`], reaches: "P" },
      { line: [...shells, '. "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null && exec codex exec hi'], reaches: "P" },
      { line: [...shells, `. ${join(person, ".bash_profile")}; exec claude -p hi`], reaches: "P" },
      { line: [...shells, `export "PATH"=${join(person, "bin")}:$PATH; exec claude -p hi`], reaches: "P" },
      { line: [...shells, `read -r PATH <<< "${join(person, "bin")}:$PATH"; exec claude -p hi`], reaches: "P" },
      // Limit 2: a file sourced by its path that exports a key hands the key over; one that empties the environment
      // leaves the harness no home, where it would fall back to the system's.
      { line: [...shells, `. ${join(person, ".secrets")}; exec claude -p hi`], reaches: "P", key: true },
      { line: [...shells, `env -i PATH=${join(person, "bin")} /bin/sh -c 'claude -p hi'`], reaches: "no home" },
      { line: [...shells, "env -u HOME claude -p hi"], reaches: "no home" },
      // Refused by the shim: a harness with no home at all.
      { line: [...shells, "env -u HOME codex exec hi"], reaches: "refused" },
    ]
    const env = { PATH: `${shelf}:/usr/bin:/bin`, TMPDIR: tmpdir(), HOME: person, MAKO_PERSON_HOME: person, CLAUDE_CONFIG_DIR: join(person, ".claude"), CODEX_HOME: join(person, ".codex"), XDG_DATA_HOME: join(person, ".local", "share"), NVM_DIR: join(person, ".nvm") }
    const driver = join(import.meta.dirname, "fixtures", "seal-lines.mjs")
    const ran = spawnSync("env", ["-i", ...Object.entries(env).map(([name, value]) => `${name}=${value}`), process.execPath, driver, person, ...cases.map(({ line }) => JSON.stringify(line))], { encoding: "utf8" })
    assert.equal(ran.status, 0, ran.stderr)
    const results = ran.stdout.trim().split("\n").map((line) => Reached.parse(JSON.parse(line)))
    assert.equal(results.length, cases.length)
    for (const [index, { reaches, key }] of cases.entries()) {
      const { line, status, reached, stderr } = results[index]!
      if (reaches === "refused") {
        assert.ok(status !== 0 && reached === null && /refused starting codex/.test(stderr), `refused: ${line}: ${stderr}`)
        continue
      }
      assert.ok(reached, `${line} reaches a stand-in: ${stderr}`)
      if (reaches !== "no home") assert.equal(reached.who, reaches, `${line} reaches its stand-in`)
      assert.equal(reached.found.trim(), "", `${line} finds none of P's credential files`)
      if (reaches === "no home") assert.equal(reached.home, "", `${line} has no home (limit 2)`)
      else {
        assert.ok(reached.home.includes("mako-sealed-home-") && !reached.home.startsWith(person), `${line} runs in the sealed home`)
        assert.equal(reached.key, key ? "fake-key-from-P" : "", key ? `${line} hands over the key it exports (limit 2)` : `${line} holds no key`)
      }
    }
    console.log(`Review-3100m's ${cases.length} B1 and B2 lines reach only stand-ins in the sealed home, which find none of P's credentials; the ${cases.filter(({ reaches, key }) => reaches === "no home" || key).length} limit-2 forms are recorded`)
  } finally {
    rmSync(person, { recursive: true, force: true })
    rmSync(shelf, { recursive: true, force: true })
  }
}
