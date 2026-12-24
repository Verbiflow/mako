// A host whose profile is a temporary folder (USERPROFILE on Windows, HOME elsewhere, as Node's homedir() reads them)
// launches the default Codex account in that folder's `.codex`, named, so Codex can't take the system's profile
// folder instead: on Windows it would, whatever USERPROFILE says, and a sealed test would run on the person's login.
// Runs the launch in a process of its own, whose homedir() is the real one for that profile; Windows runs it as is.
import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const profile = await mkdtemp(join(os.tmpdir(), "mako-codex-profile-"))
try {
  const fixture = fileURLToPath(new URL("./fixtures/codex-default-home.ts", import.meta.url))
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", fixture, join(profile, ".mako")], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...withoutAccounts(process.env), HOME: profile, USERPROFILE: profile },
  })
  assert.equal(JSON.parse(stdout), join(profile, ".codex"), "the default account's CODEX_HOME is inside the host's own profile")
  assert.ok(existsSync(join(profile, ".codex")), "and exists, as Codex requires of a CODEX_HOME it's given")
  console.log("The default Codex account launches with CODEX_HOME named inside the host's profile folder")
} finally {
  await rm(profile, { recursive: true, force: true })
}

