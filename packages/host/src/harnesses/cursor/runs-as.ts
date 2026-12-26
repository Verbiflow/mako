import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Cursor: `cursor-agent`, or `agent`, the name its installer and its docs now give it (Grok's installer names one
 * `agent` too: each is told by the file the link names), or `cursor agent`, which the `cursor` its installer also puts
 * on the PATH runs it by (the editor's own `cursor` is no harness otherwise); or on Node a version's `index.js` (which
 * `cursor-agent` runs on the Node beside it) or the Cursor SDK's child (Mako's `cursor/sdk/child.js`); it signs in
 * with Cursor's variables.
 */
export const cursorRunsAs: HarnessRunsAs = {
  executables: ["cursor-agent", "agent"],
  launchers: [{ program: "cursor", subcommand: "agent" }],
  scripts: /[\\/](?:cursor[\\/]sdk[\\/]child\.[cm]?js|cursor-agent[\\/]versions[\\/][^\\/]+[\\/]index\.js)$/,
  folders: [{ variable: "CURSOR_CONFIG_DIR", inHome: [".cursor"] }, { variable: "CURSOR_DATA_DIR", inHome: [".cursor"] }],
  // Without it the Cursor SDK reads a key from /run/cursor/secrets, outside any home (cursor/sdk/ambient-keys.ts).
  noAccount: [{ variable: "CURSOR_API_KEY_FILE", kind: "value", value: "/dev/null" }],
  accountVariables: /^CURSOR_/i,
}
