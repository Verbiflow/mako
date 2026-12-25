import { readFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { z } from "zod"

/**
 * The variables a program finds its home and its harness's folder from, each of which a sealed home must name inside
 * itself. Node and most CLIs take the home from `USERPROFILE` on Windows and their settings from `APPDATA` and
 * `LOCALAPPDATA`; left unset there, each falls back to the person's own profile. Codex and Grok take their home from
 * the system's profile folder on Windows, whatever `USERPROFILE` says, unless `CODEX_HOME` and `GROK_HOME` name it.
 */
export const PROFILE_VARIABLES = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "GROK_HOME"] as const
/** The system's own of them, which every program reads; the rest name a harness's folder. */
export const SYSTEM_PROFILE = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] as const satisfies readonly (typeof PROFILE_VARIABLES)[number][]

const Declared = z.object({
  folders: z.array(z.object({ variable: z.string(), named: z.boolean().optional() })),
  noAccount: z.array(z.object({ variable: z.string(), kind: z.string() })),
})
const declared = Declared.parse(JSON.parse(readFileSync(join(import.meta.dirname, "harness-seal.json"), "utf8")))

/**
 * Folders a harness reads from the environment when they're set, as each declares them (its `runsAs.folders` and
 * `noAccount` folders, through `harness-seal.json`), which a sealed home leaves to default under `HOME` but must not
 * let point outside it: every one but the XDG folders and those a launch names (`PROFILE_VARIABLES`).
 */
export const HARNESS_FOLDERS: readonly string[] = [
  ...declared.folders.filter(({ variable, named }) => !named && !variable.startsWith("XDG_")).map(({ variable }) => variable),
  ...declared.noAccount.filter(({ kind }) => kind === "home").map(({ variable }) => variable),
].sort()

/** `PROFILE_VARIABLES` for `home`, set on every platform so a home sealed on macOS or Linux is sealed on Windows too. */
export function profileEnv(home: string) {
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    // Codex refuses a CODEX_HOME that doesn't exist: callers make it.
    CODEX_HOME: join(home, ".codex"),
    GROK_HOME: join(home, ".grok"),
  } satisfies Record<(typeof PROFILE_VARIABLES)[number], string>
}

export function inside(path: string, folder: string): boolean {
  const from = relative(resolve(folder), resolve(path))
  return !isAbsolute(from) && from !== ".." && !from.startsWith(`..${sep}`)
}
