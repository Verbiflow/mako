import type { HarnessRunsAs } from "../sealed-launch.js"

/** Grok: `grok`; its folder is `GROK_HOME`; it signs in and finds its model through xAI's variables and its own. */
export const grokRunsAs: HarnessRunsAs = {
  executables: ["grok"],
  folders: [{ variable: "GROK_HOME", inHome: [".grok"] }],
  accountVariables: /^(?:XAI_|GROK_)/i,
}
