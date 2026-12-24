import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Codex: `codex`, or npm's `codex.js` on Node; its folder is `CODEX_HOME`, which a launch names, since Codex on Windows
 * otherwise takes the system's profile folder whatever `USERPROFILE` says; it signs in with OpenAI's variables and its own.
 */
export const codexRunsAs: HarnessRunsAs = {
  executables: ["codex"],
  scripts: /[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/,
  folders: [{ variable: "CODEX_HOME", inHome: [".codex"], named: true }],
  accountVariables: /^(?:CODEX_|OPENAI_)/i,
}
