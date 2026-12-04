import assert from "node:assert/strict"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { removeScratch } from "./scratch-processes.mjs"
import { HARNESS_BUILDS_VARIABLE, isPinnedBuild, PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { claudeRuntime } from "@mako/host/harnesses/claude/runtime"
import { codexExecutableCandidates } from "@mako/host/harnesses/codex/executable"
import { grokExecutable } from "@mako/host/harnesses/grok/executable"
import { devinExecutable } from "@mako/host/harnesses/devin/executable"
import { agyExecutable } from "@mako/host/harnesses/antigravity/executable"
import { openCodeExecutable } from "@mako/host/harnesses/opencode/installation"

/** The variables that name a harness's executable outright, which a pinned proof sets only into its folder. */
const OVERRIDES = ["CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "OPENCODE_BIN_PATH", "DEVIN_CLI_PATH"]

/** Each harness's executable as Mako's own resolvers find it, in this process. */
const RESOLVERS: ReadonlyMap<string, () => string | null | undefined> = new Map<string, () => string | null | undefined>([
  ["claude", () => claudeRuntime()?.executable],
  ["codex", () => codexExecutableCandidates()[0]],
  ["grok", () => grokExecutable()],
  ["opencode", () => openCodeExecutable()],
  ["devin", () => devinExecutable()],
  ["antigravity", () => agyExecutable()],
])

/** A proof's harnesses on Mako's own builds: the folder, and each harness's version and executable there. */
export interface PinnedProof {
  folder: string
  builds: Record<string, { version: string; executable: string }>
  /** What a harness's own environment adds to run its copy: the folder, and Claude's copy by name. */
  env: NodeJS.ProcessEnv
  /** Removes the scratch home it made; a folder `MAKO_PROOF_BUILDS` named stays. */
  remove(): Promise<void>
}

/**
 * Runs this proof's `harnesses` on Mako's own pinned builds (`harness-builds.ts`), never the person's installs: each is
 * downloaded and sha256-checked into a scratch home's `.mako/harness-builds` (`PinnedBuilds.install`), or taken from
 * the folder `MAKO_PROOF_BUILDS` names, a scratch home's kept from an earlier run. That folder is named in
 * `MAKO_HARNESS_BUILDS`, PATH is held to Node and the system's folders, and every executable override is unset, but Claude's,
 * pointed at its copy there (the SDK's own build is the same version, but not in the folder). Every harness's
 * resolver must then find its copy in the folder (`isPinnedBuild`).
 */
export async function pinnedProof(harnesses: readonly string[]): Promise<PinnedProof> {
  const named = process.env.MAKO_PROOF_BUILDS
  const folder = named ?? join(await realpath(await mkdtemp(join(tmpdir(), "mako-pinned-proof-"))), "home", ".mako", "harness-builds")
  await mkdir(folder, { recursive: true })
  const store = new PinnedBuilds({ root: folder })
  process.env[HARNESS_BUILDS_VARIABLE] = folder
  // The system's own folders too: a sandbox's teardown asks `lsof` (in /usr/sbin) what still holds it. None holds a harness.
  process.env.PATH = `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`
  for (const name of OVERRIDES) if (process.env[name] && !isPinnedBuild(process.env[name]!)) delete process.env[name]
  const builds: PinnedProof["builds"] = {}
  for (const harness of harnesses) {
    assert.ok(store.version(harness), `Mako pins no build of ${harness} for this machine, so it has no proof here`)
    const placed = await store.install(harness)
    if (harness === "claude") process.env.CLAUDE_CODE_EXECUTABLE = placed.executable
    const resolved = RESOLVERS.get(harness)?.()
    assert.ok(resolved && isPinnedBuild(resolved), `${harness} resolves ${resolved ?? "nothing"}, not Mako's copy in ${folder}`)
    builds[harness] = { version: placed.version, executable: resolved }
  }
  const env = { [HARNESS_BUILDS_VARIABLE]: folder, ...process.env.CLAUDE_CODE_EXECUTABLE && { CLAUDE_CODE_EXECUTABLE: process.env.CLAUDE_CODE_EXECUTABLE } }
  return { folder, builds, env, remove: async () => { if (!named) await removeScratch(dirname(dirname(dirname(folder)))) } }
}
