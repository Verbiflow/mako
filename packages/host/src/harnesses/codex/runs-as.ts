import type { HarnessRunsAs } from "../sealed-launch.js"

/** Codex: `codex`; its folder is `CODEX_HOME`; it signs in with OpenAI's variables and its own. */
export const codexRunsAs: HarnessRunsAs = {
  executables: ["codex"],
  folders: [{ variable: "CODEX_HOME", inHome: [".codex"] }],
  accountVariables: /^(?:CODEX_|OPENAI_)/i,
}
