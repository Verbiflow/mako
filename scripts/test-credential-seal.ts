/**
 * The launch guard's seal (`scripts/lib/harness-seal.mjs`): a test's process tree runs in a home of its own, and each
 * harness's sign-in variables follow that home, so a harness it starts, however it's started, finds no account of the
 * person's. Stand-ins only: nothing here runs a harness or reads the person's home, keychain or harness folders.
 */
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { SEAL_FILE, sealDeclarations } from "./generate-harness-seal.ts"
import { HARNESS_FOLDERS } from "./lib/sealed-profile.ts"
import { MARKER_VARIABLE, allowed, installTop, sealAt, sealChild, sealRefusal } from "./lib/harness-seal.mjs"

// The declarations the seal reads are each harness's own, and current.
{
  assert.equal(readFileSync(SEAL_FILE, "utf8"), `${JSON.stringify(sealDeclarations(), null, 2)}\n`, "harness-seal.json is current: npm run generate:host-inputs")
  const { noAccount } = sealDeclarations()
  assert.deepEqual(noAccount.find(({ variable }) => variable === "CLAUDE_SECURESTORAGE_CONFIG_DIR"), { variable: "CLAUDE_SECURESTORAGE_CONFIG_DIR", kind: "home", from: "CLAUDE_CONFIG_DIR", inHome: [".claude"] }, "Claude's sign-in scope follows its config folder first")
  for (const name of ["CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_SQLITE_HOME", "CLOUDSDK_CONFIG"]) assert.ok(HARNESS_FOLDERS.includes(name), `${name} is a harness folder a sandbox must keep inside itself`)
  console.log(`The seal reads ${sealDeclarations().folders.length} folders and ${noAccount.length} other variables from the harnesses' own declarations`)
}

// The allow-list and the rules a launch gets, on a fixture person P in the temporary folder: what a test may name is
// its roots, never P's home or folders, compared by real path.
{
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-seal-test-")))
  const person = join(scratch, "P")
  mkdirSync(join(person, ".claude"), { recursive: true })
  const env: NodeJS.ProcessEnv = { HOME: person, MAKO_PERSON_HOME: person, PATH: process.env.PATH, ANTHROPIC_API_KEY: "fake", CLAUDE_CONFIG_DIR: join(person, ".claude"), CODEX_HOME: join(person, ".codex"), SSH_AUTH_SOCK: join(person, "agent"), OPENCODE_DB: ":memory:", ZDOTDIR: person, MAKO_DATA_ROOT: join(person, ".mako"), MAKO_SESSION_ID: "a-session" }
  const seal = installTop(env, "test-credential-seal.ts")
  try {
    // The top: its home sealed, P's sign-ins out of its environment.
    assert.equal(env.HOME, seal.home)
    for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "SSH_AUTH_SOCK", "ZDOTDIR", "MAKO_DATA_ROOT", "MAKO_SESSION_ID"]) assert.equal(env[name], undefined, `${name} is taken out at the top`)
    assert.equal(env.CODEX_HOME, join(seal.home, ".codex"), "a folder a launch must name is the sealed home's")
    assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, join(seal.home, ".claude"), "Claude's sign-in scope is the sealed home's")
    assert.equal(env.OPENCODE_DB, ":memory:", "a file variable that names no file stays")
    assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1")
    assert.equal(env[MARKER_VARIABLE], seal.marker)

    // The table: the deepest boundary decides, and a person's wins a tie.
    assert.ok(allowed(join(seal.home, ".codex"), seal), "the sealed home's folders")
    assert.ok(allowed(join(scratch, "box", "home"), seal), "a sandbox in the temporary folder")
    assert.ok(!allowed(join(person, ".claude"), seal), "P's own folder, though the temporary folder holds it")
    assert.ok(!allowed(person, seal), "P's home")
    assert.ok(!allowed(join(userInfo().homedir, ".claude"), seal), "the person's own, whatever seal.json says")
    // By real path (M2): the temporary folder by either of its names, and /tmp (S-B).
    const other = tmpdir().startsWith("/private/") ? tmpdir().slice("/private".length) : tmpdir().startsWith("/var/") ? `/private${tmpdir()}` : undefined
    if (other) assert.ok(allowed(join(other, "x"), seal) && allowed(join(realpathSync(tmpdir()), "x"), seal), "the temporary folder by its link and by its real path")
    if (process.platform !== "win32") assert.ok(allowed(join(realpathSync("/tmp"), "mako-sdl-x"), seal) && allowed("/tmp/mako-sdl-x", seal), "a home under /tmp, as the daemon tests make")
    symlinkSync(person, join(scratch, "link-to-P"))
    assert.ok(!allowed(join(scratch, "link-to-P", ".claude"), seal), "a link in a root to P's folder is P's")
    assert.ok(!allowed(join(scratch, "box", "..", "P", ".claude"), seal), "a path that climbs out of a root into P's")

    const launch = (given: NodeJS.ProcessEnv) => sealChild(given, seal)
    // A launch given P's home gets the sealed one; one given its own keeps it.
    assert.equal(launch({ ...env, HOME: person }).HOME, seal.home, "P's home is replaced")
    const box = join(scratch, "box", "home")
    const own = launch({ ...env, HOME: box })
    assert.equal(own.HOME, box, "a sandbox's home stays")
    assert.equal(launch({ ...env, HOME: realpathSync(scratch) + "/box/home" }).HOME, realpathSync(scratch) + "/box/home", "a sandbox's home by its real path stays (M2)")
    // S-A: the top's derived folders follow the launch's own home, not the top's.
    assert.equal(own.CODEX_HOME, join(box, ".codex"))
    assert.equal(own.GROK_HOME, join(box, ".grok"))
    assert.equal(own.CLAUDE_SECURESTORAGE_CONFIG_DIR, join(box, ".claude"))
    // M1: Claude's sign-in scope follows its config folder when one is set, as each of the host's accounts sets one.
    const account = join(box, ".mako", "accounts", "claude", "work")
    assert.equal(launch({ ...env, HOME: box, CLAUDE_CONFIG_DIR: account }).CLAUDE_SECURESTORAGE_CONFIG_DIR, account, "an account's own config folder scopes its sign-in")
    assert.equal(launch({ ...env, CLAUDE_CONFIG_DIR: join(seal.home, "accounts", "work") }).CLAUDE_SECURESTORAGE_CONFIG_DIR, join(seal.home, "accounts", "work"), "in the sealed home too")
    const unscoped = { ...env, HOME: box }
    delete unscoped.CLAUDE_SECURESTORAGE_CONFIG_DIR
    assert.equal(launch(unscoped).CLAUDE_SECURESTORAGE_CONFIG_DIR, join(box, ".claude"), "missing, it is the home's own")
    // A missing folder stays missing, so its default follows the launch's home; one naming P's is derived again.
    assert.equal(own.CLAUDE_CONFIG_DIR, undefined)
    assert.equal(own.XDG_DATA_HOME, undefined)
    assert.equal(launch({ ...env, HOME: box, CLAUDE_CONFIG_DIR: join(person, ".claude") }).CLAUDE_CONFIG_DIR, join(box, ".claude"))
    assert.equal(launch({ ...env, HOME: box, XDG_DATA_HOME: join(person, ".local", "share") }).XDG_DATA_HOME, join(box, ".local", "share"))
    // Files: P's removed, a relative one read from its harness's folder, a word kept.
    assert.equal(launch({ ...env, HOME: box, GOOGLE_APPLICATION_CREDENTIALS: join(person, "adc.json") }).GOOGLE_APPLICATION_CREDENTIALS, undefined)
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: "../../../../../P/opencode.db" }).OPENCODE_DB, undefined, "a relative OPENCODE_DB out of its data folder (N3)")
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: "x.db" }).OPENCODE_DB, "x.db")
    assert.equal(launch({ ...env, HOME: box, OPENCODE_DB: ":memory:" }).OPENCODE_DB, ":memory:")
    // Shells' and Mako's paths: P's removed, a test's kept; values set on every launch.
    const shells = launch({ ...env, HOME: box, ZDOTDIR: person, BASH_ENV: join(person, ".bashrc"), MAKO_DATA_ROOT: join(person, ".mako"), MAKO_WEB_SOCKET: join(box, "web.sock") })
    assert.deepEqual([shells.ZDOTDIR, shells.BASH_ENV, shells.MAKO_DATA_ROOT, shells.MAKO_WEB_SOCKET], [undefined, undefined, undefined, join(box, "web.sock")])
    assert.equal(launch({ ...env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0" }).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1")
    // A marker built without MAKO_* (sandboxed()) still crosses (N1), and is trusted only by its own folder.
    const bare = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("MAKO_")))
    assert.equal(launch(bare)[MARKER_VARIABLE], seal.marker)
    assert.equal(sealAt(seal.marker)?.marker, seal.marker)
    assert.equal(sealAt(join(scratch, "mako-sealed-home-forged")), undefined)
    // A harness launch given P's home, or a folder of P's, is refused as given.
    assert.match(sealRefusal({ HOME: person }, seal) ?? "", /outside a test's folders/)
    assert.match(sealRefusal({ HOME: box, CODEX_HOME: join(person, ".codex") }, seal) ?? "", /CODEX_HOME/)
    assert.equal(sealRefusal({ HOME: box, CODEX_HOME: join(box, ".codex") }, seal), undefined)
    console.log("The seal keeps a test's homes and folders, by real path, and replaces or refuses a person's")
  } finally {
    rmSync(seal.marker, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
}
