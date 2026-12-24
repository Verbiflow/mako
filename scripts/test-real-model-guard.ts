import assert from "node:assert/strict"
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { delimiter, dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { cursorSdkChildEntry } from "@mako/host/harnesses/cursor/sdk/client"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { createProviderHost } from "@mako/host/harnesses/host"
import { placed, SEALED_VARIABLE } from "@mako/host/harnesses/sealed-launch"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { sandboxed } from "./harness-sandbox.ts"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { proofDataRoot } from "./lib/proof-host.ts"
import { IF_REAL_MODELS_FLAG, REAL_MODELS_VARIABLE, shellApiKey } from "./lib/real-models.mjs"
import { HARNESSES, modelEndpoint } from "./lib/stand-in-endpoints.mjs"
import { openCodeFreeModels } from "./opencode-free-models.ts"
import { openCodeStandIn, pointAt, pointNowhere, type OpenCodeStandIn } from "./scripted-harness-env.ts"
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
/**
 * Ways around them: a credential, key or keychain item read directly. Each read is held on its own: a guard call before
 * it in a function it's in, or in the script before it, or a count in EXEMPT.
 */
const PROVIDER = "(?:ANTHROPIC|CLAUDE|CODEX|OPENAI|XAI|GROK|GEMINI|GOOGLE|OPENCODE|DEVIN|WINDSURF|CURSOR|AGY|ANTIGRAVITY|OPENROUTER|GROQ|MISTRAL|DEEPSEEK|TOGETHER|FIREWORKS|PERPLEXITY|COHERE|AWS|AZURE)"
const SECRET = `(?:${PROVIDER}\\w*(?:KEY|TOKEN|SECRET|CREDENTIALS)|\\w*API_KEY)`
const CREDENTIAL_FILE = String.raw`(?:credentials\.toml|auth\.json|\.credentials\.json|\.claude\.json)`
const KEY_READ = "reads this shell's API key or token directly; use shellApiKey"
const BYPASSES: [RegExp, string][] = [
  [new RegExp(String.raw`(?:homedir\(\)|userInfo\(\)\.homedir)\s*,[^;\n]{0,160}?["'\`][^"'\`\n]*${CREDENTIAL_FILE}["'\`]`, "g"), "reads the person's harness credentials directly; use personSignInFile or readPersonSignIns"],
  [new RegExp(String.raw`(?<!delete\s)process\.env(?:\.|\[["'\`])${SECRET}\b["'\`]?\]?(?!\s*=[^=])`, "g"), KEY_READ],
  [new RegExp(String.raw`\{[^{}]*\b${SECRET}\b[^{}]*\}\s*=\s*process\.env\b`, "g"), KEY_READ],
  [/\breadCursorCliApiKey\(/g, "reads the person's Cursor key; call shellApiKey or assertRealModels first"],
  [/find-generic-password/g, "reads the person's keychain directly; use readPersonSignIns"],
]
const GUARDS: ReadonlySet<string> = new Set(["requireRealModels", "realModelsFor", "assertRealModels", "shellApiKey"])
const FUNCTION_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.FunctionExpression, ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration, ts.SyntaxKind.Constructor, ts.SyntaxKind.GetAccessor, ts.SyntaxKind.SetAccessor])
/**
 * Each read in `text` that no guard call comes before in its own scope, with what it bypasses; comments aside. A guard
 * holds for what comes after it in the function it's called in (functions inside that one too), or, called outside any
 * function, for the rest of the script.
 */
function parsed(name: string, text: string): ts.SourceFile {
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}
/** Where `text`'s comments are, as [start, end). */
function commentsIn(source: ts.SourceFile): [number, number][] {
  const text = source.getFullText()
  const comments: [number, number][] = []
  const visit = (node: ts.Node) => {
    for (const range of [...ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [], ...ts.getTrailingCommentRanges(text, node.getEnd()) ?? []]) comments.push([range.pos, range.end])
    ts.forEachChild(node, visit)
  }
  visit(source)
  return comments
}
function unguardedReads(name: string, text: string): string[] {
  const source = parsed(name, text)
  const comments = commentsIn(source)
  const guards: { at: number; scope: [number, number] }[] = []
  const visit = (node: ts.Node, scope: [number, number]) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && GUARDS.has(node.expression.text)) guards.push({ at: node.getStart(), scope })
    const inner: [number, number] = FUNCTION_KINDS.has(node.kind) ? [node.getStart(), node.getEnd()] : scope
    ts.forEachChild(node, (child) => visit(child, inner))
  }
  visit(source, [0, text.length])
  return BYPASSES.flatMap(([pattern, why]) => [...text.matchAll(pattern)].flatMap((match) => {
    const at = match.index
    if (comments.some(([start, end]) => at >= start && at < end)) return []
    if (guards.some((guard) => guard.at < at && at >= guard.scope[0] && at < guard.scope[1])) return []
    return [`${name}:${text.slice(0, at).split("\n").length}: ${why}`]
  }))
}

/** Files that read a credential, key or keychain item without the guard, each with how many reads and why nothing real is reached. */
const EXEMPT = {
  "scratch-harness-home.ts": { reads: 1, why: "keychainSecret, which only readPersonSignIns calls, after its opt-in" },
  "test-real-model-guard.ts": { reads: 10, why: "this check's own patterns and the reads it tests them on, and the shell's keys saved and restored around fixture ones" },
  "test-scratch-home.ts": { reads: 2, why: "saves and restores the shell's keys around fixture ones; sends nothing" },
  "test-account-profiles.ts": { reads: 3, why: "sets fixture keys and a stand-in keychain to check they're fenced; sends nothing" },
  "test-account-root.ts": { reads: 2, why: "saves and restores the shell's key around a fixture key; sends nothing" },
  "test-account-keychain.ts": { reads: 1, why: "a stand-in security answers; the person's keychain isn't read" },
  "test-antigravity-usage.ts": { reads: 6, why: "a stand-in agy reads fixture keys; sends nothing" },
  "test-claude-credential-source.ts": { reads: 1, why: "a stand-in security answers; the person's keychain isn't read" },
  "test-cloud-sign-ins.ts": { reads: 1, why: "a stand-in person in a temporary folder and a memory keychain; sends nothing" },
  "mac-release-signing.mjs": { reads: 1, why: "Apple's notary API key, for signing a release; no model" },
} satisfies Record<string, { reads: number; why: string }>

/** Scripts that call a chokepoint only on a flag no chain or CI passes, or for a stand-in, each with why. */
const CHAIN_SAFE = {
  "test-scratch-home.ts": "its scratch and packaged homes are a stand-in person's, in a temporary folder",
  "test-real-model-guard.ts": "this check: it reads the person's sign-ins only to see that refused, and a stand-in folder's",
  "test-live-provider-test.ts": "it checks openCodeFreeModels refuses without the opt-in",
  "test-cursor-context.ts": "Cursor's key is read only with --live or --live-compaction",
  "test-cursor-fork.ts": "Cursor's key is read only with --live",
  "probe-steer-semantics.ts": "the person's Cursor key is read only with --cursor; the rest runs on the scripted model",
  "eval-orch-tools/run.ts": "keys and sign-ins are read only with --replay or --live; --dry-run sends nothing",
  "bench-desk-start.mjs": "its packaged app gets a HOME of its own: no sign-ins, and none of this shell's keys or tokens",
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

// Each read is held on its own: one guard call doesn't excuse a read in another function, a credential path in
// segments or a token is a read, and a comment isn't.
const readsIn = (text: string) => unguardedReads("probe.ts", text).length
assert.equal(readsIn(`const auth = readFileSync(join(homedir(), ".codex", "auth.json"))`), 1, "a credential path in segments")
assert.equal(readsIn(`const token = process.env.CLAUDE_CODE_OAUTH_TOKEN`), 1, "a token")
assert.equal(readsIn(`const { OPENAI_API_KEY } = process.env`), 1, "a key destructured")
assert.equal(readsIn(`function f() { assertRealModels("x", "y"); return process.env.OPENAI_API_KEY }`), 0, "a read after its guard")
assert.equal(readsIn(`function f() { assertRealModels("x", "y") }\nfunction g() { return process.env.OPENAI_API_KEY }`), 1, "a guard in another function")
assert.equal(readsIn(`// process.env.OPENAI_API_KEY`), 0, "a comment")

// No way around the chokepoints: each read is guarded where it's made, or counted in EXEMPT.
const exempt = new Map(Object.entries(EXEMPT))
for (const [name, text] of texts) {
  const reads = unguardedReads(name, text)
  const allowed = exempt.get(name)?.reads ?? 0
  if (reads.length > allowed) faults.push(...reads.map((read) => `scripts/${read}`))
  else if (reads.length < allowed) faults.push(`scripts/${name}: EXEMPT allows ${allowed} unguarded reads and it has ${reads.length}; lower the count`)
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
  // An ACP agent (Antigravity, Grok) started through Mako's engine or one of its sources.
  (text) => /\bcreateAcpEngine\(|\bcreate\w*AcpSource\(|\b\w+Acp\.start\(/.test(text) && /\.start\(/.test(text),
  // A host of its own, as the app starts one: it starts harnesses, so it must be sealed (the guard seals every child).
  (text) => /\bHOST_NODE_OPTIONS\b|\bhostCommand\((?!\s*["'`])/.test(text) && SPAWNS.test(text),
]
/** Helpers that seal the host they start themselves (`MAKO_SEALED=1` unless the person opted in), so a caller needn't. */
const SEALS_ITS_HOST = new Set(["lib/dev-host.mjs", "lib/packaged-app.mjs"])
for (const name of SEALS_ITS_HOST) assert.match(readFileSync(join(scripts, name), "utf8"), /\.\.\.!realModelsAllowed\([^)]*\) && \{ MAKO_SEALED: "1" \}/, `${name} seals the host it starts`)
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
  if (name === LAUNCH_GUARD || SEALS_ITS_HOST.has(name)) return true
  if (seen.has(name)) return false
  seen.add(name)
  return imported(name).some((next) => loadsLaunchGuard(next, seen))
}
const starters = [...sources].filter(([, text]) => STARTS_A_HARNESS.some((starts) => starts(text))).map(([name]) => name)
for (const name of starters) if (!loadsLaunchGuard(name)) faults.push(`scripts/${name}: can start a harness, so it loads the launch guard: import "${relative(dirname(join(scripts, name)), join(scripts, LAUNCH_GUARD)).replace(/^(?!\.)/, "./")}" first`)

// A child given a home of its own takes none of this shell's accounts: its environment starts from withoutAccounts
// (`lib/account-variables.mjs`), the one list, never this shell's whole environment or a list of the script's own,
// which went stale as providers were added (OpenRouter's, AWS's and any *_API_KEY were missed). Held: an object that
// names a home (HOME, USERPROFILE, CLAUDE_CONFIG_DIR, CODEX_HOME) beside `...process.env`, and, in a script that gives a
// child a home at all, any filter of `Object.entries(process.env)`.
const keyOf = (property: ts.ObjectLiteralElementLike) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined
const HOME_KEYS: ReadonlySet<string> = new Set(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"])
const GIVES_A_HOME = /\b(?:HOME|USERPROFILE|CLAUDE_CONFIG_DIR|CODEX_HOME)\b|\bsealedHomeEnv\(/
function adHocHomesIn(name: string, text: string): string[] {
  if (!GIVES_A_HOME.test(text)) return []
  const source = parsed(name, text)
  const found: string[] = []
  const at = (node: ts.Node) => `scripts/${name}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some((property) => HOME_KEYS.has(keyOf(property) ?? "")))
      for (const property of node.properties)
        if (ts.isSpreadAssignment(property) && property.expression.getText(source) === "process.env") found.push(`${at(property)}: a home of its own beside this shell's whole environment; spread withoutAccounts(process.env)`)
    if (ts.isCallExpression(node) && node.expression.getText(source) === "Object.entries" && node.arguments[0]?.getText(source) === "process.env")
      found.push(`${at(node)}: a list of its own of what this shell keeps from a child with a home of its own; start from Object.entries(withoutAccounts(process.env))`)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}
assert.equal(adHocHomesIn("probe.ts", "spawn(x, [], { env: { ...process.env, HOME: home } })").length, 1, "a home beside this shell's environment")
assert.equal(adHocHomesIn("probe.ts", "const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !/^CLAUDE_/.test(n))); env.HOME = home").length, 1, "a list of its own")
assert.equal(adHocHomesIn("probe.ts", "spawn(x, [], { env: { ...withoutAccounts(process.env), HOME: home } })").length, 0, "withoutAccounts")
assert.equal(adHocHomesIn("probe.ts", "const env = Object.fromEntries(Object.entries(withoutAccounts(process.env)).filter(([n]) => !n.startsWith('MAKO_'))); env.HOME = home").length, 0, "withoutAccounts, then the script's own")
for (const [name, text] of texts) faults.push(...adHocHomesIn(name, text))

// OpenCode stand-ins: a config that points a provider at a stand-in comes from openCodeStandIn, which enables that
// provider alone and names its small model on it. A config written by hand without enabled_providers leaves OpenCode
// Zen's hosted models on beside the stand-in, and the session's title or a model it picks goes to them. Each such
// config is an object with a provider and a baseURL, or enabled_providers, or JSON text with a "baseURL".
// The helper's own, and this test's: a sample of JSON text, and a provider list with no stand-in that must be refused.
const STAND_IN_CONFIGS = { "lib/stand-in-configs.mjs": 1, "test-real-model-guard.ts": 2 } satisfies Record<string, number>
function openCodeConfigsIn(name: string, text: string): number {
  const source = parsed(name, text)
  let count = 0
  const visit = (node: ts.Node) => {
    const keys = ts.isObjectLiteralExpression(node) ? node.properties.map(keyOf) : []
    const config = keys.includes("enabled_providers") || (keys.includes("provider") && /\bbaseURL\b/.test(node.getText(source)))
      || ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && /"baseURL"\s*:/.test(node.getText(source)))
    if (config) count++
    else ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}
assert.equal(openCodeConfigsIn("probe.ts", `JSON.stringify({ provider: { anthropic: { options: { baseURL: url, apiKey: "k" } } } })`), 1, "a provider pointed by hand")
assert.equal(openCodeConfigsIn("probe.ts", `const config = { enabled_providers: ["anthropic"] }`), 1, "a provider list by hand")
assert.equal(openCodeConfigsIn("probe.ts", `writeFile(path, '{"provider": {"anthropic": {"options": {"baseURL": "http://127.0.0.1:9"}}}}')`), 1, "a config's JSON text")
assert.equal(openCodeConfigsIn("probe.ts", `JSON.stringify(openCodeStandIn(url, "k"))`), 0, "the helper")
assert.equal(openCodeConfigsIn("probe.ts", `trace({ provider: "opencode", conversation: "c" })`), 0, "a provider named elsewhere")
const standInConfigs = new Map(Object.entries(STAND_IN_CONFIGS))
for (const [name, text] of sources) {
  const found = openCodeConfigsIn(name, text)
  const allowed = standInConfigs.get(name) ?? 0
  if (found > allowed) faults.push(`scripts/${name}: writes ${found} OpenCode provider config${found === 1 ? "" : "s"} by hand; point a stand-in with openCodeStandIn (scripts/scripted-harness-env.ts), which enables its provider alone`)
  else if (found < allowed) faults.push(`scripts/${name}: STAND_IN_CONFIGS allows ${allowed} config${allowed === 1 ? "" : "s"} it no longer writes; lower the count`)
}

// No file in the repository opts in: only the person does, for a run of their own. A suite, workflow or script that
// set MAKO_REAL_MODELS would run real models whoever ran it. In code (comments aside) an assignment, an object key or
// a command line that sets it; in any other file (package.json, a workflow, a config) any mention. Markdown is where
// the person reads how to set it, and isn't checked.
const OPT_IN_CODE = [
  new RegExp(String.raw`(?:MAKO_REAL_MODELS|\$\{REAL_MODELS_VARIABLE\})=1\s+(?:npm|npx|node|tsx|sh|bash|env|exec|\.\/|scripts\/)`, "g"),
  /\bMAKO_REAL_MODELS["'`]?\s*:/g,
  /\[\s*(?:REAL_MODELS_VARIABLE|["'`]MAKO_REAL_MODELS["'`])\s*\]\s*(?::|=(?!=))/g,
  /\.MAKO_REAL_MODELS\s*=(?!=)/g,
]
/** Files that set it, each with how many times and why no run of theirs reaches a real model through it. */
const OPT_IN_EXEMPT = {
  "scripts/test-real-model-guard.ts": { sets: 10, why: "its probes, children that start only stand-ins, and its patterns" },
  "scripts/test-live-provider-test.ts": { sets: 3, why: "realModelsAllowed's own cases, a pure function, and the shell's value put back" },
  "scripts/harness-checklist.ts": { sets: 1, why: "the checklist's line for the person, which docs/adding-a-harness.md is generated from" },
} satisfies Record<string, { sets: number; why: string }>
function optInsIn(file: string, text: string): number {
  if (/\.(?:[cm]?[jt]sx?)$/.test(file)) {
    const comments = commentsIn(parsed(file, text))
    return OPT_IN_CODE.flatMap((pattern) => [...text.matchAll(pattern)]).filter((match) => !comments.some(([start, end]) => match.index >= start && match.index < end)).length
  }
  return text.split("\n").filter((line) => line.includes("MAKO_REAL_MODELS") && !/^\s*(?:#|\/\/)/.test(line)).length
}
const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n")
  .filter((file) => file && !/\.(?:md|png|jpe?g|gif|ico|icns|webp|woff2?|ttf|otf|pdf|zip|gz|tgz|sqlite|db|wasm|node|mp4|mov|webm|wav|mp3)$/i.test(file) && existsSync(join(root, file)) && statSync(join(root, file)).isFile())
for (const file of Object.keys(OPT_IN_EXEMPT)) assert.ok(tracked.includes(file), `the opt-in exemption for ${file} names a file in the repository`)
const optInExempt = new Map(Object.entries(OPT_IN_EXEMPT))
const optIns = tracked.flatMap((file) => {
  const sets = optInsIn(file, readFileSync(join(root, file), "utf8"))
  const allowed = optInExempt.get(file)?.sets ?? 0
  return sets > allowed ? [`${file}: sets ${REAL_MODELS_VARIABLE} (${sets}); only the person sets it, for a run of their own`]
    : sets < allowed ? [`${file}: OPT_IN_EXEMPT allows ${allowed} and it sets ${REAL_MODELS_VARIABLE} ${sets} times; lower the count`] : []
})
faults.push(...optIns)
for (const [file, sample, sets] of [
  ["package.json", `"test:live": "MAKO_REAL_MODELS=1 npm run test:acp-registry"`, 1],
  [".github/workflows/x.yml", `    env:\n      MAKO_REAL_MODELS: "1"\n    # MAKO_REAL_MODELS stays unset`, 1],
  ["scripts/x.ts", `spawn("npm", ["test"], { env: { ...process.env, MAKO_REAL_MODELS: "1" } })\nprocess.env.MAKO_REAL_MODELS = "1"\nconst env = { [REAL_MODELS_VARIABLE]: "1" }`, 3],
  ["scripts/y.ts", `// MAKO_REAL_MODELS=1 npm run test:session-flows\nconsole.log("MAKO_REAL_MODELS=1 runs it")`, 0],
] as const) assert.equal(optInsIn(file, sample), sets, `an opt-in set in ${file} is counted`)

// Chains and CI. A suite whose every test is real refuses at the first, which is what running it means. One that mixes
// them would stop at its first real test without the opt-in and lose the rest: that test runs with --if-real-models
// and calls requireRealModels first, so it says it skipped. A script that calls realModelsFor around its real part, or
// is in CHAIN_SAFE, runs anywhere. CI (the gate's lists and the workflows) is held to the same, but for a line that
// opts in on purpose. A build or patch step is a suite's preparation, not one of its tests.
const PREPARE = /^(?:npm run(?: -s)? build[\w:-]*(?:\s|$)|esbuild |tsgo |node scripts\/(?:build|patch|prune)-)/
const npmScripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).scripts
const scriptOf = (part: string) => /(?:^|[\s"'])scripts\/([\w./-]+\.(?:ts|tsx|mts|mjs|js))(?=[\s"']|$)/.exec(part)?.[1]
/** The modules that define the chokepoints: importing one isn't reaching a real model, calling what it exports is. */
const CHOKEPOINT_MODULES: ReadonlySet<string> = new Set(["scratch-harness-home.ts", "lib/proof-host.ts", "lib/packaged-app.mjs", "opencode-free-models.ts", "lib/real-models.mjs"])
for (const name of CHOKEPOINT_MODULES) assert.ok(files.includes(name), `${name} is a chokepoint module that exists`)
/** The script itself, or the first helper it imports (however deep), that calls a chokepoint. */
function reacher(script: string, seen = new Set<string>()): string | undefined {
  if (seen.has(script) || CHOKEPOINT_MODULES.has(script)) return undefined
  seen.add(script)
  if (CHOKEPOINTS.test(sources.get(script) ?? "")) return script
  for (const next of imported(script)) {
    const found = reacher(next, seen)
    if (found) return found
  }
  return undefined
}
/**
 * "real": calls a chokepoint, itself or through a helper it imports; "guarded": only behind realModelsFor (its own or
 * the helper's) or a flag (CHAIN_SAFE); "none".
 */
function kind(script: string | undefined): "real" | "guarded" | "none" {
  const through = script && sources.has(script) ? reacher(script) : undefined
  if (!script || !through) return "none"
  const guarded = [script, through].some((name) => /\brealModelsFor\(/.test(sources.get(name) ?? ""))
  return guarded || script in CHAIN_SAFE ? "guarded" : "real"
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
    else {
      const through = reacher(script)
      faults.push(`${where}: runs scripts/${script}, which reaches a real model${through && through !== script ? ` through scripts/${through}` : ""}, beside other tests; call requireRealModels first in it and pass ${IF_REAL_MODELS_FLAG} here`)
    }
  }
  const named = /\bnpm run(?: -s)? ([\w:-]+)/.exec(part)?.[1]
  if (named && realSuites.has(named) && !part.includes(IF_REAL_MODELS_FLAG)) faults.push(`${where}: runs npm run ${named}, which reaches a real model, beside other tests; run its script with ${IF_REAL_MODELS_FLAG}`)
}
// A script that reaches a chokepoint only through a helper it imports is real too: run beside other tests, it would
// stop the chain at the helper's refusal rather than skip.
sources.set("probe-chained.ts", `import { world } from "./probe-helper.ts"\nawait world()`)
sources.set("probe-helper.ts", `export async function world() { return scratchHostHome("/tmp/x") }`)
try {
  assert.equal(kind("probe-chained.ts"), "real", "reaching a chokepoint through a helper")
  const before = faults.length
  hold("npm run probe", "tsx scripts/probe-chained.ts")
  assert.match(faults.splice(before).join("\n"), /runs scripts\/probe-chained\.ts, which reaches a real model through scripts\/probe-helper\.ts, beside other tests/)
} finally {
  sources.delete("probe-chained.ts")
  sources.delete("probe-helper.ts")
}
for (const [suite, command] of Object.entries(npmScripts)) if (!realSuites.has(suite)) for (const part of tests(command)) hold(`npm run ${suite}`, part)
const ciFiles = [
  ...readdirSync(join(root, ".github", "workflows")).map((name) => join(".github", "workflows", name)),
  ...readdirSync(scripts).filter((name) => /^ci-.*\.mjs$/.test(name)).map((name) => join("scripts", name)),
]
for (const file of ciFiles) {
  readFileSync(join(root, file), "utf8").split("\n").forEach((line, index) => {
    if (/^\s*(?:#|\/\/|\*)/.test(line)) return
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

// A sealed home takes none of this shell's account variables: Google's (Antigravity, Vertex), OpenRouter's and AWS's
// (OpenCode's providers, Bedrock) and any token, as well as each harness's own (`lib/account-variables.mjs`).
const shellAccounts = {
  GOOGLE_API_KEY: "shell", GOOGLE_APPLICATION_CREDENTIALS: "/shell.json", GOOGLE_GENAI_USE_VERTEXAI: "true", OPENROUTER_API_KEY: "shell",
  AWS_ACCESS_KEY_ID: "shell", CLAUDE_CODE_OAUTH_TOKEN: "shell", ANTHROPIC_AUTH_TOKEN: "shell", CURSOR_API_KEY: "shell",
}
const beforeAccounts = Object.fromEntries(Object.keys(shellAccounts).map((name) => [name, process.env[name]]))
Object.assign(process.env, shellAccounts)
try {
  await sandboxed("mako-account-variables", "any", async (sandbox) => {
    assert.deepEqual(Object.keys(shellAccounts).filter((name) => name in sandbox.env), [], "a sealed home takes no account variable from this shell")
  })
} finally {
  for (const [name, value] of Object.entries(beforeAccounts)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

// Harness launches, as this process (which loads the launch guard) starts them. A harness's own executable stands for
// it: a link to a system binary, so it is no test's stand-in script and the guard treats it as the real one.
const launchRefusal = (harness: string) => new RegExp(`refused starting ${harness} \\(.*\\) with no stand-in for its model .*: it sends prompts to .*, which isn't on this computer\\. It runs only with MAKO_REAL_MODELS=1`)
const EXECUTABLES = { claude: "claude", codex: "codex", grok: "grok", opencode: "opencode", devin: "devin", antigravity: "agy", cursor: "cursor-agent" } satisfies Record<string, string>
assert.deepEqual(Object.keys(EXECUTABLES).sort(), [...HARNESSES].sort(), "each harness the launch guard reads has an executable here")
const executables = new Map(Object.entries(EXECUTABLES))
function executableOf(harness: string): string {
  const executable = executables.get(harness)
  assert.ok(executable, `an executable for ${harness}`)
  return executable
}
let launches = 0
const onWindows = process.platform === "win32"
const local = "http://127.0.0.1:9"
const shelf = mkdtempSync(join(tmpdir(), "mako-launch-guard-"))
/**
 * Each harness's executable for these launches does nothing, and isn't a test's stand-in script, so the guard holds it
 * as the real harness: a link to the system's `true`, which takes any arguments; on Windows, where there's none, Node
 * linked under the harness's name and started on a script that exits (`lead`).
 */
const exits = join(shelf, "exits.js")
writeFileSync(exits, "")
const lead: string[] = onWindows ? [exits] : []
for (const name of Object.values(EXECUTABLES)) {
  if (!onWindows) symlinkSync(existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true", join(shelf, name))
  else try { linkSync(process.execPath, join(shelf, `${name}.exe`)) } catch { copyFileSync(process.execPath, join(shelf, `${name}.exe`)) }
}
/** A stand-in script a test writes into the temporary folder: a shell script, or a batch file on Windows. */
function standInScript(folder: string, name: string, lines: string[]): string {
  const path = join(folder, onWindows ? `${name}.cmd` : name)
  writeFileSync(path, onWindows ? ["@echo off", ...lines, ""].join("\r\n") : ["#!/bin/sh", ...lines, ""].join("\n"))
  chmodSync(path, 0o755)
  return path
}
/** Runs a stand-in script: directly, or on Windows through its shell, as Node runs a batch file only there. */
function runScript(path: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string }): Buffer {
  return onWindows ? execSync(`"${path}" ${args.join(" ")}`, options) : execFileSync(path, args, options)
}
/** A line that runs the harness on the shelf with the arguments its script was given. */
const runsShelf = (executable: string) => (onWindows ? `"${join(shelf, `${executable}.exe`)}" "${exits}" %*` : `exec "${join(shelf, executable)}" "$@"`)
const inPersonsHome = (harness: string) => new RegExp(`refused starting ${harness} \\(.*\\) in the person's own home \\(its \\w+\\)`)
try {
  for (const harness of HARNESSES) {
    await sandboxed("mako-launch-guard", harness, async (sandbox) => {
      const env: NodeJS.ProcessEnv = { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }
      const executable = executableOf(harness)
      const start = () => execFileSync(executable, [...lead, "-p", "hi"], { env, cwd: sandbox.project })
      const unpointed = modelEndpoint(harness, { env, cwd: sandbox.project })
      assert.equal(unpointed.standIn, false, `${harness}'s own default is a hosted model (${unpointed.endpoint})`)
      assert.throws(start, launchRefusal(harness), `${harness}, with nothing pointing it at a stand-in, is refused`)
      execFileSync(executable, ["--version"], { env, cwd: sandbox.project })
      const nowhere = pointNowhere(harness)
      assert.equal(modelEndpoint(harness, { args: nowhere.args, env: { ...env, ...nowhere.env }, cwd: sandbox.project }).standIn, true, `${harness} pointed nowhere reads as a stand-in (pointNowhere and stand-in-endpoints.mjs agree)`)
      execFileSync(executable, [...lead, ...nowhere.args, "-p", "hi"], { env: { ...env, ...nowhere.env }, cwd: sandbox.project })
      if (harness === "cursor") env["CURSOR_BACKEND_URL"] = local
      else await pointAt(harness, sandbox, local, env, "launch-guard")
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
    runScript(standInScript(own, "opencode", ["exit 0"]), ["run", "hi"], options)
  })
  await sandboxed("mako-launch-guard", "each", async (sandbox) => {
    const env = (extra: NodeJS.ProcessEnv) => ({ ...sandbox.env, ...extra })
    const standIn = openCodeStandIn(`${local}/v1`, "launch-guard", "openai")
    assert.deepEqual([standIn.enabled_providers, standIn.small_model], [["openai"], "openai/gpt-5-mini"], "OpenCode's stand-in enables its provider alone and names its small model there")
    const openCode = (config: OpenCodeStandIn & { model?: string }, args: string[] = []) => modelEndpoint("opencode", { args, env: env({ OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }) }).standIn
    assert.equal(openCode(standIn), true, "OpenCode's stand-in reads as one")
    assert.equal(openCode({ ...standIn, model: "opencode/big-pickle" }), false, "OpenCode with a model on a provider that isn't enabled")
    assert.equal(openCode({ ...standIn, small_model: "anthropic/claude-haiku-4-5" }), false, "OpenCode with a small model on a provider that isn't enabled")
    assert.equal(openCode(standIn, ["run", "-m", "opencode/big-pickle", "hi"]), false, "OpenCode run on a model of a provider that isn't enabled")
    assert.equal(openCode(standIn, ["run", "--model=openai/gpt-5", "hi"]), true, "OpenCode run on the stand-in's provider")
    assert.equal(modelEndpoint("codex", { env: env({ OPENAI_BASE_URL: `${local}/v1` }) }).standIn, false, "Codex's built-in provider takes no base URL from its environment")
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

  // However a script starts it: through a command that runs another, a shell's line in any of its forms, a lookup of
  // its path, or Node behind a shell (which loads the guard through NODE_OPTIONS). OpenCode with nothing set answers
  // from OpenCode Zen's hosted free models, so each is refused.
  await sandboxed("mako-launch-guard", "wrapped", async (sandbox) => {
    const options = { env: { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }, cwd: sandbox.project }
    const zen = launchRefusal("opencode")
    const line = "opencode run hi"
    const wrapped: [string, () => void][] = [
      ["nice", () => execFileSync("nice", ["-n", "5", "opencode", "run", "hi"], options)],
      ["env, its options and a variable", () => execFileSync("env", ["-u", "NOTHING", "OPENCODE_X=1", "opencode", "run", "hi"], options)],
      ["env -S", () => execFileSync("env", ["-S", line], options)],
      ["timeout", () => execFileSync("timeout", ["--signal", "TERM", "5", "opencode", "run", "hi"], options)],
      ["nohup", () => execFileSync("nohup", ["opencode", "run", "hi"], options)],
      ["caffeinate", () => execFileSync("caffeinate", ["-i", "opencode", "run", "hi"], options)],
      ["arch", () => execFileSync("arch", ["-arm64", "-e", "X=1", "opencode", "run", "hi"], options)],
      ["npx, its package", () => execFileSync("npx", ["-y", "opencode-ai@latest", "run", "hi"], options)],
      ["npx -c", () => execFileSync("npx", ["-c", line], options)],
      ["sh -c exec", () => execFileSync("sh", ["-c", `exec ${line}`], options)],
      ["bash -ec", () => execFileSync("bash", ["-ec", line], options)],
      ["bash -ic", () => execFileSync("bash", ["-ic", line], options)],
      ["zsh -lc", () => execFileSync("zsh", ["-lc", line], options)],
      ["fish -c", () => execFileSync("fish", ["-c", line], options)],
      ["$(which …)", () => execFileSync("sh", ["-c", "$(which opencode) run hi"], options)],
      ["`command -v …`", () => execFileSync("sh", ["-c", "`command -v opencode` run hi"], options)],
      ["its quoted path", () => execFileSync("sh", ["-c", `"${join(shelf, "opencode")}" run hi`], options)],
      ["pwsh -Command", () => execFileSync("pwsh", ["-NoProfile", "-Command", line], options)],
      ["pwsh -EncodedCommand", () => execFileSync("pwsh", ["-EncodedCommand", Buffer.from(line, "utf16le").toString("base64")], options)],
      ["powershell.exe -c", () => execFileSync("powershell.exe", ["-c", line], options)],
      ["cmd /c", () => execFileSync("cmd.exe", ["/d", "/s", "/c", line], options)],
      ["one inside another", () => execFileSync("nice", ["sh", "-c", `env timeout 5 ${line}`], options)],
    ]
    for (const [how, start] of wrapped) assert.throws(start, zen, how)
    const node = `"${process.execPath}" -e "require('node:child_process').execFileSync('opencode', ['run', 'hi'])"`
    const grandchild = spawnSync(node, { ...options, shell: true, encoding: "utf8" })
    assert.notEqual(grandchild.status, 0, "Node behind a shell starting it is refused")
    assert.match(grandchild.stderr, zen)

    // Every child is sealed, and loads the guard, though the environment it was given has neither: a host started
    // behind a wrapper or a shell is a sealed host.
    const report = `"${process.execPath}" -e "console.log(process.env.MAKO_SEALED + ' ' + Boolean(globalThis[Symbol.for('mako.harnessLaunchGuard')]))"`
    const bare = Object.fromEntries(Object.entries(options.env).filter(([name]) => name !== SEALED_VARIABLE && name !== "NODE_OPTIONS"))
    assert.equal(execSync(onWindows ? `echo %${SEALED_VARIABLE}%` : `echo $${SEALED_VARIABLE}`, { env: bare, encoding: "utf8" }).trim(), "1", "a child that isn't Node, as a packaged app's desktop isn't")
    assert.equal(execSync(report, { env: bare, encoding: "utf8" }).trim(), "1 true", "a Node grandchild behind a shell")
    if (!onWindows) assert.equal(execFileSync("nice", ["-n", "1", "sh", "-c", report], { env: bare, encoding: "utf8" }).trim(), "1 true", "and behind nice too")

    // A stand-in script in the temporary folder that runs the real harness is held as that harness: a shim that runs
    // it after something of its own (test-claude-sdk-startup.ts's) is no stand-in for its model.
    const own = join(sandbox.root, "bin")
    mkdirSync(own)
    assert.throws(() => runScript(standInScript(own, "claude-startup", [runsShelf("claude")]), ["-p", "hi"], options), launchRefusal("claude"), "a shim that runs the real harness")
    runScript(standInScript(own, "claude-pointed", [onWindows ? `set ANTHROPIC_BASE_URL=${local}` : `export ANTHROPIC_BASE_URL=${local}`, runsShelf("claude")]), ["-p", "hi"], options)

    // A stand-in on this computer isn't enough in the person's own home, where it may be a proxy to their account or a
    // local model they keep: the home, or a harness's folder in it, is refused, as is a launch with no home at all.
    const pointed = { ...options.env, ANTHROPIC_BASE_URL: local }
    const real = userInfo().homedir
    assert.throws(() => execFileSync("claude", [...lead, "-p", "hi"], { env: { ...pointed, HOME: real, USERPROFILE: real }, cwd: sandbox.project }), inPersonsHome("claude"), "their HOME")
    assert.throws(() => execFileSync("claude", [...lead, "-p", "hi"], { env: { ...pointed, CLAUDE_CONFIG_DIR: join(real, ".claude") }, cwd: sandbox.project }), inPersonsHome("claude"), "their Claude folder")
    const codex = pointNowhere("codex")
    assert.throws(() => execFileSync("codex", [...lead, ...codex.args, "exec", "hi"], { env: { ...options.env, CODEX_HOME: join(real, ".codex") }, cwd: sandbox.project }), inPersonsHome("codex"), "their Codex folder")
    const homeless = Object.fromEntries(Object.entries(pointed).filter(([name]) => name !== "HOME" && name !== "USERPROFILE"))
    assert.throws(() => execFileSync("claude", [...lead, "-p", "hi"], { env: homeless, cwd: sandbox.project }), inPersonsHome("claude"), "no home")
    execFileSync("claude", [...lead, "-p", "hi"], { env: pointed, cwd: sandbox.project })

    // The Cursor SDK's child, which Mako starts on Node with no NODE_OPTIONS, is held where it starts.
    const child = join(shelf, "cursor", "sdk", "child.js")
    mkdirSync(dirname(child), { recursive: true })
    writeFileSync(child, "")
    assert.throws(() => execFileSync(process.execPath, ["--max-old-space-size=512", child], options), launchRefusal("cursor"), "the Cursor SDK's child")
    execFileSync(process.execPath, [child], { ...options, env: { ...options.env, CURSOR_BACKEND_URL: local } })
  })
} finally {
  rmSync(shelf, { recursive: true, force: true })
}

// A sealed host: the chokepoint for every harness a host starts, however the host itself was started. This process
// loaded the launch guard, so every host it makes is sealed, as is every host a child of it starts. The host reads
// each harness's model through the harness contract (`modelEndpoint`) as it launches one for a session, a run or a
// utility call, and refuses one that isn't on this computer or that runs in the user's own home.
assert.equal(process.env[SEALED_VARIABLE], "1", "the launch guard seals this process, so every host it makes is sealed")
const outside = /A sealed host \(MAKO_SEALED=1\) starts [\w-]+ only on a model on this computer; this launch sends its prompts to /
const usersHome = /A sealed host \(MAKO_SEALED=1\) doesn't start [\w-]+ in the user's own home/
const stores = new NativeStores(false)
const hostRoot = mkdtempSync(join(tmpdir(), "mako-sealed-host-"))
let sealedHarnesses = 0
try {
  const host = createHarnessHost(detachedHarnessContext(stores, join(hostRoot, "harnesses")))
  for (const harness of HARNESSES) {
    await sandboxed("mako-sealed-host", harness, async (sandbox) => {
      const env: NodeJS.ProcessEnv = { ...sandbox.env }
      const refusal = () => host.accounts.sealedRefusal(harness, env, sandbox.project)
      assert.match(refusal() ?? "", outside, `a sealed host doesn't start ${harness} on its own default, a hosted model`)
      if (harness === "cursor") env["CURSOR_BACKEND_URL"] = local
      else await pointAt(harness, sandbox, local, env, "sealed-host")
      assert.equal(refusal(), undefined, `it starts ${harness} pointed at a stand-in`)
      assert.equal(modelEndpoint(harness, { env, cwd: sandbox.project }).standIn, true, `and the launch guard reads ${harness} alike`)
      const real = userInfo().homedir
      assert.match(host.accounts.sealedRefusal(harness, { ...env, HOME: real, USERPROFILE: real }, sandbox.project) ?? "", usersHome, `but not in the user's own home, stand-in or not`)
      sealedHarnesses += 1
    })
  }

  // The host and the launch guard read each harness's model alike, as each harness reads it.
  await sandboxed("mako-sealed-host", "readers", async (sandbox) => {
    const agree = (harness: string, env: NodeJS.ProcessEnv, standIn: boolean, what: string) => {
      assert.equal(modelEndpoint(harness, { env, cwd: sandbox.project }).standIn, standIn, `the launch guard: ${what}`)
      assert.equal(host.accounts.sealedRefusal(harness, env, sandbox.project) === undefined, standIn, `a sealed host: ${what}`)
    }
    const base = { ...sandbox.env }
    // Claude applies each settings file's `env` over the process's: managed, the project's local and shared, the user's.
    mkdirSync(join(sandbox.home, ".claude"), { recursive: true })
    writeFileSync(join(sandbox.home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } }))
    agree("claude", { ...base, ANTHROPIC_BASE_URL: local }, false, "Claude's user settings put it back on Anthropic's API over a stand-in in its environment")
    writeFileSync(join(sandbox.home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: local } }))
    agree("claude", base, true, "Claude pointed by its user settings")
    mkdirSync(join(sandbox.project, ".claude"), { recursive: true })
    writeFileSync(join(sandbox.project, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }))
    agree("claude", base, false, "a project's settings over the user's")
    writeFileSync(join(sandbox.project, ".claude", "settings.local.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: local, CLAUDE_CODE_USE_VERTEX: "1" } }))
    agree("claude", base, false, "a project's local settings turning Vertex on")
    rmSync(join(sandbox.project, ".claude"), { recursive: true, force: true })
    agree("claude", { ...base, CLAUDE_CODE_USE_BEDROCK: "1" }, false, "Claude on Bedrock")
    agree("codex", { ...base, OPENAI_BASE_URL: `${local}/v1` }, false, "Codex's built-in provider, which takes no base URL from its environment")
    agree("opencode", base, false, "OpenCode Zen")
    agree("opencode", { ...base, OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeStandIn(`${local}/v1`, "sealed")) }, true, "OpenCode's stand-in")
    agree("opencode", { ...base, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...openCodeStandIn(`${local}/v1`, "sealed"), model: "opencode/big-pickle" }) }, false, "OpenCode on a model of a provider that isn't enabled")
    agree("grok", { ...base, GROK_XAI_API_BASE_URL: local, GROK_CLI_CHAT_PROXY_BASE_URL: "https://api.x.ai" }, false, "Grok with one base URL left on xAI")
    agree("antigravity", { ...base, GOOGLE_GEMINI_BASE_URL: local, GOOGLE_GENAI_USE_VERTEXAI: "true" }, false, "Antigravity on Vertex")
    agree("devin", { ...base, WINDSURF_API_SERVER_URL: local }, true, "Devin's server")
    agree("cursor", { ...base, CURSOR_BACKEND_URL: "https://api2.cursor.sh" }, false, "Cursor's agent service")
    // A test's stand-in for the Cursor SDK's whole child sends nothing; the SDK's own child sends to Cursor unless pointed.
    assert.equal(host.accounts.sealedRefusal("cursor", { ...base, CURSOR_SDK_CHILD: join(sandbox.root, "child.mjs") }, sandbox.project), undefined, "a stand-in for the Cursor SDK's child")
    assert.match(host.accounts.sealedRefusal("cursor", { ...base, CURSOR_SDK_CHILD: cursorSdkChildEntry() }, sandbox.project) ?? "", outside, "the Cursor SDK's own child named")
  })

  // Where the host launches: a session's, a run's and a utility call's launch is held, whether the harness keeps
  // accounts or not; reading a harness's settings or sign-in (no holder) sends nothing and isn't.
  const bare = createProviderHost(detachedHarnessContext(stores, join(hostRoot, "bare")))
  const fixture = { via: "`FIXTURE_URL`", read: ({ env }: { env: NodeJS.ProcessEnv }) => placed(env["FIXTURE_URL"] || "https://fixture.example.com") }
  const hosted: NodeJS.ProcessEnv = { PATH: process.env["PATH"], HOME: join(hostRoot, "home") }
  const nearby: NodeJS.ProcessEnv = { ...hosted, FIXTURE_URL: local }
  bare.accounts.readsModelAt("fixture", fixture)
  for (const holder of [{ kind: "session", binding: "one" }, { kind: "run" }, { kind: "utility" }] as const)
    await assert.rejects(bare.accounts.launch("fixture", hosted, { holder, trackCredential: false }), outside, `a ${holder.kind}'s launch on a hosted model`)
  ;(await bare.accounts.launch("fixture", nearby, { holder: { kind: "run" }, trackCredential: false })).hold?.release()
  ;(await bare.accounts.launch("fixture", hosted, { trackCredential: false })).hold?.release()
  await assert.rejects(bare.accounts.launch("fixture", { ...nearby, HOME: userInfo().homedir }, { holder: { kind: "run" }, trackCredential: false }), usersHome, "a launch in the user's own home")
  bare.accountCapabilities.register({
    provider: "fixture-accounts", mode: "selectable", label: "Fixture", loginCommand: "fixture", listAccounts: async () => [],
    accountEnv: async (_name, env) => env, selectedAccount: (name) => ({ name: name ?? "default", dir: join(hostRoot, "accounts", name ?? "default") }),
    credentialRevision: async () => "one", accountUsage: async () => ({ status: "unavailable" }), removeAccount: async () => ({}),
  })
  bare.accounts.readsModelAt("fixture-accounts", fixture)
  await assert.rejects(bare.accounts.launch("fixture-accounts", hosted, { holder: { kind: "session", binding: "two" }, trackCredential: false }), outside, "a launch on an account, on a hosted model")
  ;(await bare.accounts.launch("fixture-accounts", nearby, { holder: { kind: "session", binding: "two" }, trackCredential: false })).hold?.release()

  // The person's own host isn't sealed: it reads nothing and refuses nothing.
  delete process.env[SEALED_VARIABLE]
  try {
    const persons = createProviderHost(detachedHarnessContext(stores, join(hostRoot, "persons")))
    persons.accounts.readsModelAt("fixture", fixture)
    assert.equal(persons.accounts.sealedRefusal("fixture", hosted, undefined), undefined, "an unsealed host refuses nothing")
    ;(await persons.accounts.launch("fixture", hosted, { holder: { kind: "run" }, trackCredential: false })).hold?.release()
  } finally {
    process.env[SEALED_VARIABLE] = "1"
  }

  // A packaged app's desktop hands its environment to the host it starts, which is sealed whatever its caller says.
  const packaged = new PackagedApp({ executable: process.execPath, root: join(hostRoot, "app"), workspace: hostRoot, env: { HOME: join(hostRoot, "app-home"), npm_config_prefix: undefined, NPM_CONFIG_PREFIX: undefined, [SEALED_VARIABLE]: "0" } })
  assert.equal(packaged.environment()[SEALED_VARIABLE], "1", "a packaged app's host is sealed")
} finally {
  rmSync(hostRoot, { recursive: true, force: true })
}

console.log(`Real-model guard: of ${files.length} scripts none reaches a credential or key around the chokepoints (${Object.keys(EXEMPT).length} named that send nothing); ${realSuites.size} npm suites are real-model scripts alone and refuse; chains and CI (${ciFiles.length} files) skip each of their ${skipped} real parts; the guard refuses without ${REAL_MODELS_VARIABLE}=1 and skips in a chain, and each of the ${Object.keys(CHOKEPOINT_CALLS).length} chokepoints refuses before it makes or reads anything; the ${starters.length} scripts that can start a harness load the launch guard, and each of ${launches} harnesses is refused with nothing pointing it at a stand-in, however it is started, and starts once pointed at one; a sealed host refuses each of ${sealedHarnesses} on a hosted model or in the user's own home`)
