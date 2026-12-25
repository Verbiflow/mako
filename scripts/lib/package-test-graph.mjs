/**
 * What a package's tests can reach, by their static imports (relative ones, `@mako/<package>/…` read from that
 * package's sources, `require` and a literal `import()`): a package test run straight with `node`, past npm and its
 * `.npmrc`, isn't sealed, so none may reach the host's launch code, a sandbox or host-start helper, or start a harness
 * by name. `scripts/test-credential-seal.ts` holds them to it; a test that needs one belongs in scripts/, where the
 * seal reaches it however it's run. An `import()` of a computed name can't be followed, and is reported.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { z } from "zod"

const ROOT = join(import.meta.dirname, "..", "..")

/** Launch code and helpers no package test may reach, by repository path. */
export const OUT_OF_REACH = [
  "packages/host/src/harnesses/provider-process.ts",
  "packages/host/src/harnesses/provider-launch.ts",
  "packages/host/src/harnesses/sealed-spawn.ts",
  "scripts/harness-sandbox.ts",
  "scripts/scripted-harness-env.ts",
  "scripts/scratch-harness-home.ts",
  "scripts/lib/proof-host.ts",
  "scripts/lib/host-launch.mjs",
  "scripts/lib/bench-host.ts",
  "scripts/lib/dev-host.mjs",
  "scripts/lib/packaged-app.mjs",
]

/** A package's name and exports, each export a path or the conditions it names one under. */
const Manifest = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.union([z.string(), z.object({ default: z.string().optional(), import: z.string().optional() }).transform((each) => each.default ?? each.import)])).default({}),
})

/** Each workspace package's exports, as the source files they're built from: `@mako/host/harnesses/x` to its `.ts`. */
function packageSources() {
  const packages = new Map()
  for (const folder of readdirSync(join(ROOT, "packages"))) {
    let manifest
    try { manifest = Manifest.parse(JSON.parse(readFileSync(join(ROOT, "packages", folder, "package.json"), "utf8"))) } catch { continue }
    packages.set(manifest.name, { folder: join("packages", folder), exports: manifest.exports })
  }
  return packages
}

const SOURCE = [".ts", ".tsx", ".mts", ".mjs", ".js", ".cjs"]
/** The file a specifier names, as the TypeScript and Node resolvers find it: `./x.js` may be `./x.ts`. */
function asFile(path) {
  const candidates = [path, ...SOURCE.map((extension) => path.replace(/\.[cm]?js$/, "") + extension), ...SOURCE.map((extension) => join(path, `index${extension}`))]
  return candidates.find((candidate) => { try { return statSync(candidate).isFile() } catch { return false } })
}

/** A workspace package's export, by its source. */
function exported(packages, specifier) {
  const name = specifier.split("/").slice(0, 2).join("/")
  const found = packages.get(name)
  if (!found) return undefined
  const subpath = `.${specifier.slice(name.length)}`
  for (const [pattern, built] of Object.entries(found.exports)) {
    if (built === undefined) continue
    const star = pattern.indexOf("*")
    let matched
    if (star < 0 && pattern === subpath) matched = built
    else if (star >= 0 && subpath.startsWith(pattern.slice(0, star)) && subpath.endsWith(pattern.slice(star + 1))) matched = built.replace("*", subpath.slice(star, subpath.length - (pattern.length - star - 1)))
    if (matched) return asFile(join(ROOT, found.folder, matched.replace(/^\.\/dist\//, "./src/")))
  }
  return asFile(join(ROOT, found.folder, "src", subpath === "." ? "index" : subpath))
}

const SPECIFIERS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g
const COMPUTED = /\bimport\s*\(\s*(?!["'`][^"'`$]*["'`]\s*\))/g

/**
 * Every package test (each file under a package's `test/`) and what its static graph reaches that it mustn't, with any
 * import it can't follow. `harnessNames` are the commands a harness goes by, a literal spawn of which counts too.
 */
export function packageTestReach(harnessNames, avoid = OUT_OF_REACH) {
  const packages = packageSources()
  const spawnsAHarness = new RegExp(`\\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\\s*\\(\\s*["'\`](?:${harnessNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})["'\`]`)
  const outOfReach = new Set(avoid.map((path) => resolve(ROOT, path)))
  const read = new Map()
  /** A file's own imports, resolved, and what about it counts. */
  const own = (file) => {
    if (read.has(file)) return read.get(file)
    let text = ""
    try { text = readFileSync(file, "utf8") } catch { /* gone: reaches nothing */ }
    const imports = []
    for (const [, specifier] of text.matchAll(SPECIFIERS)) {
      const target = specifier.startsWith(".") ? asFile(resolve(dirname(file), specifier)) : specifier.startsWith("@mako/") ? exported(packages, specifier) : undefined
      if (target && !target.includes(`${join("node_modules")}`)) imports.push(target)
    }
    const found = { imports, spawns: spawnsAHarness.test(text), computed: COMPUTED.test(text) }
    COMPUTED.lastIndex = 0
    read.set(file, found)
    return found
  }
  const tests = []
  for (const folder of readdirSync(join(ROOT, "packages"))) {
    const testFolder = join(ROOT, "packages", folder, "test")
    if (!existsSync(testFolder)) continue
    const walk = (at) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(at, entry.name))
        else if (/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name)) tests.push(join(at, entry.name))
      }
    }
    walk(testFolder)
  }
  return tests.map((test) => {
    const seen = new Set([test])
    const queue = [test]
    const reaches = []
    const computed = []
    while (queue.length) {
      const file = queue.shift()
      const { imports, spawns, computed: computes } = own(file)
      if (outOfReach.has(file)) reaches.push(relative(ROOT, file))
      if (spawns) reaches.push(`${relative(ROOT, file)} (starts a harness by name)`)
      if (computes && file.includes(`${join("packages")}`) && file.includes(`${join("", "test", "")}`)) computed.push(relative(ROOT, file))
      for (const next of imports) if (!seen.has(next)) { seen.add(next); queue.push(next) }
    }
    return { test: relative(ROOT, test), reaches, computed, files: seen.size }
  })
}
