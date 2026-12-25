/**
 * Loaded into every script that can start a harness (`scripts/test-real-model-guard.ts` holds each to it, directly or
 * through the sealed-run helpers that import it). It does two things, unless the person set `MAKO_REAL_MODELS=1`.
 *
 * It seals every host this process starts, however it starts one: `MAKO_SEALED=1` goes into this process's environment
 * and every child's, and passes through whatever is between (`nice`, a shell, Electron, a packaged app). A sealed host
 * starts a harness only on a model on this computer and outside the person's own home, checked where the host itself
 * launches one (`packages/host/src/harnesses/sealed-launch.ts`). Only the host knows which harness it starts and where
 * that harness's model is, so that is the check that holds for a host.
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
import { check, checkThisProcess, GUARD_FILE, loadCheck, sealed, SEALED_VARIABLE } from "./harness-launch-check.mjs"
import { realModelsAllowed } from "./real-models.mjs"

export { SEALED_VARIABLE }

const INSTALLED = Symbol.for("mako.harnessLaunchGuard")

/** A launch's environment from the `NAME=value` pairs Node hands its spawn. */
const environmentOf = (pairs) => Object.fromEntries((pairs ?? []).map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
/** The pairs for `env`, sealed. */
const sealedPairs = (env) => Object.entries(sealed(env)).map(([name, value]) => `${name}=${value}`)

/** The arguments of a `spawnSync`-like call, whichever were left out. */
function normalized(args, options) {
  return Array.isArray(args) ? { args: args.map(String), options: options ?? {} } : { args: [], options: args ?? {} }
}

if (!globalThis[INSTALLED] && !realModelsAllowed()) {
  globalThis[INSTALLED] = true
  // A host this process builds in itself is sealed too: `HarnessAccounts` reads it when it's made.
  process.env[SEALED_VARIABLE] = "1"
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
  // A worker thread is a process of its own to the guard: it loads it first (`--require`, as `--import` runs on the main
  // thread alone), however this process came to load it.
  const preload = `--require=${GUARD_FILE}`
  workers.Worker = class GuardedWorker extends workers.Worker {
    constructor(filename, options = {}) {
      const execArgv = options.execArgv ?? process.execArgv
      super(filename, { ...options, execArgv: execArgv.includes(preload) ? execArgv : [...execArgv, preload] })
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
  // The binding a synchronous spawn goes through, reached directly (`process.binding("spawn_sync")`).
  const binding = process.binding
  if (typeof binding === "function") {
    process.binding = function guardedBinding(name) {
      const found = binding.call(this, name)
      if (name !== "spawn_sync") return found
      return { ...found, spawn(options) {
        const env = environmentOf(options.envPairs)
        check(options.file, (options.args ?? []).slice(1).map(String), env, options.cwd)
        return found.spawn({ ...options, envPairs: sealedPairs(env) })
      } }
    }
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
