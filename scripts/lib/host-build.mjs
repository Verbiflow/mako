import { buildMacPublication } from "../build-mac-publication.mjs"
import { spawn } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { mkdir, readFile, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve, sep } from "node:path"

/**
 * The host's code as a throwaway host runs it, brought up to date in well under a second for an edit anywhere in it.
 *
 * `@mako/host` compiles with `verbatimModuleSyntax` and `erasableSyntaxOnly`, so what tsgo emits for one of its files
 * is that file with its types taken out: nothing in it depends on another file's types. Each source newer than its
 * output is transpiled alone by TypeScript (`transpileModule`, with the package's own options), a few milliseconds a
 * file. tsgo, which checks the whole package, took 1 to 1.5 s for an edit inside a function and 15.5 s for one that
 * changed an exported type, and `npm run build:electron` 11 to 38 s on a busy Mac; a throwaway host's start waits for
 * none of it. The type check still runs, beside the host (`checkHostTypes`).
 *
 * The output is byte for byte what tsgo writes (all 1,747 files on 2026-12-22): a later `tsgo -b`, which keeps its
 * own record of what it built and never rewrites an output it didn't, leaves these as they are, and what the
 * packaged app ships and the start-set budgets measure is the same either way. esbuild's `transform` was tried first:
 * its output differs in layout, and a checkout that ran a dev host kept it in `dist`.
 *
 * The other packages the host imports declare neither option: a file there that re-exports a type without
 * `export type` is only right as tsgo emits it, knowing the type. They are built by `tsgo -b` when a source is newer
 * than the package's build info, which is rare while working on the host.
 */

/** Packages the host imports, each built before the ones after it (their tsconfig references). */
const HOST_DEPENDENCIES = ["protocol", "lazy", "sessions", "git", "control", "control-runtime"]

/** `.ts` sources under `folder`, without declarations. */
function sources(folder) {
  const found = []
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) found.push(path)
    }
  }
  visit(folder)
  return found
}

const modified = (path) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return -1
  }
}

/** The host's output for one of its sources. */
export function hostOutput(root, source) {
  const src = join(root, "packages", "host", "src")
  return join(root, "packages", "host", "dist", relative(src, source).replace(/\.ts$/, ".js"))
}

/** Whether `path` is one of the host's own sources, which `transpileHostSources` can build. */
export function isHostSource(root, path) {
  const src = join(root, "packages", "host", "src") + sep
  return path.startsWith(src) && path.endsWith(".ts") && !path.endsWith(".d.ts")
}

/** The source folders a dev host builds from: the host's own and those of the packages it imports. */
export function hostSourceFolders(root) {
  return ["host", ...HOST_DEPENDENCIES].map((name) => join(root, "packages", name, "src"))
}

/** The package a source under `packages/` belongs to, when it's one the host imports. */
export function dependencyOf(root, path) {
  const [name, folder] = relative(join(root, "packages"), path).split(sep)
  return folder === "src" && HOST_DEPENDENCIES.includes(name) ? name : undefined
}

let transpiler
/** TypeScript, with the host's compiler options as one file at a time takes them: ES modules, no declarations. */
function hostTranspiler(root) {
  if (transpiler) return transpiler
  const ts = createRequire(join(root, "package.json"))("typescript")
  const folder = join(root, "packages", "host")
  const { config } = ts.readConfigFile(join(folder, "tsconfig.json"), ts.sys.readFile)
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, folder)
  // A lone file's module format can't be read from its package as NodeNext reads it; the host's are all ES modules.
  const compilerOptions = { ...options, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, composite: false, declaration: false, declarationMap: false }
  return (transpiler = (source, fileName) => ts.transpileModule(source, { compilerOptions, fileName }).outputText)
}

/**
 * Writes each of `files` (host sources) to its output as tsgo would, each whole: something else can be importing the
 * same `dist` meanwhile, as a gate shard's other tests do while test-dev-host builds, and a half-written file read
 * there is a module missing its exports. Read once `@mako/lazy` is built, which `buildHost` sees to first.
 */
export async function transpileHostSources(root, files) {
  const transpile = hostTranspiler(root)
  const { writeFileAtomically } = await import("@mako/lazy/atomic-file")
  await Promise.all(files.map(async (file) => {
    const output = hostOutput(root, file)
    await mkdir(dirname(output), { recursive: true })
    await writeFileAtomically(output, transpile(await readFile(file, "utf8"), file), { mode: 0o644 })
  }))
}

/** Removes the output of a host source that is gone, so nothing imports what was deleted. */
export async function removeHostOutput(root, source) {
  await rm(hostOutput(root, source), { force: true })
}

function tsgo(root, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "node_modules", "@typescript", "native-preview", "bin", "tsgo"), ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    let said = ""
    child.stdout.on("data", (chunk) => { said += chunk })
    child.stderr.on("data", (chunk) => { said += chunk })
    child.on("error", reject)
    child.on("exit", (code) => code === 0 ? resolve(said) : reject(new Error(`tsgo ${args.join(" ")} failed:\n${said.trim()}`)))
  })
}

/** The packages the host imports whose sources changed since tsgo last built them. */
function staleDependencies(root) {
  return HOST_DEPENDENCIES.filter((name) => {
    const built = modified(join(root, "packages", name, "tsconfig.tsbuildinfo"))
    return built < 0 || sources(join(root, "packages", name, "src")).some((file) => modified(file) > built)
  })
}

/**
 * Brings the host's build up to date: `tsgo -b` for each package it imports that changed, then every host source
 * newer than its output transpiled. Returns what it did and how long it took.
 */
export async function buildHost(root) {
  buildMacPublication()
  const began = performance.now()
  // A checkout that never built the host, a fresh clone, has nothing yet to transpile beside: one `tsgo -b` builds it
  // and every package it references, as `npm run build` would, and edits after it take the quick path.
  if (modified(join(root, "packages", "host", "tsconfig.tsbuildinfo")) < 0) {
    await tsgo(root, ["-b", join("packages", "host")])
    return { packages: [...HOST_DEPENDENCIES, "host"], files: 0, ms: Math.round(performance.now() - began) }
  }
  const stale = staleDependencies(root)
  for (const name of stale) await tsgo(root, ["-b", join("packages", name)])
  const changed = sources(join(root, "packages", "host", "src")).filter((file) => modified(file) > modified(hostOutput(root, file)))
  await transpileHostSources(root, changed)
  return { packages: stale, files: changed.length, ms: Math.round(performance.now() - began) }
}

/**
 * Checks the host's types without writing anything, so it never races the outputs `transpileHostSources` writes. Resolves
 * with tsgo's errors, or nothing when there are none; `signal` stops it when a newer edit makes it moot.
 */
export function checkHostTypes(root, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "node_modules", "@typescript", "native-preview", "bin", "tsgo"), "-p", join("packages", "host"), "--noEmit", "--pretty", "false"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], signal })
    let said = ""
    child.stdout.on("data", (chunk) => { said += chunk })
    child.stderr.on("data", (chunk) => { said += chunk })
    child.on("error", (error) => error.name === "AbortError" ? resolve(undefined) : reject(error))
    child.on("exit", (code, exitSignal) => resolve(exitSignal || code === 0 ? undefined : said.trim()))
  })
}

/**
 * The built host bundled as the packaged app runs it (`scripts/bundle-main.mjs`), into `outdir`, again after each
 * edit. A start from ~1,500 separate modules spent most of its time in the module loader's `stat`, `open` and `read`
 * of each one, and answered its first window in 4.7 to 9.8 s on a busy Mac where the bundle answered in 2.5 to 5.5 s.
 * The context keeps what it read, so a rebuild reads only the files that changed. `prune` removes what the last
 * build no longer has, once no host runs the one before.
 */
export async function hostBundler(root, outdir) {
  const { context } = await import("esbuild")
  const { bundleOptions, programs } = await import("../bundle-main.mjs")
  const host = programs.find((program) => program.name === "host")
  const build = await context(bundleOptions(host, outdir, new Map()))
  let outputs = new Set()
  return {
    entry: join(outdir, "entry.js"),
    async rebuild() {
      const began = performance.now()
      const result = await build.rebuild()
      // The metafile names outputs from the working folder esbuild ran in.
      outputs = new Set(Object.keys(result.metafile.outputs).map((path) => resolve(path)))
      return Math.round(performance.now() - began)
    },
    async prune() {
      for (const name of readdirSync(outdir)) if (!outputs.has(join(outdir, name))) await rm(join(outdir, name), { force: true, recursive: true })
    },
    async dispose() {
      await build.dispose()
      await rm(outdir, { recursive: true, force: true })
    },
  }
}
