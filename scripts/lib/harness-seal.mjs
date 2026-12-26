/**
 * The launch guard's seal (`harness-launch-guard.mjs` installs it): a test's whole process tree runs in a home of its
 * own, so a harness it starts, however it's started, finds no sign-in of the person's. It works through `HOME`, as
 * every harness finds its folders from it (`docs/development.md`, "The seal"):
 *
 * - The first guarded process (the top) makes a sealed home in the temporary folder, takes the person's sign-ins out
 *   of its environment (account variables, harness folders, Mako's session and host variables), and sets `HOME` and
 *   the folders a default can't cover to the sealed home. It records what a test may use (its roots: the sealed home,
 *   the temporary folder, the Thread's scratch folder) and what it may not (the person's homes and their protected
 *   folders) in `seal.json`, beside the home, and names that folder in `MAKO_SEALED_HOME`.
 * - Every launch below gets the same rules (`sealChild`): a home or harness folder that isn't in a root is replaced by
 *   one derived from the launch's own home, never the person's, and a missing one stays missing so its default follows
 *   that home. A guarded child validates the marker by its own folder and owner and applies them to itself.
 *
 * Paths are compared by their real path (`/var` and `/private/var` on macOS are one folder). Each harness's
 * declarations come from `harness-seal.json`, generated from its `runs-as.ts`, so the seal needs no host build.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { passesFor } from "./seal-passes.mjs"

/** The folder a sealed tree's `seal.json` is in, which every process in the tree is given. */
export const MARKER_VARIABLE = "MAKO_SEALED_HOME"
const MARKER_PREFIX = "mako-sealed-home-"
const onWindows = process.platform === "win32"
const SECRET = /(?:API_KEY|_TOKEN|_SECRET|PASSWORD|CREDENTIALS)$/i
const XDG_FOLDERS = [["XDG_CONFIG_HOME", [".config"]], ["XDG_DATA_HOME", [".local", "share"]], ["XDG_STATE_HOME", [".local", "state"]], ["XDG_CACHE_HOME", [".cache"]]]
/** Startup files a shell or git reads from a variable: one naming the person's would run their exports or helpers. */
const SHELL_STARTUP = ["ZDOTDIR", "BASH_ENV", "ENV", "GIT_CONFIG_GLOBAL"]
/** Mako's own paths to a host or its data: a test's throwaway host keeps them, the person's can't be named. */
const MAKO_PATHS = ["MAKO_DATA_ROOT", "MAKO_WEB_SOCKET", "MAKO_CUA_SOCKET", "MAKO_CONTROL_SESSION_FILE"]
/** Taken out at the top only, like a key: a pass keeps them for an entry point's whole tree. */
const TOP_ONLY = ["SSH_AUTH_SOCK"]
/** Under each person's home, besides each harness's folders: what signs in or holds a secret. */
const PROTECTED = [["Library", "Keychains"], [".ssh"], [".npmrc"], [".aws"], [".gnupg"], [".mako", "accounts"], [".mako", "secrets"], ["Library", "Application Support", "Mako"], ["AppData", "Roaming", "Mako"], [".config", "Mako"]]

let declared
/** Each harness's declarations, generated (`scripts/generate-harness-seal.ts`); the seal refuses to start without them. */
export function declarations() {
  if (declared) return declared
  let text
  try {
    text = readFileSync(join(import.meta.dirname, "harness-seal.json"), "utf8")
  } catch (error) {
    throw new Error(`The launch guard's seal reads each harness's declarations from scripts/lib/harness-seal.json, which is missing: run npm run generate:host-inputs (${error.message})`, { cause: error })
  }
  const parsed = JSON.parse(text)
  if (!Array.isArray(parsed.harnesses)) throw new Error("scripts/lib/harness-seal.json is stale, without each harness's names: run npm run generate:host-inputs")
  const pattern = (given) => given && new RegExp(given.source, given.flags)
  declared = {
    ...parsed,
    accountPatterns: parsed.accountVariables.map(pattern),
    harnesses: parsed.harnesses.map(({ installs, scripts, ...harness }) => ({ ...harness, installs: pattern(installs), scripts: pattern(scripts) })),
  }
  return declared
}

/** The names the seal handles by their own rule, which the account-variable strip leaves to it. */
function declaredNames() {
  const { folders, noAccount } = declarations()
  return new Set([...folders.map(({ variable }) => variable), ...noAccount.map(({ variable }) => variable)])
}

/** Whether `name` signs a harness or model provider in: a harness's own variables, or any key, token or password. */
function isAccountVariable(name) {
  return SECRET.test(name) || declarations().accountPatterns.some((pattern) => pattern.test(name))
}

const fold = (path) => (process.platform === "darwin" || onWindows ? path.toLowerCase() : path)

/**
 * `path` by its real path, so two names for one folder compare alike: its deepest existing folder resolved, then the
 * rest as named. A link inside a test's folder to the person's resolves to the person's.
 */
export function realPath(path) {
  let at = resolve(path)
  const rest = []
  for (;;) {
    try {
      return fold(join(realpathSync.native(at), ...rest))
    } catch {
      const up = dirname(at)
      if (up === at) return fold(join(at, ...rest))
      rest.unshift(basename(at))
      at = up
    }
  }
}

const within = (path, folder) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
const unique = (paths) => [...new Set(paths)]

/** The person's own home as the system has it, whatever `HOME` says. */
function passwdHome() {
  try {
    return userInfo().homedir
  } catch {
    return undefined
  }
}

/** The folders under a person's home a test may never be given: each harness's, and every sign-in's or secret's. */
function protectedIn(home) {
  const { folders, noAccount } = declarations()
  return [...folders.map(({ inHome }) => inHome), ...noAccount.filter(({ kind }) => kind === "home").map(({ inHome }) => inHome), ...PROTECTED].map((inHome) => join(home, ...inHome))
}

/**
 * What a sealed tree may name, fixed once at the top: its roots, less any that is a person's home or inside a folder of
 * theirs that's protected; the person homes; their protected folders. Every path by its real path.
 */
export function boundaries({ roots, persons }) {
  const people = unique(persons.filter(Boolean).map(realPath))
  const guarded = unique(people.flatMap(protectedIn).map(realPath))
  const kept = unique(roots.filter(Boolean).map(realPath)).filter((root) => !people.includes(root) && !guarded.some((folder) => within(root, folder)))
  return { roots: kept, persons: people, protected: guarded }
}

/**
 * Whether a test may name `path`: the deepest of the boundaries that holds it is a root. A person's home or protected
 * folder wins a tie, and one deeper than a root (a fixture person in the temporary folder) is theirs.
 */
export function allowed(path, { roots, persons, protected: guarded }) {
  if (!path) return false
  const real = realPath(path)
  let deepest
  for (const [kind, folders] of [["root", roots], ["person", persons], ["protected", guarded]])
    for (const folder of folders)
      if (within(real, folder) && (!deepest || folder.length > deepest.folder.length || (folder.length === deepest.folder.length && kind !== "root"))) deepest = { folder, kind }
  return deepest?.kind === "root"
}

/** Whether a value names a file at all: `:memory:` and other words don't. */
const namesAFile = (value) => isAbsolute(value) || /[\\/]/.test(value) || value.startsWith(".")

/** The variable a launch's home is read from on this system, and the one that follows it. */
const homeVariable = () => (onWindows ? "USERPROFILE" : "HOME")

/** Sets `env`'s home to `home`, every variable a system reads it from. */
function setHome(env, home) {
  env.HOME = home
  if (onWindows || env.USERPROFILE !== undefined) env.USERPROFILE = home
  if (onWindows) {
    const { root } = /^(?<root>[A-Za-z]:)/.exec(home)?.groups ?? {}
    if (root) {
      env.HOMEDRIVE = root
      env.HOMEPATH = home.slice(root.length) || "\\"
    }
  }
}

/** Windows' own folders under a home, which programs there take their settings from. */
const WINDOWS_FOLDERS = [["APPDATA", ["AppData", "Roaming"]], ["LOCALAPPDATA", ["AppData", "Local"]]]

let replaced
/** Records, once a process, that the seal replaced or removed a variable, by name: never its value. */
function note(seal, name, what) {
  replaced ??= new Set()
  if (replaced.has(name)) return
  replaced.add(name)
  try {
    appendFileSync(join(seal.marker, "replaced.log"), `${what} ${name}\n`)
  } catch { /* the record is for a summary; the seal holds without it */ }
}

/**
 * A launch's environment under the seal (`sealed(env)` gives every child this). Its home stays when a test may name it,
 * else it's the sealed home. Each harness's folder and sign-in variable is then held to that home:
 *
 * - missing, an ordinary folder stays missing, so its default follows the launch's home; a folder the launch must
 *   name (`CODEX_HOME`), a `home` entry and Windows' own folders are derived from that home, never the top's;
 * - present and not a test's, it is derived again, or a file removed;
 * - a value the top derived for its own home, given to a launch with another, counts as missing (`{ ...process.env,
 *   HOME }` keeps the top's `CODEX_HOME` otherwise).
 *
 * Nothing is taken out that a test gave on purpose: keys and stand-in endpoints were stripped once, at the top.
 */
export function sealChild(given, seal) {
  const env = { ...given }
  const { folders, noAccount } = declarations()
  const ok = (value) => allowed(value, seal)
  let home = env[homeVariable()]
  if (!home || !ok(home)) {
    if (home) note(seal, homeVariable(), "replaced")
    home = seal.home
  }
  setHome(env, home)
  const ownHome = realPath(home) === realPath(seal.home)
  const fromTop = (name, inHome) => !ownHome && env[name] !== undefined && realPath(env[name]) === realPath(join(seal.home, ...inHome))
  for (const { variable, inHome, named } of folders) {
    if (fromTop(variable, inHome)) delete env[variable]
    const value = env[variable]
    if (value !== undefined && ok(value)) continue
    if (value !== undefined) note(seal, variable, "replaced")
    if (value !== undefined || named) env[variable] = join(home, ...inHome)
  }
  for (const [variable, inHome] of XDG_FOLDERS) {
    if (env[variable] === undefined || ok(env[variable])) continue
    note(seal, variable, "replaced")
    env[variable] = join(home, ...inHome)
  }
  if (onWindows)
    for (const [variable, inHome] of WINDOWS_FOLDERS) {
      if (fromTop(variable, inHome)) delete env[variable]
      if (env[variable] !== undefined && ok(env[variable])) continue
      if (env[variable] !== undefined) note(seal, variable, "replaced")
      env[variable] = join(home, ...inHome)
    }
  for (const entry of noAccount) {
    const { variable, kind } = entry
    const value = env[variable]
    if (kind === "value") env[variable] = entry.value
    else if (kind === "home") {
      // The top's own, left to a launch with a home or a config folder of its own: its scope is that one's.
      const from = entry.from && env[entry.from]
      if (fromTop(variable, entry.inHome) || (from && value !== undefined && realPath(value) === realPath(join(seal.home, ...entry.inHome)) && realPath(from) !== realPath(value))) delete env[variable]
      if (env[variable] !== undefined && ok(env[variable])) continue
      if (env[variable] !== undefined) note(seal, variable, "replaced")
      env[variable] = from && ok(from) ? from : join(home, ...entry.inHome)
    } else if (value !== undefined && namesAFile(value)) {
      const base = entry.relativeTo ? env[entry.relativeTo.variable] ?? join(home, ...entry.relativeTo.inHome) : home
      if (!ok(isAbsolute(value) ? value : resolve(base, value))) {
        note(seal, variable, "removed")
        delete env[variable]
      }
    }
  }
  for (const variable of [...SHELL_STARTUP, ...MAKO_PATHS])
    if (env[variable] !== undefined && !ok(env[variable])) {
      note(seal, variable, "removed")
      delete env[variable]
    }
  if (!onWindows && process.platform !== "darwin") {
    if (!env.XDG_RUNTIME_DIR || !ok(env.XDG_RUNTIME_DIR)) env.XDG_RUNTIME_DIR = seal.runtime
    env.DBUS_SESSION_BUS_ADDRESS = "disabled:"
  }
  env[MARKER_VARIABLE] = seal.marker
  return env
}

/** Whether `pid` is a live process. */
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

/** Whether `path` is this user's and nobody else's to write in. */
function ours(path) {
  if (onWindows) return true
  try {
    const { uid, mode } = statSync(path)
    return uid === process.getuid() && (mode & 0o022) === 0
  } catch {
    return false
  }
}

/** Whether any process that holds the sealed home in `marker` still runs. */
function held(marker) {
  try {
    return readdirSync(join(marker, "holders")).some((pid) => alive(Number(pid)))
  } catch {
    return false
  }
}

/**
 * The seal a marker names, or undefined when it can't be trusted: a folder by the seal's name that is its own real
 * path, as `seal.json` records it, this user's alone, with a live holder. Read by the marker's own folder, never the
 * reader's temporary folder, which a sandbox gives a child of its own.
 */
export function sealAt(marker) {
  if (!marker || !basename(marker).startsWith(MARKER_PREFIX)) return undefined
  try {
    const real = realpathSync(marker)
    const file = join(real, "seal.json")
    if (!ours(real) || !ours(file)) return undefined
    const seal = JSON.parse(readFileSync(file, "utf8"))
    if (seal.marker !== real || !held(real)) return undefined
    // A reader adds the person's own home whatever the file says.
    const person = passwdHome()
    return person && !seal.persons.includes(realPath(person)) ? { ...seal, ...boundaries({ roots: seal.roots, persons: [...seal.persons, person] }) } : seal
  } catch {
    return undefined
  }
}

/** Removes every sealed home of this user's whose holders have all ended: a top doesn't, as a daemon may outlive it. */
function sweep() {
  let names = []
  try { names = readdirSync(tmpdir()) } catch { return }
  for (const name of names) {
    if (!name.startsWith(MARKER_PREFIX)) continue
    const marker = join(tmpdir(), name)
    try {
      if (!ours(marker) || held(marker)) continue
      // One a top is still making has no holder yet: left a minute.
      if (Date.now() - statSync(marker).mtimeMs < 60_000) continue
      rmSync(marker, { recursive: true, force: true })
    } catch { /* another top's sweep, or one in use */ }
  }
}

/** The variables the top takes out of its own environment, by name, before it seals the rest. */
function strippedAtTop(env, ok, passes) {
  const declaredOnes = declaredNames()
  const { folders, noAccount, runtimeVariables } = declarations()
  const files = new Set(noAccount.filter(({ kind }) => kind === "file").map(({ variable }) => variable))
  const paths = new Set([...folders.map(({ variable }) => variable), ...noAccount.filter(({ kind }) => kind !== "value").map(({ variable }) => variable), ...XDG_FOLDERS.map(([variable]) => variable), ...SHELL_STARTUP, ...MAKO_PATHS])
  return Object.keys(env).filter((name) => {
    if (passes.has(name)) return false
    // A path a test may name stays (a scratch CODEX_HOME); a file variable that names no file (`:memory:`) too.
    if (paths.has(name)) return namesAFile(env[name]) ? !ok(env[name]) : !files.has(name)
    if (declaredOnes.has(name)) return false
    return isAccountVariable(name) || runtimeVariables.includes(name) || TOP_ONLY.includes(name) || /^MAKO_(?:SESSION|CONTROL)_/.test(name)
  })
}

/**
 * Where tools' caches and toolchains are under the person's home, kept for a sealed tree: they hold no sign-in. Rust's
 * (`.cargo`, `.rustup`) only where they are, so a build that finds none installs none there.
 */
function caches(home, env) {
  const playwright = onWindows ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "ms-playwright") : process.platform === "darwin" ? join(home, "Library", "Caches", "ms-playwright") : join(home, ".cache", "ms-playwright")
  const npm = onWindows ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "npm-cache") : join(home, ".npm")
  const rust = Object.fromEntries([["CARGO_HOME", ".cargo"], ["RUSTUP_HOME", ".rustup"]].map(([name, folder]) => [name, join(home, folder)]).filter(([, folder]) => existsSync(folder)))
  return { PLAYWRIGHT_BROWSERS_PATH: playwright, npm_config_cache: npm, ...rust }
}

/**
 * Seals this process as the top of a sealed tree: makes the sealed home and its record, takes the person's sign-ins
 * out of `env` (this process's own) and sets its home. `entry` is the script it runs, for its passes.
 */
export function installTop(env = process.env, entry = process.argv[1]) {
  declarations()
  sweep()
  const marker = realpathSync(mkdtempSync(join(tmpdir(), MARKER_PREFIX)))
  const home = join(marker, "home")
  const runtime = join(marker, "run")
  for (const folder of [home, runtime, join(marker, "holders")]) mkdirSync(folder, { mode: 0o700 })
  writeFileSync(join(marker, "holders", String(process.pid)), "")
  // A placeholder identity and no credential helper, so a test's commit works and its push can't sign in, and line ends
  // left as a test writes them on every system (Git for Windows' own config turns them to CRLF), as CI's Windows jobs
  // set for the runner. A launch with a home of its own reads that home's, as git does.
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Mako Test\n\temail = test@example.com\n[credential]\n\thelper =\n[core]\n\tautocrlf = false\n")
  const topHome = env[homeVariable()]
  const roots = [home, tmpdir(), env.MAKO_THREAD_SCRATCH_DIR, onWindows ? undefined : "/tmp"]
  const persons = [passwdHome(), env.MAKO_PERSON_HOME]
  if (topHome && !allowed(topHome, boundaries({ roots, persons }))) persons.push(topHome)
  const seal = { marker, home, runtime, pid: process.pid, ...boundaries({ roots, persons }) }
  const ok = (value) => allowed(value, seal)
  const kept = caches(topHome ?? home, env)
  const stripped = strippedAtTop(env, ok, passesFor(entry))
  for (const name of stripped) delete env[name]
  writeFileSync(join(marker, "seal.json"), `${JSON.stringify({ ...seal, stripped: stripped.sort() }, null, 2)}\n`, { mode: 0o600 })
  for (const [name, value] of Object.entries(kept)) env[name] ??= value
  setHome(env, home)
  // The folders a default can't cover, from the sealed home; one a test already gave, in a root, stays.
  const next = sealChild(env, seal)
  for (const name of Object.keys(env)) if (!(name in next)) delete env[name]
  Object.assign(env, next)
  for (const { variable, named } of declarations().folders) if (named) mkdirSync(env[variable], { recursive: true })
  return seal
}

/** Joins this process to the sealed tree `seal` names: its own environment under the seal's rules, and it a holder. */
export function installChild(seal, env = process.env) {
  try { writeFileSync(join(seal.marker, "holders", String(process.pid)), "") } catch { /* a holder above still holds it */ }
  const next = sealChild(env, seal)
  for (const name of Object.keys(env)) if (!(name in next)) delete env[name]
  Object.assign(env, next)
  return seal
}

/**
 * How the root `.npmrc` loads the guard into what npm starts (`packages/seal`): `--require`, which every worker thread
 * of the process loads too, a `SHARE_ENV` one included (ESLint's `--concurrency`), where an `--import` runs on the main
 * thread alone.
 */
const NPM_GUARD = /(^|\s)--(?:require|import)[= ]@mako\/seal(?=\s|$)/g
/** Whether a process started with these `NODE_OPTIONS` loads the `.npmrc`'s guard in each of its worker threads. */
export const loadsNpmGuard = (options = "") => /(^|\s)--require[= ]@mako\/seal(?=\s|$)/.test(options)
/** `NODE_OPTIONS` without the `.npmrc`'s guard entry, every other option kept. */
export const withoutNpmGuard = (options = "") => options.replace(NPM_GUARD, "$1").replace(/\s+/g, " ").trim()

/** Set by an inert process to its pid, for its own worker threads: a process below it has a pid of its own. */
const INERT_VARIABLE = "MAKO_SEAL_INERT_PID"

/**
 * Whether `main`, this process's script, is a program npm's script `script` names, so this is the process npm started
 * for it, or the script's own launcher's (tsx's): `node electron/start.mjs`, `node install.js`, a package's program by
 * its bin link or the file a Windows shim runs (`vite`, `tsx`, `electron-builder`), or npm itself for a nested
 * `npm run`. A process further below inherits npm's variables, and runs a file of its own.
 */
export function namedByScript(script = "", main = process.argv[1], env = process.env) {
  if (!main || main.startsWith("[")) return false
  const same = (a, b) => (onWindows ? a.toLowerCase() === b.toLowerCase() : a === b)
  // A bin link (nvm's `bin/npm`) is the file it links to.
  const real = (path) => {
    try { return realpathSync(path) } catch { return resolve(path) }
  }
  const file = resolve(main)
  const parts = file.split(/[\\/]/)
  return script.split(/\s+|&&|\|\||;|\|/).some((word) => {
    const name = word.replace(/^["']|["']$/g, "")
    if (!name || name.startsWith("-") || /^[A-Za-z_]\w*=/.test(name)) return false
    if (same(resolve(name), file) || same(real(name), real(file))) return true
    if ((name === "npm" || name === "npx") && env.npm_execpath && same(real(env.npm_execpath), real(file))) return true
    const program = basename(name)
    if (!parts.some((part) => part === "node_modules")) return false
    return same(basename(file).replace(/\.[cm]?[jt]s$/, ""), program) || parts.some((part, at) => part === "node_modules" && same(parts[at + 1] ?? "", program))
  })
}

/**
 * Whether this process starts no test, so the guard stays out of it: npm started it for a script that builds, lints,
 * installs or starts the person's own app (`inertScripts`, decided by what each script runs), or a dependency's own
 * (esbuild's install script, as `npm ci` runs it before the host is built), and no sealed tree is above it. An
 * unknown script of this repository's is a test's. Inside a sealed tree either stays sealed, as a test may run one.
 * Only the program npm's script names is inert (`namedByScript`): a process below it, which inherits npm's variables
 * (the person's app passes them to every harness and shell it starts), is sealed. A worker thread goes by its own
 * process's decision, which that thread records by pid (`markInert`). A script that loads the guard itself is always
 * sealed, whatever this says (the guard takes it back).
 */
export function inertHere(env = process.env, main = process.argv[1], mainThread = true) {
  const event = env.npm_lifecycle_event
  if (!event || sealAt(env[MARKER_VARIABLE])) return false
  const inertScript = /[\\/]node_modules[\\/]/.test(env.npm_package_json ?? "") || (declarations().inertScripts?.[env.npm_package_name ?? ""]?.includes(event) ?? false)
  if (!inertScript) return false
  return mainThread ? namedByScript(env.npm_lifecycle_script, main, env) : env[INERT_VARIABLE] === String(process.pid)
}

/** Records that this process is inert, for its worker threads (`inertHere`). */
export function markInert(env = process.env) {
  env[INERT_VARIABLE] = String(process.pid)
}

/** Takes back that record, for a process sealed after all: one that imports the guard itself (`inertHere`). */
export function clearInert(env = process.env) {
  if (env[INERT_VARIABLE] === String(process.pid)) delete env[INERT_VARIABLE]
}

/** Every command a harness goes by, or a launcher that starts one (`cursor`), as the host's list declares them. */
export const harnessCommands = () => new Set(declarations().harnesses.flatMap(({ executables, launchers = [] }) => [...executables, ...launchers.map(({ program }) => program)]).sort())

let active
/** Seals this process: a child of the sealed tree its marker names, else the top of a new one. */
export function installSeal(env = process.env) {
  const above = sealAt(env[MARKER_VARIABLE])
  active = above ? installChild(above, env) : installTop(env)
  return active
}

/**
 * The seal a launch is checked against: this process's, the one its environment names, or, with neither (a shim
 * started with no marker, or a stale one), one that fails closed: the person's own home and the launch's, and the
 * temporary folder its only root.
 */
export function sealFor(env = process.env) {
  if (active) return active
  const named = sealAt(env[MARKER_VARIABLE])
  if (named) return named
  const home = env[homeVariable()]
  const persons = [passwdHome(), env.MAKO_PERSON_HOME]
  if (home && !within(realPath(home), realPath(tmpdir()))) persons.push(home)
  return { marker: undefined, home: undefined, ...boundaries({ roots: [tmpdir()], persons }) }
}

/** This process's seal, once installed. */
export const activeSeal = () => active

/**
 * Why a harness launch with `env` can't run under the seal, or undefined: its home, or a folder or file of its
 * harness's, names one a test may not. A launch replaced at spawn never gets here; one checked as given does.
 */
export function sealRefusal(env, seal = sealFor(env)) {
  const home = env[homeVariable()]
  if (!home) return `with no ${homeVariable()}, where it would run in the person's own home`
  if (!allowed(home, seal)) return `in a home outside a test's folders (its ${homeVariable()})`
  const { folders, noAccount } = declarations()
  for (const { variable } of [...folders, ...XDG_FOLDERS.map(([variable]) => ({ variable })), ...noAccount.filter(({ kind }) => kind !== "value")]) {
    const value = env[variable]
    if (value !== undefined && namesAFile(value) && !allowed(isAbsolute(value) ? value : resolve(home, value), seal)) return `with its ${variable} outside a test's folders`
  }
  return undefined
}

/** What the seal did in this tree, by name only, for a run's summary: its home, what the top took out, what was replaced. */
export function sealSummary(seal = active) {
  if (!seal?.marker) return "not sealed"
  let record = {}
  let log = ""
  try { record = JSON.parse(readFileSync(join(seal.marker, "seal.json"), "utf8")) } catch { /* the summary says less */ }
  try { log = readFileSync(join(seal.marker, "replaced.log"), "utf8") } catch { /* nothing replaced */ }
  const counts = new Map()
  for (const line of log.split("\n").filter(Boolean)) counts.set(line, (counts.get(line) ?? 0) + 1)
  const changes = [...counts].map(([line, count]) => `${line}${count > 1 ? ` (${count} processes)` : ""}`)
  return [
    `sealed home ${seal.home}`,
    `taken out at the top: ${record.stripped?.length ? record.stripped.join(", ") : "nothing"}`,
    `replaced or removed at a launch: ${changes.length ? changes.join(", ") : "nothing"}`,
  ].join("; ")
}
