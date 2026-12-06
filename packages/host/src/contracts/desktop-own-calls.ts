import type { HostChannel } from "./host-call-inputs.js"

/**
 * The calls Electron's main process answers or acts on itself besides the client calls (`CLIENT_CALLS`), so reads the
 * arguments of: the crash readers and reports, which must work while the host is down; the native folder chooser; a
 * window's draft saved as the app quits; and a preview's desk page and frames, which main captures and reads beside
 * the host. Main checks these calls' arguments with their schemas (`desktop-call-inputs.ts`, generated from the
 * host's handlers like the host's own) and forwards every other call as the window sent it, for the host to check:
 * the host is the one authority on what a call may carry. Before, main parsed every call against the whole table,
 * the largest file it loaded at start, and the host parsed them again.
 */
export const DESKTOP_OWN_CALLS = [
  "mako:report-crash",
  "mako:crashes",
  "mako:crashes-dir",
  "mako:clear-crashes",
  "mako:pick-folder",
  "mako:shutdown-ack",
  "mako:control-preview-page",
  "mako:control-preview-frame",
] as const satisfies readonly HostChannel[]
