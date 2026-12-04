import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { HarnessProcesses, pinnedProofPath, type Observed } from "./pinned-processes.ts"
import { removeScratch } from "./scratch-processes.mjs"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { HARNESS_BUILDS_VARIABLE, isPinnedBuild, PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { claudeRuntime } from "@mako/host/harnesses/claude/runtime"
import { CLAUDE_VERSIONS } from "@mako/host/harnesses/claude/versions"
import { codexExecutableCandidates } from "@mako/host/harnesses/codex/executable"
import { grokExecutable } from "@mako/host/harnesses/grok/executable"
import { devinExecutable } from "@mako/host/harnesses/devin/executable"
import { agyExecutable } from "@mako/host/harnesses/antigravity/executable"
import { openCodeExecutable } from "@mako/host/harnesses/opencode/installation"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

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
  /**
   * `env` for a launch of `harness`, as a host's admission makes it (`PinnedBuilds.launch`): its vendor's updater off and
   * Mako's copy first on `PATH`, so a launch that names its command (Grok's and agy's ACP) runs the copy. A sealed driver
   * skips admission, so every env a proof hands one goes through this.
   */
  launchEnv(harness: string, env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv>
  /** Watches what runs under this process from now (`HarnessProcesses`, started): a proof stops it after a harness's run. */
  watch(): HarnessProcesses
  /**
   * That every process of `harness` the watch saw ran Mako's copy in the folder, and that one was seen at all. Answers
   * the executables seen, each as its path in the folder (`grok/1.0.100/package/bin/grok`), for the proof's evidence.
   */
  assertRanPinned(harness: string, observed: readonly Observed[]): string[]
  /** Removes the scratch it made; a folder `MAKO_PROOF_BUILDS` named stays. */
  remove(): Promise<void>
}

/** The Agent SDK's own Claude Code build, as `claudeRuntime` finds it with no path named; undefined without one. */
function bundledClaude(): string | undefined {
  const runtime = claudeRuntime({ ...process.env, CLAUDE_CODE_EXECUTABLE: undefined })
  return runtime?.kind === "bundled" ? realpathSync(runtime.executable) : undefined
}

/**
 * Runs this proof's `harnesses` on Mako's own pinned builds (`harness-builds.ts`), never the person's installs: each is
 * downloaded and sha256-checked into a scratch home's `.mako/harness-builds` (`PinnedBuilds.install`), or taken from
 * the folder `MAKO_PROOF_BUILDS` names, a scratch home's kept from an earlier run. That folder is named in
 * `MAKO_HARNESS_BUILDS`, and every executable override is unset, but Claude's, pointed at its copy there (the SDK's own
 * build is the same version, but not in the folder). `PATH` is a scratch folder holding only a link to this Node, then
 * the system's folders: Node's own folder holds the person's global npm installs (a `grok`, a `codex`), which a launch
 * by name found while every resolver still answered Mako's copy. Every resolver must find its copy in the folder
 * (`isPinnedBuild`), and a proof checks what actually ran (`watch`, `assertRanPinned`).
 */
export async function pinnedProof(harnesses: readonly string[]): Promise<PinnedProof> {
  const named = process.env.MAKO_PROOF_BUILDS
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "mako-pinned-proof-")))
  const folder = named ?? join(scratch, "home", ".mako", "harness-builds")
  await mkdir(folder, { recursive: true })
  const store = new PinnedBuilds({ root: folder })
  process.env[HARNESS_BUILDS_VARIABLE] = folder
  process.env.PATH = await pinnedProofPath(scratch)
  // Mako's executable search also looks in `NVM_BIN`, beside `PATH`: a host given the person's found their `codex` there.
  for (const name of ["NVM_BIN", "NVM_DIR", "NVM_INC"]) delete process.env[name]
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
  const updates = createHarnessHost(detachedHarnessContext(new NativeStores(false))).updateSources
  return {
    folder,
    builds,
    env,
    launchEnv: (harness, base) => store.launch(harness, base, true, updates.get(harness)?.pinned?.environment),
    watch() {
      const watching = new HarnessProcesses(folder)
      watching.start()
      return watching
    },
    assertRanPinned(harness, observed) {
      // Reading an install's version is how a host says how the person's install differs from its copy: it runs no session.
      const processes = observed.filter((each) => each.harness === harness && !/\s(--version|version)$/.test(each.args))
      assert.ok(processes.length, `no process of ${harness} was seen running under this proof`)
      // Claude's other build Mako runs: the Agent SDK's own, released with it at the pinned version (`claudeRuntime`).
      const bundled = harness === "claude" && CLAUDE_VERSIONS.bundled?.version === store.version("claude") ? bundledClaude() : undefined
      for (const each of processes) assert.ok(each.pinned || each.executable === bundled, `${harness} ran ${each.executable} (pid ${each.pid}: ${each.args}; started by ${each.parent}), not Mako's copy in ${folder}`)
      return [...new Set(processes.map((each) => (each.pinned ? relative(realpathSync(folder), each.executable) : `the Agent SDK's build, ${each.executable.slice(each.executable.lastIndexOf("node_modules/"))}`)))]
    },
    remove: () => removeScratch(scratch),
  }
}
