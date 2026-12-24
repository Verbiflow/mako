import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Cursor: `cursor-agent`, or on Node a version's `index.js` (which `cursor-agent` runs on the Node beside it) or the
 * Cursor SDK's child (Mako's `cursor/sdk/child.js`); it signs in with Cursor's variables.
 */
export const cursorRunsAs: HarnessRunsAs = {
  executables: ["cursor-agent"],
  scripts: /[\\/](?:cursor[\\/]sdk[\\/]child\.[cm]?js|cursor-agent[\\/]versions[\\/][^\\/]+[\\/]index\.js)$/,
  folders: [],
  accountVariables: /^CURSOR_/i,
}
