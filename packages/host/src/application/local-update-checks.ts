import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { UncommittedChanges, UpdateBuildFrom } from "../contracts/app-lifecycle.js"
import { PERFORMANCE_VERDICT_VARIABLE } from "../contracts/performance-verdict.js"
import { BUILD_UNCOMMITTED_VARIABLE } from "./local-update-source.js"

/** Local updates only compile. The standalone test runner also exercises the app and measures performance. */
export const UPDATE_CHECKS = {
  /** Alone first: everything after reads its output. */
  compile: "build",
  /** Together, once it's built. */
  checks: ["test:application", "test:renderer-assets"],
  /** Alone, last: a timing that shares the Mac with the other checks measures them too. */
  performance: "test:update-performance",
  /** The separate smoke test for a real host and Electron. */
  machine: "test:update-machine",
} as const

/** What a checkout from before `test:update-performance` checks its performance with. */
export const LEGACY_PERFORMANCE = "test:performance"

/** The standalone suite skips comparisons untouched by the files listed here. */
export const UPDATE_CHANGED_VARIABLE = "MAKO_UPDATE_CHANGED"

/** The standalone performance suite allows for measurement noise on a busy machine. */
export const PERFORMANCE_ALLOWED_VARIABLE = "MAKO_PERFORMANCE_ALLOWED"
export const UPDATE_PERFORMANCE_ALLOWED = 1.5

/** What an updater built from (`upstream`, `checkout`), for `package-mac.mjs` to stamp as `makoBuild.from`. */
export const BUILD_FROM_VARIABLE = "MAKO_BUILD_FROM"
/** Set to 1 when Mako built the update by itself, stamped as `makoBuild.automatic`. */
export const BUILD_AUTOMATIC_VARIABLE = "MAKO_BUILD_AUTOMATIC"

/** The only variables a build inherits from the host: none of the host's own, or a terminal's, reach the checks. */
const INHERITED = ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL"]

export function updaterInherited(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(INHERITED.flatMap((key) => env[key] === undefined ? [] : [[key, env[key]]]))
}

/** What every check of a build sees beyond the variables it inherits: the build's identity and source. */
export function updateEnvironment(inherited: NodeJS.ProcessEnv, build: { identity: string; revision: string; uncommitted: UncommittedChanges; source?: string; changed?: string; from?: UpdateBuildFrom; automatic?: boolean }): NodeJS.ProcessEnv {
  return {
    ...inherited,
    MAKO_LOCAL_SIGNING_IDENTITY: build.identity,
    MAKO_BUILD_REVISION: build.revision,
    MAKO_BUILD_DIRTY: build.uncommitted.count ? "1" : "0",
    [BUILD_UNCOMMITTED_VARIABLE]: JSON.stringify(build.uncommitted),
    // A copy without history; a performance row over budget is measured beside a commit exported from here.
    ...build.source && { MAKO_BUILD_SOURCE: build.source },
    ...build.changed && { [UPDATE_CHANGED_VARIABLE]: build.changed },
    // Stamped into the bundle (`makoBuild.from`, `makoBuild.automatic`), so the installed app says how it was made.
    ...build.from && { [BUILD_FROM_VARIABLE]: build.from },
    ...build.automatic && { [BUILD_AUTOMATIC_VARIABLE]: "1" },
  }
}

/** What the performance check alone sees on top: where its verdicts go, and the gross line. */
export function performanceEnvironment(verdicts: string): NodeJS.ProcessEnv {
  return { [PERFORMANCE_VERDICT_VARIABLE]: verdicts, [PERFORMANCE_ALLOWED_VARIABLE]: String(UPDATE_PERFORMANCE_ALLOWED) }
}

/** Write `UPDATE_CHANGED_VARIABLE`'s file into `folder`, answering its path. */
export async function writeChanged(folder: string, paths: string[]): Promise<string> {
  const file = join(folder, "changed.txt")
  await writeFile(file, paths.map((path) => `${path}\n`).join(""), { mode: 0o600 })
  return file
}

const scripts = z.lazy(() => z.object({ scripts: z.record(z.string(), z.string()) }))

/** The standalone suite also works on older checkouts with only the full performance script. */
export async function performanceScript(checkout: string): Promise<string> {
  const listed = scripts.parse(JSON.parse(await readFile(join(checkout, "package.json"), "utf8"))).scripts
  return UPDATE_CHECKS.performance in listed ? UPDATE_CHECKS.performance : LEGACY_PERFORMANCE
}
