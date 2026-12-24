import assert from "node:assert/strict"
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { delimiter, dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { sandboxed } from "./harness-sandbox.ts"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { proofDataRoot } from "./lib/proof-host.ts"
import { IF_REAL_MODELS_FLAG, REAL_MODELS_VARIABLE, shellApiKey } from "./lib/real-models.mjs"
import { HARNESSES, modelEndpoint } from "./lib/stand-in-endpoints.mjs"
import { openCodeFreeModels } from "./opencode-free-models.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { enterScratchHome, personSignInFile, readPersonSignIns, scratchHarnessHome, scratchHostHome } from "./scratch-harness-home.ts"

/**
 * Nothing sends to a real model or a real harness account unless the person opted in with `MAKO_REAL_MODELS=1`
 * (`lib/real-models.mjs`). A Fin once ran `npm run test:live`, which chained `test:acp-registry`, which ran a Devin
 * check on the person's own account. This holds:
 *
 * - every way a script reaches the person's accounts or a real model is a chokepoint that takes the opt-in itself:
 *   their sign-ins (`readPersonSignIns`, so every scratch home and packaged app signed in as them), their credential
 *   files (`personSignInFile`), this shell's API keys (`shellApiKey`), OpenCode's hosted free models
 *   (`openCodeFreeModels`). No script reads a credential, key or keychain item around them;
 * - a chain or CI list that runs a real-model script beside other tests passes it `--if-real-models`, so without the
 *   opt-in it says it skipped and the rest runs; a suite that is only real-model scripts refuses;
 * - the guard refuses (exit 1), or skips in a chain (exit 0), before anything else runs, and the chokepoint refuses
 *   the person's own home without the opt-in while a test's stand-in person's is read;
 * - a harness started with no stand-in for its model is refused, however a script starts it: a sealed home keeps it off
 *   the person's accounts but not off a hosted model, such as OpenCode Zen's free ones, which need no account. Every
 *   script that can start a harness loads `lib/harness-launch-guard.mjs`, which reads where each harness's model is
 *   (`lib/stand-in-endpoints.mjs`) as it starts.
 *
 * A script run on the person's sign-in in their own home (no chokepoint to pass) is held by `test-scratch-home.ts`:
 * it must be named there, in `onTheirSignIn`, and call `requireRealModels`.
 */

const scripts = import.meta.dirname
const root = join(scripts, "..")

/** Where a chokepoint called below would make its home: it must refuse before anything is made there. */
const untouched = join(tmpdir(), `mako-real-model-guard-${process.pid}`)
/**
 * The chokepoints, each called as a script calls it. A script that calls one is refused there without the opt-in,
 * however it was run: by name, in a chain or in CI. Each is called below and must refuse, so this list can't name one
 * that doesn't take the opt-in.
 */
const CHOKEPOINT_CALLS = {
  readPersonSignIns: () => readPersonSignIns(),
  scratchHarnessHome: () => scratchHarnessHome(join(untouched, "harness"), []),
  scratchHostHome: () => scratchHostHome(join(untouched, "host")),
  enterScratchHome: () => enterScratchHome(join(untouched, "entered")),
  personSignInFile: () => personSignInFile(".local", "share", "devin", "credentials.toml"),
  shellApiKey: () => shellApiKey("MAKO_GUARD_PROBE_API_KEY", "nothing"),
  openCodeFreeModels: () => openCodeFreeModels(join(untouched, "opencode"), {}, untouched),
  proofDataRoot: () => proofDataRoot(join(untouched, "data"), "the probe's proof"),
  PackagedApp: () => new PackagedApp({ executable: "/usr/bin/false", root: join(untouched, "app"), workspace: untouched }).environment(),
} satisfies Record<string, () => void>
const called = Object.keys(CHOKEPOINT_CALLS).filter((name) => name !== "PackagedApp")
const CHOKEPOINTS = new RegExp(`\\b(?:${called.join("|")})\\(|\\bnew PackagedApp\\(`)
/** Ways around them: a credential, key or keychain item read directly. */
const BYPASSES: [RegExp, string][] = [
  [/join\(homedir\(\),\s*["'`][^"'`]*(?:credentials\.toml|auth\.json|\.credentials\.json|\.claude\.json)/, "reads the person's harness credentials directly; use personSignInFile or readPersonSignIns"],
  [/(?<!delete\s)process\.env(?:\.|\[["'])\w*API_KEY\b["']?\]?(?!\s*=[^=])/, "reads this shell's API key directly; use shellApiKey"],
  [/\breadCursorCliApiKey\(/, "reads the person's Cursor key; call shellApiKey or assertRealModels first"],
  [/find-generic-password/, "reads the person's keychain directly; use readPersonSignIns"],
]
const GUARDED = /\b(?:requireRealModels|realModelsFor|assertRealModels|shellApiKey)\(/

/** Files that read a credential, key or keychain item without the guard, each with why nothing real is reached. */
const EXEMPT = {
  "scratch-harness-home.ts": "the chokepoints readPersonSignIns and personSignInFile, which take the opt-in first",
  "lib/real-models.mjs": "the guard itself, and shellApiKey",
  "test-real-model-guard.ts": "this check",
  "test-account-profiles.ts": "sets fixture keys and a stand-in keychain to check they're fenced; sends nothing",
  "test-account-root.ts": "saves and restores the shell's key around a fixture key; sends nothing",
  "test-account-keychain.ts": "a stand-in security answers; the person's keychain isn't read",
  "test-antigravity-usage.ts": "a stand-in agy reads fixture keys; sends nothing",
  "test-claude-credential-source.ts": "a stand-in security answers; the person's keychain isn't read",
  "test-cloud-key-sign-ins.ts": "fixture keys in a memory store; sends nothing",
  "test-cloud-sign-ins.ts": "a stand-in person in a temporary folder and a memory keychain; sends nothing",
  "mac-release-signing.mjs": "Apple's notary API key, for signing a release; no model",
} satisfies Record<string, string>

/** Scripts that call a chokepoint only on a flag no chain or CI passes, or for a stand-in, each with why. */
const CHAIN_SAFE = {
  "test-scratch-home.ts": "its scratch and packaged homes are a stand-in person's, in a temporary folder",
  "test-real-model-guard.ts": "this check: it reads the person's sign-ins only to see that refused, and a stand-in folder's",
  "test-live-provider-test.ts": "it checks openCodeFreeModels refuses without the opt-in",
  "test-cursor-context.ts": "Cursor's key is read only with --live or --live-compaction",
  "test-cursor-fork.ts": "Cursor's key is read only with --live",
  "probe-steer-semantics.ts": "the person's Cursor key is read only with --cursor; the rest runs on the scripted model",
  "eval-orch-tools/run.ts": "keys and sign-ins are read only with --replay or --live; --dry-run sends nothing",
  "bench-desk-start.mjs": "its packaged app gets a HOME of its own with no sign-ins",
} satisfies Record<string, string>

function walk(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "fixtures" ? [] : walk(path)
    return /\.(?:ts|tsx|mts|mjs|js)$/.test(name) ? [path] : []
  })
}
const files = walk(scripts).map((path) => relative(scripts, path).split("\\").join("/"))
const texts = new Map(files.map((name) => [name, readFileSync(join(scripts, name), "utf8")]))
for (const name of [...Object.keys(EXEMPT), ...Object.keys(CHAIN_SAFE)]) assert.ok(files.includes(name), `the exemption for ${name} names a script that exists`)
const faults: string[] = []

// No way around the chokepoints.
for (const [name, text] of texts) {
  const bypass = BYPASSES.find(([pattern]) => pattern.test(text))
  if (bypass && !GUARDED.test(text) && !(name in EXEMPT)) faults.push(`scripts/${name}: ${bypass[1]}`)
}

// Harness launches: every script that can start a harness CLI loads the launch guard, itself or through what it
// imports. What can start one: the Agent SDK's query, Codex's engine, a spawn of a harness or its executable, a
// harness source's launch it then spawns, the harnesses' own drivers it starts, or a host it runs and starts sessions in.
const LAUNCH_GUARD = "lib/harness-launch-guard.mjs"
const SPAWNS = /\b(?:spawn|execFile|exec|spawnSync|execFileSync|execSync|execa|fork)\(/
const HARNESS_NAME = String.raw`["'\`](?:claude|codex|grok|opencode2?|devin|agy|cursor-agent)["'\`]`
const STARTS_A_HARNESS: ((text: string) => boolean)[] = [
  (text) => /\bfrom\s+["']@anthropic-ai\/claude-agent-sdk["']/.test(text) && /\bquery\(/.test(text),
  (text) => /\bcreateCodexEngine\(/.test(text),
  (text) => new RegExp(String.raw`\b(?:codexBinary|claudeSdkBinary)\(|\bresolveExecutable\(\s*${HARNESS_NAME}`).test(text) && SPAWNS.test(text),
  (text) => new RegExp(String.raw`\b(?:spawn|execFile|exec|spawnSync|execFileSync|execSync|execa)\(\s*${HARNESS_NAME}`).test(text),
  (text) => /(?<!chromium|puppeteer|firefox|webkit|browser|browserType)\.launch\(\{/.test(text) && SPAWNS.test(text),
  (text) => /\bharnessModules\b|\binstall(?:Claude|Codex|Grok|OpenCode|Devin|Antigravity|Cursor)\b|\bsealedDrivers\(/.test(text) && /\.start\(/.test(text),
  (text) => /node_modules\/\.bin\/electron|\(\s*["']electron["']\s*\)|electronExecutable|spawnHost\(|hostCommand\(|startHost\(/.test(text) && /liveStart|mako:live-start|\bdriver\.start\(|\bowner\.start\(/.test(text),
]
const withFixtures = [...files, ...walk(join(scripts, "fixtures")).map((path) => relative(scripts, path).split("\\").join("/"))]
const sources = new Map(withFixtures.map((name) => [name, texts.get(name) ?? readFileSync(join(scripts, name), "utf8")]))
/** The scripts `name` imports by a relative path, as files under scripts/. */
function imported(name: string): string[] {
  return [...(sources.get(name) ?? "").matchAll(/(?:^|[\s;])(?:import|export)\s[^"']*?["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)/g)].flatMap((match) => {
    const base = resolve(scripts, dirname(name), match[1] ?? match[2] ?? "")
    const found = ["", ".ts", ".mts", ".mjs", ".js", ".tsx", "/index.ts"].map((suffix) => relative(scripts, base + suffix).split("\\").join("/")).find((candidate) => sources.has(candidate))
    return found ? [found] : []
  })
}
function loadsLaunchGuard(name: string, seen = new Set<string>()): boolean {
  if (name === LAUNCH_GUARD) return true
  if (seen.has(name)) return false
  seen.add(name)
  return imported(name).some((next) => loadsLaunchGuard(next, seen))
}
const starters = [...sources].filter(([, text]) => STARTS_A_HARNESS.some((starts) => starts(text))).map(([name]) => name)
for (const name of starters) if (!loadsLaunchGuard(name)) faults.push(`scripts/${name}: can start a harness, so it loads the launch guard: import "${relative(dirname(join(scripts, name)), join(scripts, LAUNCH_GUARD)).replace(/^(?!\.)/, "./")}" first`)

// Chains and CI. A suite whose every test is real refuses at the first, which is what running it means. One that mixes
// them would stop at its first real test without the opt-in and lose the rest: that test runs with --if-real-models
// and calls requireRealModels first, so it says it skipped. A script that calls realModelsFor around its real part, or
// is in CHAIN_SAFE, runs anywhere. CI (the gate's lists and the workflows) is held to the same, but for a line that
// opts in on purpose. A build or patch step is a suite's preparation, not one of its tests.
const PREPARE = /^(?:npm run(?: -s)? build[\w:-]*(?:\s|$)|esbuild |tsgo |node scripts\/(?:build|patch|prune)-)/
const npmScripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).scripts
const scriptOf = (part: string) => /(?:^|[\s"'])scripts\/([\w./-]+\.(?:ts|tsx|mts|mjs|js))(?=[\s"']|$)/.exec(part)?.[1]
/** "real": calls a chokepoint unconditionally; "guarded": only behind realModelsFor or a flag; "none". */
function kind(script: string | undefined): "real" | "guarded" | "none" {
  const text = script && texts.get(script)
  if (!script || !text || !CHOKEPOINTS.test(text)) return "none"
  return /\brealModelsFor\(/.test(text) || script in CHAIN_SAFE ? "guarded" : "real"
}
const tests = (command: string) => command.split("&&").map((part) => part.trim()).filter((part) => !PREPARE.test(part))
const realSuites = new Set(Object.entries(npmScripts).filter(([, command]) => {
  const parts = tests(command)
  return parts.some((part) => kind(scriptOf(part)) === "real") && parts.every((part) => kind(scriptOf(part)) !== "none")
}).map(([suite]) => suite))
let skipped = 0
function hold(where: string, part: string): void {
  const script = scriptOf(part)
  if (script && kind(script) === "real") {
    if (/\brequireRealModels\(/.test(texts.get(script) ?? "") && part.includes(IF_REAL_MODELS_FLAG)) skipped += 1
    else faults.push(`${where}: runs scripts/${script}, which reaches a real model, beside other tests; call requireRealModels first in it and pass ${IF_REAL_MODELS_FLAG} here`)
  }
  const named = /\bnpm run(?: -s)? ([\w:-]+)/.exec(part)?.[1]
  if (named && realSuites.has(named) && !part.includes(IF_REAL_MODELS_FLAG)) faults.push(`${where}: runs npm run ${named}, which reaches a real model, beside other tests; run its script with ${IF_REAL_MODELS_FLAG}`)
}
for (const [suite, command] of Object.entries(npmScripts)) if (!realSuites.has(suite)) for (const part of tests(command)) hold(`npm run ${suite}`, part)
const ciFiles = [
  ...readdirSync(join(root, ".github", "workflows")).map((name) => join(".github", "workflows", name)),
  ...readdirSync(scripts).filter((name) => /^ci-.*\.mjs$/.test(name)).map((name) => join("scripts", name)),
]
/** A CI line that opts in on purpose runs its command with the variable set, as `MAKO_REAL_MODELS=1 npm run …`. */
const optsIn = new RegExp(`(?:^|\\s)${REAL_MODELS_VARIABLE}=1\\s+\\S`)
for (const file of ciFiles) {
  readFileSync(join(root, file), "utf8").split("\n").forEach((line, index) => {
    if (/^\s*(?:#|\/\/|\*)/.test(line) || optsIn.test(line)) return
    for (const part of line.split("&&")) hold(`${file}:${index + 1}`, part)
  })
}
assert.deepEqual(faults, [], `Reach a real model only through the chokepoints (scratch-harness-home.ts, lib/real-models.mjs, opencode-free-models.ts), and never beside other tests without ${IF_REAL_MODELS_FLAG}. Or name a script in this test's exemptions with why it sends nothing:\n${faults.join("\n")}`)

// The guard itself, in a child: its refusal and skip exit the process.
const quiet = { ...process.env }
delete quiet[REAL_MODELS_VARIABLE]
const box = mkdtempSync(join(tmpdir(), "mako-real-model-guard-"))
try {
  const probe = join(box, "probe.mjs")
  writeFileSync(probe, [
    `import { requireRealModels } from ${JSON.stringify(join(scripts, "lib", "real-models.mjs"))}`,
    `requireRealModels("the probe", "one prompt to a stand-in")`,
    `console.log("ran " + JSON.stringify(process.argv.slice(2)))`,
  ].join("\n"))
  const run = (args: string[], env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [probe, ...args], { env, encoding: "utf8" })

  const refused = run(["--x"], quiet)
  assert.equal(refused.status, 1, "refused without the opt-in")
  assert.doesNotMatch(refused.stdout, /ran/, "and nothing after the guard ran")
  assert.match(refused.stderr, /^the probe: refused, it sends one prompt to a stand-in\. It runs only with MAKO_REAL_MODELS=1/)

  const skipping = run(["--x", IF_REAL_MODELS_FLAG], quiet)
  assert.equal(skipping.status, 0, "a chained part skips")
  assert.equal(skipping.stdout.trim(), "the probe: skipped, it sends one prompt to a stand-in (MAKO_REAL_MODELS=1 runs it)")

  assert.equal(run(["--x"], { ...quiet, [REAL_MODELS_VARIABLE]: "true" }).status, 1, "only 1 opts in")
  const ran = run(["--x", IF_REAL_MODELS_FLAG], { ...quiet, [REAL_MODELS_VARIABLE]: "1" })
  assert.equal(ran.status, 0)
  assert.equal(ran.stdout.trim(), `ran ["--x"]`, "opted in, it runs with its own arguments")
} finally {
  rmSync(box, { recursive: true, force: true })
}

// The chokepoints: each refuses without the opt-in before it makes or reads anything. The person's own sign-ins aren't
// read, nor through a stand-in folder while this process's HOME (where their keychain is found) is theirs; a stand-in
// person with a HOME of its own is read.
const saved = { optIn: process.env[REAL_MODELS_VARIABLE], home: process.env["HOME"], cursor: process.env["CURSOR_API_KEY"] }
const nobody = join(tmpdir(), "mako-real-model-guard-nobody")
delete process.env[REAL_MODELS_VARIABLE]
try {
  for (const [name, call] of Object.entries(CHOKEPOINT_CALLS))
    await assert.rejects(async () => { await call() }, /: refused .*: it sends .* It runs only with MAKO_REAL_MODELS=1/, `${name} refuses without the opt-in`)
  assert.equal(existsSync(untouched), false, "and none made anything first")
  const refusal = /refused a run signed in as the person: it sends prompts to the person's own harness accounts\. It runs only with MAKO_REAL_MODELS=1/
  assert.throws(() => readPersonSignIns(userInfo().homedir), refusal, "their home")
  if (process.platform !== "win32") {
    const link = join(tmpdir(), `mako-real-model-guard-link-${process.pid}`)
    symlinkSync(userInfo().homedir, link)
    try {
      assert.throws(() => readPersonSignIns(link), refusal, "their home through a link")
    } finally {
      rmSync(link, { force: true })
    }
    if (process.platform === "darwin") assert.throws(() => readPersonSignIns(userInfo().homedir.toUpperCase()), refusal, "their home in another case")
    assert.throws(() => readPersonSignIns(nobody), refusal, "a stand-in folder under their HOME")
    process.env["HOME"] = nobody
    process.env["CURSOR_API_KEY"] = "this-shell's-cursor-key"
    const standIn = readPersonSignIns(nobody)
    assert.equal(standIn.codex, undefined, "a stand-in person's home is read")
    assert.equal(standIn.cursor, undefined, "and takes no Cursor key from this shell, whose key is the person's")
  }
} finally {
  if (saved.cursor === undefined) delete process.env["CURSOR_API_KEY"]
  else process.env["CURSOR_API_KEY"] = saved.cursor
  if (saved.optIn !== undefined) process.env[REAL_MODELS_VARIABLE] = saved.optIn
  if (saved.home === undefined) delete process.env["HOME"]
  else process.env["HOME"] = saved.home
}

// Harness launches, as this process (which loads the launch guard) starts them. A harness's own executable stands for
// it: a link to a system binary, so it is no test's stand-in script and the guard treats it as the real one.
const launchRefusal = (harness: string) => new RegExp(`refused starting ${harness} \\(.*\\) with no stand-in for its model .*: it sends prompts to .*, which isn't on this computer\\. It runs only with MAKO_REAL_MODELS=1`)
const EXECUTABLES = { claude: "claude", codex: "codex", grok: "grok", opencode: "opencode", devin: "devin", antigravity: "agy", cursor: "cursor-agent" } satisfies Record<string, string>
assert.deepEqual(Object.keys(EXECUTABLES).sort(), [...HARNESSES].sort(), "each harness the launch guard reads has an executable here")
const executableOf = (harness: string) => z.enum(Object.keys(EXECUTABLES) as [keyof typeof EXECUTABLES]).transform((key) => EXECUTABLES[key]).parse(harness)
let launches = 0
if (process.platform !== "win32") {
  const shelf = mkdtempSync(join(tmpdir(), "mako-launch-guard-"))
  try {
    const system = existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true"
    for (const name of Object.values(EXECUTABLES)) symlinkSync(system, join(shelf, name))
    for (const harness of HARNESSES) {
      await sandboxed("mako-launch-guard", harness, async (sandbox) => {
        const env: NodeJS.ProcessEnv = { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }
        const executable = executableOf(harness)
        const start = () => execFileSync(executable, ["-p", "hi"], { env, cwd: sandbox.project })
        const unpointed = modelEndpoint(harness, { env, cwd: sandbox.project })
        assert.equal(unpointed.standIn, false, `${harness}'s own default is a hosted model (${unpointed.endpoint})`)
        assert.throws(start, launchRefusal(harness), `${harness}, with nothing pointing it at a stand-in, is refused`)
        execFileSync(executable, ["--version"], { env, cwd: sandbox.project })
        if (harness === "cursor") env["CURSOR_BACKEND_URL"] = "http://127.0.0.1:9"
        else await pointAt(harness, sandbox, "http://127.0.0.1:9", env, "launch-guard")
        assert.equal(modelEndpoint(harness, { env, cwd: sandbox.project }).standIn, true, `${harness} pointed at a stand-in reads as one (pointAt and stand-in-endpoints.mjs agree)`)
        start()
        launches += 1
      })
    }
    await sandboxed("mako-launch-guard", "opencode", async (sandbox) => {
      // OpenCode with nothing set answers from OpenCode Zen's hosted free models: every way of starting it is refused.
      const env: NodeJS.ProcessEnv = { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }
      const options = { env, cwd: sandbox.project }
      const zen = launchRefusal("opencode")
      assert.throws(() => spawn("opencode", ["run", "hi"], options), zen, "spawn")
      assert.throws(() => execFile("opencode", ["run", "hi"], options), zen, "execFile")
      assert.throws(() => exec("cd . && opencode run hi", options), zen, "a shell line")
      assert.throws(() => spawn("opencode run hi", { ...options, shell: true }), zen, "spawn with a shell")
      assert.throws(() => spawnSync("opencode", ["run", "hi"], options), zen, "spawnSync")
      assert.throws(() => execSync("OPENCODE_X=1 opencode run hi", options), zen, "execSync")
      const child = spawnSync(process.execPath, ["-e", "require('node:child_process').execFileSync('opencode', ['run', 'hi'])"], { ...options, encoding: "utf8" })
      assert.notEqual(child.status, 0, "a Node child starting it is refused too")
      assert.match(child.stderr, zen)
      const optedIn = spawnSync(process.execPath, ["--import", pathToFileURL(join(scripts, LAUNCH_GUARD)).href, "-e", "require('node:child_process').execFileSync('opencode', ['run', 'hi'])"], { ...options, env: { ...env, [REAL_MODELS_VARIABLE]: "1" }, encoding: "utf8" })
      assert.equal(optedIn.status, 0, `with the opt-in it starts: ${optedIn.stderr}`)
      // Zen off isn't enough: each provider left on is the stand-in.
      env["OPENCODE_CONFIG_CONTENT"] = JSON.stringify({ enabled_providers: ["anthropic"] })
      assert.throws(() => execFileSync("opencode", ["run", "hi"], options), zen, "a provider with no base URL")
      // A test's own stand-in in the harness's name, a script in the temporary folder, starts.
      const own = join(sandbox.root, "bin")
      mkdirSync(own)
      writeFileSync(join(own, "opencode"), "#!/bin/sh\nexit 0\n")
      chmodSync(join(own, "opencode"), 0o755)
      execFileSync(join(own, "opencode"), ["run", "hi"], options)
    })
    await sandboxed("mako-launch-guard", "each", async (sandbox) => {
      const env = (extra: NodeJS.ProcessEnv) => ({ ...sandbox.env, ...extra })
      const local = "http://127.0.0.1:9"
      assert.equal(modelEndpoint("codex", { args: ["-c", 'model_provider="standin"', "-c", `model_providers.standin.base_url="${local}/v1"`], env: env({}) }).standIn, true, "Codex's provider from -c overrides")
      mkdirSync(join(sandbox.home, ".codex"), { recursive: true })
      writeFileSync(join(sandbox.home, ".codex", "config.toml"), `openai_base_url = "${local}/v1"\n`)
      writeFileSync(join(sandbox.home, ".codex", "auth.json"), JSON.stringify({ tokens: { access_token: "x" } }))
      assert.equal(modelEndpoint("codex", { env: env({}) }).standIn, false, "Codex signed in with ChatGPT talks to ChatGPT's backend, whatever openai_base_url says")
      assert.equal(modelEndpoint("claude", { env: env({ ANTHROPIC_BASE_URL: local, CLAUDE_CODE_USE_BEDROCK: "1" }) }).standIn, false, "Claude on Bedrock")
      assert.equal(modelEndpoint("antigravity", { env: env({ GOOGLE_GEMINI_BASE_URL: local, GOOGLE_GENAI_USE_VERTEXAI: "true" }) }).standIn, false, "Antigravity on Vertex")
      assert.equal(modelEndpoint("grok", { env: env({ GROK_XAI_API_BASE_URL: local, GROK_CLI_CHAT_PROXY_BASE_URL: "https://api.x.ai" }) }).standIn, false, "Grok with one base URL left on xAI")
      mkdirSync(join(sandbox.home, ".grok"), { recursive: true })
      writeFileSync(join(sandbox.home, ".grok", "config.toml"), `[models]\ndefault = "double"\n\n[model.double]\nbase_url = "${local}/v1"\n`)
      assert.equal(modelEndpoint("grok", { env: env({ GROK_HOME: join(sandbox.home, ".grok") }) }).standIn, true, "Grok's default model in its config.toml")
    })
  } finally {
    rmSync(shelf, { recursive: true, force: true })
  }
}

console.log(`Real-model guard: of ${files.length} scripts none reaches a credential or key around the chokepoints (${Object.keys(EXEMPT).length} named that send nothing); ${realSuites.size} npm suites are real-model scripts alone and refuse; chains and CI (${ciFiles.length} files) skip each of their ${skipped} real parts; the guard refuses without ${REAL_MODELS_VARIABLE}=1 and skips in a chain, and each of the ${Object.keys(CHOKEPOINT_CALLS).length} chokepoints refuses before it makes or reads anything; the ${starters.length} scripts that can start a harness load the launch guard, and each of ${launches} harnesses is refused with nothing pointing it at a stand-in and starts once pointed at one`)
