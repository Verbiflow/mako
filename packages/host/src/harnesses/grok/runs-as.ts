import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Grok: `grok` (a version's file, `grok-1.0.88`, as its installer keeps them); its folder is `GROK_HOME`, which a launch
 * names, as Mako's host does rather than trust Grok to read `USERPROFILE` on Windows; it signs in and finds its model
 * through xAI's variables and its own.
 */
export const grokRunsAs: HarnessRunsAs = {
  executables: ["grok"],
  installs: /[\\/]grok-\d[^\\/]*$/,
  folders: [{ variable: "GROK_HOME", inHome: [".grok"], named: true }],
  accountVariables: /^(?:XAI_|GROK_)/i,
}
