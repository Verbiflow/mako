import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import ts from "typescript"
import { z } from "zod"
import { HARNESSES, HARNESS_RUNS_AS } from "@mako/host/harnesses/harness-list"
import { REAL_MODELS_VARIABLE } from "./lib/real-models.mjs"

/**
 * An advisory lint, run by hand (`npm run check:real-model-reach`) and never by CI: it warns about code that would
 * reach a real model if the seal weren't there, and always exits 0. What holds at run time is the seal and the launch
 * guard (`scripts/lib/harness-seal.mjs`, `harness-launch-guard.mjs`, held by `test:credential-seal` and
 * `test:real-model-guard`): every guarded process runs in a sealed home with no account variable, and a harness started
 * with no stand-in for its model is refused. So no rule here keeps a list of files that may break it; the few files
 * named below show or implement what a rule looks for, and say why.
 *
 * It warns about:
 * - a file that sets `MAKO_REAL_MODELS`, which only the person sets, for a run of their own;
 * - an OpenCode provider config written by hand, which leaves OpenCode Zen's hosted models on beside a stand-in;
 * - a common line that changes PATH and names a harness, which can find the harness past the guard's shims;
 * - code a script writes for Node that imports a bare path, which Windows reads as a URL with scheme `c:`;
 * - a host file outside a harness's folder that gathers several harnesses without keying its table by `HarnessId`;
 * - a helper that starts a host of its own without sealing it.
 */
const PackageScripts = z.object({ scripts: z.record(z.string(), z.string()) })
const scripts = import.meta.dirname
const root = join(scripts, "..")
const warnings: string[] = []

function walk(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : walk(path)
    return /\.(?:ts|tsx|mts|mjs|js)$/.test(name) ? [path] : []
  })
}
const sources = new Map(walk(scripts).map((path) => [relative(scripts, path).split("\\").join("/"), readFileSync(path, "utf8")]))
function parsed(name: string, text: string): ts.SourceFile {
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}
/** Where `source`'s comments are, as [start, end). */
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
const keyOf = (property: ts.ObjectLiteralElementLike) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined

// The opt-in. In code (comments aside) an assignment, an object key or a command line that sets it; in any other file
// (package.json, a workflow, a config) any mention. Markdown is where the person reads how to set it, and isn't read.
const OPT_IN_CODE = [
  new RegExp(String.raw`(?:MAKO_REAL_MODELS|\$\{REAL_MODELS_VARIABLE\})=1\s+(?:npm|npx|node|tsx|sh|bash|env|exec|\.\/|scripts\/)`, "g"),
  /\bMAKO_REAL_MODELS["'`]?\s*:/g,
  /\[\s*(?:REAL_MODELS_VARIABLE|["'`]MAKO_REAL_MODELS["'`])\s*\]\s*(?::|=(?!=))/g,
  /\.MAKO_REAL_MODELS\s*=(?!=)/g,
]
/** The files that set it to test it, each with why: no run of theirs reaches a real model through it. */
const SETS_THE_OPT_IN = new Map([
  ["scripts/test-real-model-guard.ts", "its probes, children that start only stand-ins"],
  ["scripts/test-live-provider-test.ts", "realModelsAllowed's own cases, a pure function, and the shell's value put back"],
  ["scripts/harness-checklist.ts", "the checklist's line for the person, which docs/adding-a-harness.md is generated from"],
  ["scripts/check-real-model-reach.ts", "this lint's patterns and their samples"],
])
function optInsIn(file: string, text: string): number {
  if (/\.(?:[cm]?[jt]sx?)$/.test(file)) {
    const comments = commentsIn(parsed(file, text))
    return OPT_IN_CODE.flatMap((pattern) => [...text.matchAll(pattern)]).filter((match) => !comments.some(([start, end]) => match.index >= start && match.index < end)).length
  }
  return text.split("\n").filter((line) => line.includes("MAKO_REAL_MODELS") && !/^\s*(?:#|\/\/)/.test(line)).length
}
for (const [file, sample, sets] of [
  ["package.json", `"test:live": "MAKO_REAL_MODELS=1 npm run test:acp-registry"`, 1],
  [".github/workflows/x.yml", `    env:\n      MAKO_REAL_MODELS: "1"\n    # MAKO_REAL_MODELS stays unset`, 1],
  ["scripts/x.ts", `spawn("npm", ["test"], { env: { ...process.env, MAKO_REAL_MODELS: "1" } })\nprocess.env.MAKO_REAL_MODELS = "1"\nconst env = { [REAL_MODELS_VARIABLE]: "1" }`, 3],
  ["scripts/y.ts", `// MAKO_REAL_MODELS=1 npm run test:session-flows\nconsole.log("MAKO_REAL_MODELS=1 runs it")`, 0],
] as const) assert.equal(optInsIn(file, sample), sets, `an opt-in set in ${file} is counted`)
const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n")
  .filter((file) => file && !/\.(?:md|png|jpe?g|gif|ico|icns|webp|woff2?|ttf|otf|pdf|zip|gz|tgz|sqlite|db|wasm|node|mp4|mov|webm|wav|mp3)$/i.test(file) && existsSync(join(root, file)) && statSync(join(root, file)).isFile())
for (const file of tracked) {
  if (SETS_THE_OPT_IN.has(file)) continue
  const sets = optInsIn(file, readFileSync(join(root, file), "utf8"))
  if (sets) warnings.push(`${file}: sets ${REAL_MODELS_VARIABLE} (${sets}); only the person sets it, for a run of their own`)
}

// OpenCode stand-ins: a config that points a provider at a stand-in comes from openCodeStandIn, which enables that
// provider alone and names its small model on it. Each config written by hand is an object with a provider and a
// baseURL, or enabled_providers, or JSON text with a "baseURL".
/** The files that write one on purpose, each with why. */
const WRITES_OPENCODE_CONFIGS = new Map([
  ["lib/stand-in-configs.mjs", "openCodeStandIn itself"],
  ["test-real-model-guard.ts", "the provider lists a sealed host's reader must refuse"],
  ["check-real-model-reach.ts", "this lint's samples"],
])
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
for (const [name, text] of sources) {
  if (WRITES_OPENCODE_CONFIGS.has(name)) continue
  const found = openCodeConfigsIn(name, text)
  if (found) warnings.push(`scripts/${name}: writes ${found} OpenCode provider config${found === 1 ? "" : "s"} by hand; point a stand-in with openCodeStandIn (scripts/scripted-harness-env.ts), which enables its provider alone`)
}

// A line that changes its PATH and names a harness: whatever runs it there can find the harness in the folder put
// first, past the guard's shims. The common forms, not every way a shell can spell one.
const HARNESS_COMMANDS = [...new Set([...HARNESS_RUNS_AS.values()].flatMap((runsAs) => runsAs.executables))].map((name) => name.replace(/[-.]/g, "\\$&"))
const PATH_CHANGE = /(?:^|[\s;&|("'`])(?:PATH=|path=\(|env\s+-[iPS]\b|env\s+--ignore-environment\b|unset\s+PATH\b|set\s+-g?x\s+PATH\b|\$env:PATH\s*=|os\.environ\[["']PATH["']\]\s*=)/
const HARNESS_WORD = new RegExp(String.raw`(?:^|[\s;&|("'\`/])(?:${HARNESS_COMMANDS.join("|")})(?=$|[\s;&|)"'\`])`)
const changesPathForAHarness = (line: string) => PATH_CHANGE.test(line) && HARNESS_WORD.test(line)
for (const line of [
  `execSync("PATH=/opt/bin:$PATH claude -p hi")`, `env -i HOME=/tmp codex exec hi`, `unset PATH; exec grok -p hi`,
  `path=(/opt/bin $path); opencode run hi`, `set -gx PATH /opt/bin $PATH; claude`, `$env:PATH = "C:\\bin"; codex exec hi`,
  `os.environ['PATH'] = '/opt/bin'; subprocess.run(["claude"])`, `env -S "PATH=/opt/bin devin"`,
]) assert.ok(changesPathForAHarness(line), `a PATH change before a harness: ${line}`)
for (const line of [`PATH=/opt/bin npm run build`, `execSync("claude -p hi")`, `PATH=/opt/bin cat claude.log`])
  assert.equal(changesPathForAHarness(line), false, `no PATH change before a harness: ${line}`)
/** The files that show each form on purpose, each with why. */
const SHOWS_PATH_FORMS = new Map([
  ["test-real-model-guard.ts", "each form the shims and the guard hold, on stand-ins"],
  ["test-credential-seal.ts", "the seal's limit-2 lines, on stand-ins"],
  ["check-real-model-reach.ts", "this lint's samples"],
])
const shellFiles = [...sources.keys(), ...readdirSync(scripts, { recursive: true }).map((name) => String(name).split("\\").join("/")).filter((name) => /\.(?:sh|ps1)$/.test(name) && !name.split("/").includes("node_modules"))]
for (const name of shellFiles) {
  if (SHOWS_PATH_FORMS.has(name)) continue
  const text = sources.get(name) ?? readFileSync(join(scripts, name), "utf8")
  text.split("\n").forEach((line, index) => {
    if (!/^\s*(?:#|\/\/|\*)/.test(line) && changesPathForAHarness(line)) warnings.push(`scripts/${name}:${index + 1}: changes PATH and names a harness; start it by name with the shims first`)
  })
}
const npmScripts = Object.entries(PackageScripts.parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).scripts)
for (const [script, command] of npmScripts) if (changesPathForAHarness(command)) warnings.push(`package.json: npm run ${script} changes PATH and names a harness`)

// Code a script writes for Node to run imports a module by its URL: a bare path is a URL with scheme `c:` on Windows,
// which Node's loader refuses, so the script fails there before it checks anything.
const BARE_IMPORT = /(?:\bfrom\s+|\bimport\(\s*)\$\{JSON\.stringify\((?:path\.)?(?:join|resolve)\(/g
const bareImportsIn = (text: string) => [...text.matchAll(BARE_IMPORT)].length
// The samples are built in parts, so this file's own text holds none.
const written = "${JSON.stringify("
assert.equal(bareImportsIn(`\`import { x } from ${written}join(scripts, "x.mjs"))}\``), 1, "an import of a bare path in written code")
assert.equal(bareImportsIn(`\`await import(${written}resolve(root, "x.mjs"))})\``), 1, "a dynamic import of one")
assert.equal(bareImportsIn("`import { x } from ${JSON.stringify(pathToFileURL(join(scripts, \"x.mjs\")).href)}`"), 0, "an import of its URL")
for (const [name, text] of sources) if (bareImportsIn(text)) warnings.push(`scripts/${name}: code it writes imports a bare path, which Windows reads as a URL with scheme c:; import pathToFileURL(path).href`)

// One list a harness joins (`harnesses/harness-list.ts`): the host's only files outside a harness's folder that import
// from several harnesses' are that list and the tables it keys, each keyed by its `HarnessId`, so the compiler holds
// them to it. A list of a harness's parts of its own (a Map, an array) is one a harness could be left out of.
const harnessFolders: string[] = HARNESSES.map(({ provider }) => provider)
const hostSources = join(root, "packages", "host", "src")
for (const file of walk(hostSources)) {
  if (!file.endsWith(".ts") || harnessFolders.some((harness) => relative(join(hostSources, "harnesses"), file).startsWith(`${harness}${sep}`))) continue
  const text = readFileSync(file, "utf8")
  const reached = new Set([...text.matchAll(/\bfrom\s+"([^"]+)"/g)].map(([, specifier]) => relative(join(hostSources, "harnesses"), resolve(dirname(file), specifier ?? "")).split(sep)[0]).filter((first) => harnessFolders.includes(first ?? "")))
  const name = relative(hostSources, file).split(sep).join("/")
  if (reached.size < 2 || name === "harnesses/harness-list.ts") continue
  if (!/satisfies Readonly<Record<HarnessId, /.test(text) || /new Map\(\[|=\s*\[\s*install/.test(text)) warnings.push(`packages/host/src/${name}: gathers several harnesses outside harness-list.ts; key a table by HarnessId instead`)
}

// A helper that starts a host of its own seals it (`MAKO_SEALED=1` unless the person opted in), so a script that has
// the guard only from the `.npmrc` still gets the host's check on each launch.
for (const name of ["lib/dev-host.mjs", "lib/packaged-app.mjs", "lib/desk-iteration.mjs"])
  if (!/\.\.\.!realModelsAllowed\([^)]*\) && \{ MAKO_SEALED: "1" \}/.test(sources.get(name) ?? "")) warnings.push(`scripts/${name}: starts a host without sealing it`)

for (const warning of warnings) console.warn(`warning: ${warning}`)
console.log(`Real-model reach (advisory, never in CI): ${warnings.length} warning${warnings.length === 1 ? "" : "s"} over ${sources.size} scripts and ${tracked.length} tracked files`)
