/**
 * Loaded into every Node process npm or CI starts here (the `.npmrc`, CI's entries) and every child of a guarded
 * process, and imported by scripts that start a harness or a host themselves, directly or through the sealed-run
 * helpers. It does two things, unless the person set `MAKO_REAL_MODELS=1`.
 *
 * It runs this process in a home of its own (the seal, `harness-seal.mjs`), with none of the person's sign-ins.
 *
 * In a script that imports it itself, it also seals every host this process starts, however it starts one:
 * `MAKO_SEALED=1` goes into this process's environment and every child's, and passes through whatever is between
 * (`nice`, a shell, Electron, a packaged app). A sealed host starts a harness only on a model on this computer and
 * outside the person's own home, checked where the host itself launches one
 * (`packages/host/src/harnesses/sealed-launch.ts`). Loaded as `harness-launch-guard.mjs?seal-only` (the `.npmrc`'s
 * `@mako/seal`, a CI runner's first import, and what a guarded process passes its children), it seals the process
 * and leaves that check to the scripts that load the guard themselves, as before the seal; a parent's carries down.
 *
 * And it holds a harness started with no host between (`harness-launch-check.mjs`): one whose model isn't a stand-in
 * on this computer, or that runs in the person's own home, where a URL on this computer may still be a proxy to their
 * account. A launch this process makes is checked as it starts (`spawn`, `execFile`, `exec` and `fork` all start
 * through `ChildProcess.prototype.spawn`, and the synchronous ones are wrapped). Every child loads this too, through
 * `NODE_OPTIONS`, and finds the guard's shims first on its PATH: whatever it is (a shell, `xargs`, Python, `script`), a
 * harness it starts by name runs the shim, which checks the launch before it runs the harness. A harness Node runs as
 * a script, or loads in a process of its own (`require`, `import`), is checked as it loads.
 *
 * Left alone: `--version` and `--help`, which send nothing, and a script a test wrote into the temporary folder, which
 * is that test's stand-in (unless it runs a harness's own binary).
 */
import cp from "node:child_process"
import module, { syncBuiltinESMExports } from "node:module"
import workers from "node:worker_threads"
import { check, checkThisProcess, loadCheck, loadsWorkerGuard, sealed, SEALED_VARIABLE, withGuard, withWorkerGuard } from "./harness-launch-check.mjs"
import { clearInert, inertHere, installSeal, loadsNpmGuard, markInert, withoutNpmGuard } from "./harness-seal.mjs"
import { realModelsAllowed } from "./real-models.mjs"

export { SEALED_VARIABLE }

const INSTALLED = Symbol.for("mako.harnessLaunchGuard")
/** This instance is the seal alone (`?seal-only`): the host's check on each launch is the script's own to ask for. */
const sealOnly = new URL(import.meta.url).searchParams.has("seal-only")
/**
 * The `NODE_OPTIONS` this thread started with, which a worker sharing its options loads as they were. The first guard
 * instance in the thread keeps them, since an inert one takes the `.npmrc`'s entry out of the environment before a
 * script's own import of the guard loads.
 */
const START_OPTIONS = Symbol.for("mako.harnessLaunchGuard.startOptions")
globalThis[START_OPTIONS] ??= process.env.NODE_OPTIONS ?? ""
const startOptions = globalThis[START_OPTIONS]

/** A launch's environment from the `NAME=value` pairs Node hands its spawn. */
const environmentOf = (pairs) => Object.fromEntries((pairs ?? []).map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
/** The pairs for `env`, sealed. */
const sealedPairs = (env) => Object.entries(sealed(env)).map(([name, value]) => `${name}=${value}`)

/** The arguments of a `spawnSync`-like call, whichever were left out. */
function normalized(args, options) {
  return Array.isArray(args) ? { args: args.map(String), options: options ?? {} } : { args: [], options: args ?? {} }
}

if (!globalThis[INSTALLED] && realModelsAllowed()) globalThis[INSTALLED] = "open"
if (!globalThis[INSTALLED] && inertHere(process.env, process.argv[1], workers.isMainThread)) {
  // A build, lint, install or the person's own app (`npm run dev`), as npm started it: nothing is sealed.
  globalThis[INSTALLED] = "inert"
  if (workers.isMainThread) markInert(process.env)
}
// A script that imports the guard itself is sealed under whichever npm script started it, even the one that script
// names: this is the one place that holds it. Its worker threads then join its seal, not the record it made.
if (globalThis[INSTALLED] === "inert" && !sealOnly) {
  globalThis[INSTALLED] = undefined
  if (workers.isMainThread) clearInert(process.env)
}
if (globalThis[INSTALLED] === "open" || globalThis[INSTALLED] === "inert") {
  // What it starts doesn't load the guard by its `.npmrc` name, which a Node in a folder outside this checkout couldn't
  // find.
  if (process.env.NODE_OPTIONS) process.env.NODE_OPTIONS = withoutNpmGuard(process.env.NODE_OPTIONS)
}
// A script that imports the guard itself, after the `.npmrc` or its runner sealed it, asks for the host's check too.
// A worker thread loads the guard by its file, and keeps what its thread had.
if (globalThis[INSTALLED] === "sealed" && !sealOnly && workers.isMainThread) process.env[SEALED_VARIABLE] = "1"
if (!globalThis[INSTALLED]) {
  globalThis[INSTALLED] = "sealed"
  // What this process starts loads the guard by its file, wherever it runs (the `.npmrc` names it by its package).
  if (process.env.NODE_OPTIONS) process.env.NODE_OPTIONS = withGuard(process.env.NODE_OPTIONS)
  // This process in a home of its own, the top of a sealed tree or a child of one (`harness-seal.mjs`), before anything
  // reads its home: a harness it starts finds no sign-in of the person's, whatever starts it.
  installSeal(process.env)
  // A host this process builds in itself is sealed too, in a script that loads the guard itself: `HarnessAccounts`
  // reads it when it's made.
  if (!sealOnly && workers.isMainThread) process.env[SEALED_VARIABLE] = "1"
  checkThisProcess()
  // A harness's script loaded in this process (`require`, `import`, a loader that imports it) is held as it loads:
  // Node's own loader calls the hook; a CommonJS module another loader compiles (tsx) still comes through `_compile`.
  const checkLoad = loadCheck()
  if (checkLoad) {
    module.registerHooks?.({ load(url, context, nextLoad) { checkLoad(url); return nextLoad(url, context) } })
    const compile = module.prototype._compile
    module.prototype._compile = function guardedCompile(content, filename, ...rest) {
      checkLoad(filename)
      return compile.call(this, content, filename, ...rest)
    }
  }
  // A worker thread is a process of its own to the guard: it loads it first, from the `NODE_OPTIONS` of the environment
  // it's given (`--require`, as `--import` runs on a process's main thread alone). Never by an `execArgv` of the guard's:
  // Node refuses V8 and process-wide flags in one given (the host's `--max-semi-space-size`), and drops them quietly
  // only when a worker inherits them. And Node takes a process-wide option in a worker's `NODE_OPTIONS`
  // (`--use-openssl-ca`) only when they read as this thread's own, so a worker given this thread's `NODE_OPTIONS` puts
  // the guard in this thread's too, for good: a write that only ever adds it, never undone, so threads sharing the
  // environment (`SHARE_ENV`) can't undo one another's. A child still gets them without it (`sealed`). A thread that
  // started with the guard in its own options (the `.npmrc`'s `--require`, or a parent's) passes it to each worker.
  const startedGuarded = loadsWorkerGuard(startOptions) || loadsNpmGuard(startOptions)
  workers.Worker = class GuardedWorker extends workers.Worker {
    constructor(filename, options = {}) {
      const { env } = options
      const shared = env === workers.SHARE_ENV
      // An environment that isn't one goes to Node as it is, which refuses it.
      const refused = env !== undefined && env !== null && !shared && (Object(env) !== env || env instanceof Function)
      // One sharing this environment and given no execArgv takes this thread's options as they are, and so the guard
      // only from a thread that started with it.
      if (shared && !Array.isArray(options.execArgv) && !startedGuarded) throw new Error("The launch guard can't load into a worker thread that shares this process's environment (SHARE_ENV) and its options: give the worker execArgv, or an environment of its own")
      const given = refused || shared || env === undefined || env === null ? process.env : env
      const guarded = withWorkerGuard(given.NODE_OPTIONS)
      if (!refused && given.NODE_OPTIONS === process.env.NODE_OPTIONS && guarded !== process.env.NODE_OPTIONS) process.env.NODE_OPTIONS = guarded
      // An environment of its own is sealed as a child's is, its marker included: without it the thread's guard took
      // it for the top of a new tree, and on Windows, given no TEMP, had no temporary folder to make one in.
      super(filename, refused || shared ? options : { ...options, env: { ...sealed(given), NODE_OPTIONS: guarded } })
    }
  }
  const original = cp.ChildProcess.prototype.spawn
  cp.ChildProcess.prototype.spawn = function guardedSpawn(options) {
    const env = environmentOf(options.envPairs)
    check(options.file, (options.args ?? []).slice(1).map(String), env, options.cwd)
    // Every child, not only a Node one: a shell or a wrapper may start Node or a harness, and a host anywhere below stays sealed.
    options.envPairs = sealedPairs(env)
    return original.call(this, options)
  }
  // The bindings Node's own spawns go through, reached directly: `spawn_sync`'s and the asynchronous `Process`'s,
  // which takes its launch as one object or, since Node 24.19, as its parts in order (file, args, cwd, envPairs, …). A
  // launch that names no environment gets this process's, as Node gives it.
  const launched = (options) => {
    const env = options.envPairs ? environmentOf(options.envPairs) : { ...process.env }
    check(options.file, (options.args ?? []).slice(1).map(String), env, options.cwd)
    return { ...options, envPairs: sealedPairs(env) }
  }
  const binding = process.binding
  process.binding = function guardedBinding(name) {
    const found = binding.call(this, name)
    if (name === "spawn_sync") return { ...found, spawn: (options) => found.spawn(launched(options)) }
    if (name !== "process_wrap") return found
    return { ...found, Process: class GuardedProcess extends found.Process {
      spawn(...parts) {
        if (parts.length === 1) return super.spawn(launched(parts[0]))
        const [file, args, cwd, envPairs, ...rest] = parts
        return super.spawn(file, args, cwd, launched({ file, args, cwd, envPairs }).envPairs, ...rest)
      }
    } }
  }
  const guarded = (run, shell) => function guardedSync(file, maybeArgs, maybeOptions) {
    const { args, options } = shell ? { args: [], options: maybeArgs ?? {} } : normalized(maybeArgs, maybeOptions)
    const env = options.env ?? process.env
    // A shell's line is the shims' to hold: what it starts by name finds them first.
    if (!shell && !options.shell) check(file, args, env, options.cwd ?? undefined)
    const next = { ...options, env: sealed(env) }
    return shell ? run(file, next) : Array.isArray(maybeArgs) ? run(file, maybeArgs, next) : run(file, next)
  }
  cp.spawnSync = guarded(cp.spawnSync, false)
  cp.execFileSync = guarded(cp.execFileSync, false)
  cp.execSync = guarded(cp.execSync, true)
  syncBuiltinESMExports()
}
