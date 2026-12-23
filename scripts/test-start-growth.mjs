import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { changeGraphs, describeGrowth, GROWTH_LIMIT, startGrowth } from "./lib/start-growth.mjs"

// check-host-headless.mjs fails one change that adds GROWTH_LIMIT or more to what a headless host's start loads, and
// never fails ordinary work, however much of it piles up.
const root = "packages/host/dist/mako-host.js"
const KB = 1024

// One change: the start's root now imports a module the start before it didn't have.
const joining = (bytes) => startGrowth({
  root,
  loaded: new Map([[root, 4 * KB], ["packages/host/dist/feature.js", bytes]]),
  now: new Map([[root, ["packages/host/dist/feature.js"]]]),
  base: new Map([[root, []], ["packages/host/dist/feature.js", null]]),
})
assert.equal(GROWTH_LIMIT, 150 * KB)
assert.equal(joining(149 * KB).fails, false, "a change adding 149 KB passes")
assert.equal(joining(149 * KB).added, 149 * KB)
assert.equal(joining(150 * KB).fails, true, "a change adding 150 KB fails")
assert.equal(joining(150 * KB).joined[0].via, root, "and names the import that brought it")
assert.match(describeGrowth(joining(150 * KB), "0123456789abcdef"), /adds 150 KB .* past the 150 KB .*\n {2}150 KB joined through mako-host\.js: feature\.js 150 KB\nLoad what only some uses need where it's used/s)

// A hundred changes of 10 KB each, every one judged against the one before it, as CI judges each merge: each passes,
// though together they add 1,000 KB.
const steps = []
for (let step = 1; step <= 100; step += 1) {
  const added = `packages/host/dist/feature-${step}.js`
  const loaded = new Map([[root, 4 * KB], ...steps.map((path) => [path, 10 * KB]), [added, 10 * KB]])
  const growth = startGrowth({ root, loaded, now: new Map([[root, [...steps, added]]]), base: new Map([[root, steps.slice()], [added, null]]) })
  assert.equal(growth.added, 10 * KB, `step ${step} adds its own 10 KB`)
  assert.equal(growth.fails, false, `step ${step} passes`)
  steps.push(added)
}
assert.ok(steps.length * 10 * KB > GROWTH_LIMIT * 6, "together they're far past what one change may add")

// What a package's index brings in, module after module, is named by the import in the old start that brought it.
const chain = startGrowth({
  root,
  loaded: new Map([[root, 4 * KB], ["packages/host/dist/core.js", 4 * KB], ["node_modules/big/index.js", 100 * KB], ["node_modules/big/part.js", 80 * KB]]),
  now: new Map([[root, ["packages/host/dist/core.js"]], ["packages/host/dist/core.js", ["node_modules/big/index.js"]], ["node_modules/big/index.js", ["node_modules/big/part.js"]]]),
  base: new Map([["packages/host/dist/core.js", []]]),
})
assert.deepEqual(chain.joined.map((each) => [each.path, each.via]), [["node_modules/big/index.js", "packages/host/dist/core.js"], ["node_modules/big/part.js", "packages/host/dist/core.js"]])
assert.match(describeGrowth(chain, "0123456789abcdef"), /180 KB joined through core\.js: big\/index\.js 100 KB, big\/part\.js 80 KB/)

// A changed file that grew counts its growth; one a change no longer imports counts as left.
const shrank = startGrowth({
  root,
  loaded: new Map([[root, 4 * KB], ["packages/host/dist/small.js", 1 * KB]]),
  now: new Map([[root, ["packages/host/dist/small.js"]]]),
  base: new Map([[root, ["packages/host/dist/small.js", "packages/host/dist/big.js"]], ["packages/host/dist/big.js", []]]),
  before: new Map([[root, 3 * KB]]),
  gone: new Map([["packages/host/dist/big.js", 400 * KB]]),
})
assert.equal(shrank.added, 1 * KB - 400 * KB, "a change that drops a big import adds less than nothing")

// The graphs from a real change, read with Git: a temporary repository whose host package has a root and a big module.
const repo = mkdtempSync(join(tmpdir(), "start-growth-"))
try {
  const write = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text) }
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  git("init", "-q")
  git("config", "user.email", "someone@example.com")
  git("config", "user.name", "someone")
  // The package compiles as NodeNext, as Mako's do; alone, without its package.json, that would read it as CommonJS.
  write("packages/host/tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2023", verbatimModuleSyntax: true } }))
  write("packages/host/src/big.ts", "export const big = 1\n")
  write("packages/host/src/part.ts", "import { big } from \"./big.js\"\nexport const part = big\n")
  const commit = (text) => { write("packages/host/src/mako-host.ts", text); git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", "start"); return git("rev-parse", "HEAD") }
  const record = (edges) => ({
    loaded: [[root, 4 * KB], ["packages/host/dist/big.js", 300 * KB], ["packages/host/dist/part.js", 2 * KB], ["packages/host/dist/piece.js", 2 * KB]]
      .filter(([path]) => path === root || edges.some(([, , to]) => to === path)).map(([path, bytes]) => ({ path, bytes })),
    imports: edges,
  })
  const grown = (base, edges) => startGrowth(changeGraphs(repo, record(edges), base))
  const toBig = [root, "./big.js", "packages/host/dist/big.js"]

  // A lazy import made static: the big module joins the start.
  let base = commit("export const later = () => import(\"./big.js\")\n")
  write("packages/host/src/mako-host.ts", "import \"./big.js\"\n")
  let growth = grown(base, [toBig])
  assert.equal(growth.fails, true, "a dynamic import the change made static joins")
  assert.deepEqual(growth.joined.map((each) => each.path), ["packages/host/dist/big.js"])

  // A static import added beside a dynamic one the file keeps for its first use: the start's record has one edge for
  // both, and the module joins all the same.
  base = commit("export const later = () => import(\"./big.js\")\n")
  write("packages/host/src/mako-host.ts", "import \"./big.js\"\nexport const later = () => import(\"./big.js\")\n")
  growth = grown(base, [toBig])
  assert.equal(growth.fails, true, "a static import beside a lazy one joins")

  // A file with a dynamic import that runs at start, changed for another reason: nothing joined.
  base = commit("export const now = () => import(\"./big.js\")\nvoid now()\n")
  write("packages/host/src/mako-host.ts", "export const now = () => import(\"./big.js\")\nvoid now()\nexport const also = 1\n")
  growth = grown(base, [toBig])
  assert.equal(growth.joined.length, 0, "a dynamic import that ran before and still does was in the start")
  assert.ok(growth.added > 0 && growth.added < 4 * KB, "only the file's own growth counts")

  // Code moved to a renamed file, committed or not yet added: the start is the same.
  base = commit("import \"./part.js\"\n")
  write("packages/host/src/mako-host.ts", "import \"./piece.js\"\n")
  renameSync(join(repo, "packages/host/src/part.ts"), join(repo, "packages/host/src/piece.ts"))
  const moved = [[root, "./piece.js", "packages/host/dist/piece.js"], ["packages/host/dist/piece.js", "./big.js", "packages/host/dist/big.js"]]
  for (const staged of [false, true]) {
    if (staged) git("add", "-A")
    growth = grown(base, moved)
    assert.ok(!growth.joined.some((each) => each.path === "packages/host/dist/big.js"), `a rename (${staged ? "staged" : "untracked"}) brings nothing new`)
    assert.ok(Math.abs(growth.added) < 4 * KB, `a rename (${staged ? "staged" : "untracked"}) nets to about nothing, not the 300 KB it imports`)
  }

  // A package the change no longer imports, which nothing else in the start imports either, left it.
  write("node_modules/wire/package.json", JSON.stringify({ name: "wire", type: "module", exports: { ".": { import: "./esm/index.js", require: "./cjs/index.js" } } }))
  write("node_modules/wire/esm/index.js", "export * from \"./part.js\"\n")
  write("node_modules/wire/esm/part.js", "export const part = 1\n")
  base = commit("import { part } from \"wire\"\nexport const value = part\n")
  write("packages/host/src/mako-host.ts", "export const value = 1\n")
  growth = grown(base, [])
  assert.deepEqual(growth.left.map((each) => each.path).sort(), ["node_modules/wire/esm/index.js", "node_modules/wire/esm/part.js"], "the package's modules left the start")
  assert.ok(growth.added < 0, "and the change added less than nothing")
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log("PASS: one change adding 150 KB to the start fails, 149 KB passes, a hundred 10 KB changes each pass; changes read from Git count a lazy import made static, nothing for a rename and a dropped package as left")
