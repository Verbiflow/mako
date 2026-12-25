import { isAbsolute, join, relative, resolve, sep } from "node:path"

/**
 * The variables a program finds its home and its harness's folder from, each of which a sealed home must name inside
 * itself. Node and most CLIs take the home from `USERPROFILE` on Windows and their settings from `APPDATA` and
 * `LOCALAPPDATA`; left unset there, each falls back to the person's own profile. Codex and Grok take their home from
 * the system's profile folder on Windows, whatever `USERPROFILE` says, unless `CODEX_HOME` and `GROK_HOME` name it.
 */
export const PROFILE_VARIABLES = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "GROK_HOME"] as const
/** The system's own of them, which every program reads; the rest name a harness's folder. */
export const SYSTEM_PROFILE = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] as const satisfies readonly (typeof PROFILE_VARIABLES)[number][]

/**
 * Folders a harness definition reads from the environment when they're set (`packages/host/src/harnesses/*`), which
 * a sealed home leaves to default under `HOME` but must not let point outside it.
 */
export const HARNESS_FOLDERS = ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_SQLITE_HOME", "GEMINI_HOME", "CURSOR_DATA_DIR", "OPENCODE_CONFIG_DIR"] as const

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
