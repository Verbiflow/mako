// A sealed or scratch home names the profile a Windows program reads (USERPROFILE, APPDATA, LOCALAPPDATA) and each
// harness's own home inside itself, on every platform, and its assertion refuses an environment where one points at
// the person's profile. The Windows variables are simulated here, so this runs the same on macOS, Linux and Windows.
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assertSealed, sandboxed } from "./harness-sandbox.ts"
import { HARNESS_FOLDERS, PROFILE_VARIABLES, inside, profileEnv } from "./lib/sealed-profile.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"

const root = await mkdtemp(join(tmpdir(), "mako-sealed-homes-"))
// Stands in for the person's own profile: never written, only named.
const person = join(root, "person")
const platform = Object.getOwnPropertyDescriptor(process, "platform")!
const as = <T>(value: NodeJS.Platform, work: () => T): T => {
  Object.defineProperty(process, "platform", { ...platform, value })
  try {
    return work()
  } finally {
    Object.defineProperty(process, "platform", platform)
  }
}
const saved = { ...process.env }
try {
  // This shell, as on the person's Windows PC: every profile variable and harness home is theirs.
  Object.assign(process.env, {
    USERPROFILE: person, APPDATA: join(person, "AppData", "Roaming"), LOCALAPPDATA: join(person, "AppData", "Local"),
    CODEX_HOME: join(person, ".codex"), GROK_HOME: join(person, ".grok"), GEMINI_HOME: join(person, ".gemini"), GEMINI_API_KEY: "the-shell's",
  })

  // `sandboxed`: no sign-in at all, and every profile variable inside the sandbox.
  await sandboxed("mako-sealed-homes", "codex", async ({ root: box, home, env }) => {
    assert.deepEqual(Object.fromEntries(PROFILE_VARIABLES.map((name) => [name, env[name]])), profileEnv(home), "the sandbox names its own profile")
    for (const name of PROFILE_VARIABLES) assert.ok(inside(env[name]!, box), `${name} is inside the sandbox`)
    for (const name of ["GEMINI_HOME", "GEMINI_API_KEY"]) assert.equal(env[name], undefined, `${name} isn't inherited`)
    assert.ok(existsSync(env.CODEX_HOME!), "CODEX_HOME exists, as Codex requires")
    assertSealed(env, box, "a sealed run")
    assertSealed({ ...env, CLAUDE_CONFIG_DIR: join(home, ".claude") }, box, "a sealed run")
    for (const name of [...PROFILE_VARIABLES, ...HARNESS_FOLDERS]) {
      assert.throws(() => assertSealed({ ...env, [name]: join(person, "x") }, box, "a sealed run"), new RegExp(`its ${name} .* is outside its sandbox`), `${name} at the person's profile is refused`)
    }
    for (const name of PROFILE_VARIABLES)
      assert.throws(() => assertSealed({ ...env, [name]: undefined }, box, "a sealed run"), new RegExp(`its ${name} \\(unset\\) is outside its sandbox`), `${name} unset is refused`)
    assert.throws(() => assertSealed({ ...env, GEMINI_API_KEY: "the-shell's" }, box, "a sealed run"), /still holds GEMINI_API_KEY/)
  })

  // `seedScratchHome`: the same profile, and Claude's config folder too.
  const seeded = seedScratchHome(join(root, "scratch"), {}, {}, person)
  try {
    const { home, env } = seeded
    assert.deepEqual(Object.fromEntries(PROFILE_VARIABLES.map((name) => [name, env[name]])), profileEnv(home), "the scratch home names its own profile")
    assert.equal(env.CLAUDE_CONFIG_DIR, join(home, ".claude"))
    for (const name of ["GEMINI_HOME", "GEMINI_API_KEY"]) assert.equal(env[name], undefined, `${name} isn't inherited`)
    assert.ok(existsSync(env.CODEX_HOME!), "CODEX_HOME exists, as Codex requires")
    assertScratchEnvironment(env, "a scratch run", person)
    as("win32", () => assertScratchEnvironment(env, "a scratch run", person))
    for (const name of [...PROFILE_VARIABLES.filter((name) => name !== "HOME"), ...HARNESS_FOLDERS]) {
      assert.throws(() => assertScratchEnvironment({ ...env, [name]: join(person, "x") }, "a scratch run", person), new RegExp(`${name} .* is outside its scratch home`), `${name} at the person's profile is refused`)
    }
    // Unset is the person's own profile on Windows, and only there.
    for (const name of PROFILE_VARIABLES.filter((name) => name !== "HOME")) {
      as("linux", () => assertScratchEnvironment({ ...env, [name]: undefined }, "a scratch run", person))
      assert.throws(() => as("win32", () => assertScratchEnvironment({ ...env, [name]: undefined }, "a scratch run", person)), new RegExp(`names no ${name}, so on Windows`), `${name} unset is refused on Windows`)
    }
  } finally {
    seeded.dispose()
  }
  console.log(`Sealed and scratch homes name ${PROFILE_VARIABLES.join(", ")} inside themselves, and refuse any of them, or ${HARNESS_FOLDERS.length} harness folders, at the person's profile`)
} finally {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]
  Object.assign(process.env, saved)
  await rm(root, { recursive: true, force: true })
}
