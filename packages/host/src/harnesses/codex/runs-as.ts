import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Codex: `codex`, or npm's `codex.js` on Node; its folder is `CODEX_HOME`, which a launch names, since Codex on Windows
 * otherwise takes the system's profile folder whatever `USERPROFILE` says; it signs in with OpenAI's variables and its own.
 */
export const codexRunsAs: HarnessRunsAs = {
  executables: ["codex"],
  scripts: /[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/,
  // CODEX_SQLITE_HOME holds its state, not its sign-in; Mako's host names it on Windows (codex/accounts.ts).
  folders: [{ variable: "CODEX_HOME", inHome: [".codex"], named: true }, { variable: "CODEX_SQLITE_HOME", inHome: [".codex"] }],
  accountVariables: /^(?:CODEX_|OPENAI_)/i,
}
