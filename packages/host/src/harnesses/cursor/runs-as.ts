import type { HarnessRunsAs } from "../sealed-launch.js"

/** Cursor: `cursor-agent`, or the Cursor SDK's child on Node (Mako's `cursor/sdk/child.js`); it signs in with Cursor's variables. */
export const cursorRunsAs: HarnessRunsAs = {
  executables: ["cursor-agent"],
  scripts: /[\\/]cursor[\\/]sdk[\\/]child\.[cm]?js$/,
  folders: [],
  accountVariables: /^CURSOR_/i,
}
