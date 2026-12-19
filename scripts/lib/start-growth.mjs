import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { join, posix, relative, sep } from "node:path"
import ts from "typescript"
import { z } from "zod"

/**
 * What one change added to the JavaScript a headless host's start loads, without building the code it started from.
 *
 * The start's own record names every module it loaded and every import it followed (`host-start-recorder.mjs`). The
 * start before the change is that same graph with the change's own files read as they were: a file the change didn't
 * touch imports what it imports now, statically or as it ran; a changed one imports what its old source did, its
 * dynamic imports only those it still imports only dynamically and that ran now (one the change made static joins); a file
 * the change added wasn't there; one it removed was, with its old imports. What the start loads now that the old graph
 * doesn't reach joined with the change; a changed file loaded both times grew or shrank by its source's change; a
 * module only the old graph reaches left. Their sum is what the change added.
 *
 * A change adding `GROWTH_LIMIT` or more fails `check-host-headless.mjs`: one feature that put a package or a domain
 * into every start. Many small changes each pass, however much they add up to, so ordinary work never fails it.
 * What it can't see: a dependency's own growth in a version bump, and a dynamic import in a file the change didn't
 * touch that runs at start only because changed code now calls it.
 */
export const GROWTH_LIMIT = 150 * 1024

/**
 * The rule, on graphs: `loaded` is what the start loads now (path → bytes); `now` the imports it followed (path → the
 * paths it imported); `base` the changed files' imports before the change (path → paths, or `null` for a file the
 * change added); `before` a changed file's bytes before it, where known; `gone` the bytes of modules only the old graph
 * reaches. Returns what the change added and why.
 */
export function startGrowth({ root, loaded, now, base, before = new Map(), gone = new Map() }) {
  const reached = new Set()
  const stack = [root]
  while (stack.length) {
    const path = stack.pop()
    if (reached.has(path)) continue
    const edges = base.has(path) ? base.get(path) : now.get(path)
    if (edges === null) continue
    reached.add(path)
    for (const next of edges ?? []) stack.push(next)
  }
  const joined = []
  const grew = []
  for (const [path, bytes] of loaded) {
    if (!reached.has(path)) joined.push({ path, bytes })
    else if (before.has(path) && before.get(path) !== bytes) grew.push({ path, bytes: bytes - before.get(path) })
  }
  // Each module that joined, by the module already in the old start whose new import brought it, directly or through
  // others that joined with it: the import to load at its use.
  const via = new Map()
  const entries = [...now].filter(([parent]) => reached.has(parent) && loaded.has(parent)).flatMap(([parent, edges]) => edges.map((path) => [parent, path]))
  for (let index = 0; index < entries.length; index += 1) {
    const [parent, path] = entries[index]
    if (reached.has(path) || via.has(path) || !loaded.has(path)) continue
    via.set(path, parent)
    for (const next of now.get(path) ?? []) entries.push([parent, next])
  }
  for (const each of joined) each.via = via.get(each.path)
  const left = [...gone].filter(([path]) => reached.has(path) && !loaded.has(path)).map(([path, bytes]) => ({ path, bytes }))
  const sum = (list) => list.reduce((total, each) => total + each.bytes, 0)
  const added = sum(joined) + sum(grew) - sum(left)
  return { added, fails: added >= GROWTH_LIMIT, joined: joined.sort((a, b) => b.bytes - a.bytes), grew: grew.sort((a, b) => b.bytes - a.bytes), left }
}

/** Which commit the change started from: `MAKO_START_BASE`, else main's previous commit in CI, else where this branch left main. */
export function growthBase(repo, env = process.env) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  const commit = (ref) => { try { return git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`) } catch { return undefined } }
  if (env.MAKO_START_BASE) return commit(env.MAKO_START_BASE)
  if (env.GITHUB_ACTIONS) return commit("HEAD^1")
  const head = commit("HEAD")
  const main = commit("origin/main") ?? commit("main")
  let base
  try { base = main && git("merge-base", "HEAD", main) } catch { base = undefined }
  // On main itself, with nothing uncommitted, the change is its last commit, as CI judges it.
  if (!base || base === head) return git("status", "--porcelain", "--untracked-files=normal", "--", "packages") ? head : commit("HEAD^1")
  return base
}

/** The dist module a package's source file builds to (`packages/<name>/src/x.ts` → `packages/<name>/dist/x.js`). */
const distOf = (source) => {
  const match = /^packages\/([^/]+)\/src\/(.+)\.(ts|tsx|mts)$/.exec(source)
  return match && !source.endsWith(".d.ts") ? `packages/${match[1]}/dist/${match[2]}.${match[3] === "mts" ? "mjs" : "js"}` : undefined
}

/** A module's imports in its JavaScript: static ones (`import`, `export … from`) and dynamic ones with a literal name. */
function importsOf(code) {
  const file = ts.createSourceFile("module.js", code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const found = { static: [], dynamic: [] }
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.static.push(node.moduleSpecifier.text)
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) found.dynamic.push(node.arguments[0].text)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

const CONDITIONS = new Set(["node", "import", "module-sync", "default"])

/** A package's `exports` (or one of its targets): a path, a list of fallbacks, or a map of subpaths or conditions. */
const Target = z.lazy(() => z.union([
  z.string().transform((path) => ({ kind: "path", path })),
  z.array(Target).transform((list) => ({ kind: "list", list })),
  z.record(z.string(), Target).transform((map) => ({ kind: "map", map })),
  z.null().transform(() => ({ kind: "none" })),
]))
const Manifest = z.object({ main: z.string().optional(), exports: Target.optional() })

/** The path a target names for an ES module import under Node. */
function pick(target) {
  if (target?.kind === "path") return target.path
  if (target?.kind === "list") return target.list.map(pick).find(Boolean)
  if (target?.kind === "map") for (const [condition, next] of Object.entries(target.map)) if (CONDITIONS.has(condition)) return pick(next)
  return undefined
}

/**
 * The module a package import names, as Node resolves one from an ES module: for an import only the start before the
 * change made, so a package it no longer loads counts as left. Undefined for a builtin or anything it can't find.
 */
function packageModule(repo, specifier, from) {
  const parts = specifier.split("/")
  const name = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/")
  const subpath = [".", ...parts.slice(specifier.startsWith("@") ? 2 : 1)].join("/")
  for (let dir = posix.dirname(from); ; dir = posix.dirname(dir)) {
    const folder = join(repo, dir === "." ? "" : dir, "node_modules", name)
    if (existsSync(join(folder, "package.json"))) {
      const manifest = Manifest.safeParse(JSON.parse(readFileSync(join(folder, "package.json"), "utf8")))
      if (!manifest.success) return undefined
      const { main, exports } = manifest.data
      const bySubpath = exports?.kind === "map" && Object.keys(exports.map).some((key) => key.startsWith("."))
      const target = exports === undefined ? (subpath === "." ? main ?? "index.js" : subpath) : pick(bySubpath ? exports.map[subpath] : subpath === "." ? exports : undefined)
      const file = target && join(folder, target)
      return file && existsSync(file) ? relative(realpathSync(repo), realpathSync(file)).split(sep).join("/") : undefined
    }
    if (dir === "." || dir === "/") return undefined
  }
}

/**
 * The graphs `startGrowth` takes, from a start's record (`loaded`, `imports`: `bench-host-headless.mjs`) and the
 * change from `base` to the working tree, read with Git. Each changed file's old source is compiled alone, as its
 * package compiles it, to see what it imported.
 */
export function changeGraphs(repo, { loaded: modules, imports }, base) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim()
  const loaded = new Map(modules.map(({ path, bytes }) => [path, bytes]))
  const now = new Map()
  const asked = new Map()
  /** Each bare specifier as the start resolved it, for an old import the start no longer makes from that file. */
  const bare = new Map()
  for (const [parent, specifier, path] of imports) {
    now.set(parent, [...now.get(parent) ?? [], path])
    asked.set(`${parent}\0${specifier}`, path)
    if (!specifier.startsWith(".") && !parent.includes("/node_modules/")) bare.set(specifier, path)
  }
  // The change: every package source file it added, changed, renamed or removed, uncommitted ones and new ones included.
  const changes = []
  for (const line of git("diff", "--name-status", "-M", base, "--", "packages").split("\n").filter(Boolean)) {
    const [status, first, second] = line.split("\t")
    changes.push({ kind: status[0], was: status[0] === "A" ? undefined : first, is: status[0] === "D" ? undefined : second ?? first })
  }
  for (const path of git("ls-files", "--others", "--exclude-standard", "--", "packages").split("\n").filter(Boolean)) changes.push({ kind: "A", is: path })
  const options = new Map()
  const compilerOptions = (source) => {
    const config = `${source.split("/").slice(0, 2).join("/")}/tsconfig.json`
    // Every package is an ES module package; compiled alone, without its package.json, NodeNext would read a file as
    // CommonJS and turn its imports into require calls.
    if (!options.has(config)) options.set(config, { ...ts.getParsedCommandLineOfConfigFile(join(repo, config), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })?.options, module: ts.ModuleKind.ESNext })
    return options.get(config)
  }
  const renamed = new Map()
  const baseGraph = new Map()
  const before = new Map()
  const gone = new Map()
  /** Where `node`'s import of `specifier` led: as the start resolved it, else from where its source stood (`at`). */
  const resolve = (node, specifier, at = node) => {
    const known = asked.get(`${node}\0${specifier}`)
    if (known) return known
    if (!specifier.startsWith(".")) return bare.get(specifier) ?? packageModule(repo, specifier, at)
    const path = posix.normalize(posix.join(posix.dirname(at), specifier))
    return renamed.get(path) ?? path
  }
  const oldSources = []
  for (const change of changes) {
    const was = change.was && distOf(change.was)
    const is = change.is && distOf(change.is)
    if (change.kind === "A") { if (is) baseGraph.set(is, null); continue }
    if (!was) continue
    if (is && was !== is) { renamed.set(was, is); baseGraph.set(was, null) }
    oldSources.push({ source: change.was, node: is ?? was, at: was, now: change.is })
  }
  const compile = (source, text) => ts.transpileModule(text, { compilerOptions: compilerOptions(source), fileName: source }).outputText
  for (const { source, node, at, now: currentSource } of oldSources) {
    const code = compile(source, git("show", `${base}:${source}`))
    const found = importsOf(code)
    const today = currentSource && compile(currentSource, readFileSync(join(repo, currentSource), "utf8"))
    // An old dynamic import was in the start only if it still is one and ran now. One the change made static, or
    // imports statically beside it, is new: the start's record can't tell which of the two brought it.
    const current = today ? importsOf(today) : { static: [], dynamic: [] }
    const staticNow = new Set(current.static.map((specifier) => resolve(node, specifier)))
    const ran = new Set(current.dynamic.map((specifier) => resolve(node, specifier)).filter((path) => now.get(node)?.includes(path) && !staticNow.has(path)))
    baseGraph.set(node, [
      ...found.static.map((specifier) => resolve(node, specifier, at)),
      ...found.dynamic.map((specifier) => resolve(node, specifier, at)).filter((path) => ran.has(path)),
    ].filter(Boolean))
    const built = Buffer.byteLength(code)
    // Its bytes before, as its build would have made them: today's build's, by how its compiled source changed.
    if (loaded.has(node) && today) before.set(node, Math.round(loaded.get(node) * built / Buffer.byteLength(today)))
    else gone.set(node, built)
  }
  // A module the old start reached that this one doesn't load (an import the change removed): its imports, as built, so
  // what it brought is known to have been there, and its bytes, which left.
  const pending = [...baseGraph.values()].flat().filter((path) => path && !loaded.has(path) && !baseGraph.has(path))
  while (pending.length) {
    const path = pending.pop()
    if (baseGraph.has(path) || loaded.has(path) || !existsSync(join(repo, path))) continue
    const code = readFileSync(join(repo, path), "utf8")
    const next = importsOf(code).static.map((specifier) => resolve(path, specifier)).filter(Boolean)
    baseGraph.set(path, next)
    gone.set(path, statSync(join(repo, path)).size)
    pending.push(...next)
  }
  return { root: "packages/host/dist/mako-host.js", loaded, now, base: baseGraph, before, gone, changed: changes.length }
}

/** The failure's words: what joined, through which import, and how to keep it out. */
export function describeGrowth(growth, base) {
  const kb = (bytes) => `${Math.round(bytes / 1024).toLocaleString("en-US")} KB`
  const short = (path) => path?.replace(/^packages\/host\/dist\//, "").replace(/^packages\/([^/]+)\/dist\//, "@mako/$1/").replace(/^node_modules\//, "")
  const byVia = new Map()
  for (const each of growth.joined) byVia.set(each.via, [...byVia.get(each.via) ?? [], each])
  const brought = [...byVia].map(([via, list]) => ({ via, list, bytes: list.reduce((total, each) => total + each.bytes, 0) })).sort((a, b) => b.bytes - a.bytes)
  return [
    `The change since ${base.slice(0, 10)} adds ${kb(growth.added)} to the JavaScript a headless host's start loads, past the ${kb(GROWTH_LIMIT)} one change may add.`,
    ...brought.slice(0, 6).map(({ via, list, bytes }) => `  ${kb(bytes)} joined through ${short(via) ?? "the start"}: ${list.slice(0, 5).map((each) => `${short(each.path)} ${kb(each.bytes)}`).join(", ")}${list.length > 5 ? `, and ${list.length - 5} more` : ""}`),
    ...growth.grew.filter((each) => each.bytes >= 10 * 1024).slice(0, 5).map((each) => `  ${short(each.path)} grew ${kb(each.bytes)}`),
    "Load what only some uses need where it's used (a dynamic import at its first call, as control/load.ts, the domains' load.ts and base/heavy-packages.ts do), or import the one module it needs rather than a package's index.",
  ].join("\n")
}
