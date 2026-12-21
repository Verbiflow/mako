import { BUILD_HOOK_SECONDS, buildWaitUrl } from "../../contracts/build-gate.js"
import type { JsonObject } from "../../contracts/json.js"
import type { RoutedThread } from "../../contracts/native-routing.js"
import { hostLog } from "../../base/host-log.js"
import { onWindows } from "../../base/platform.js"
import { windowsCurl } from "../../base/system-tools.js"
import { layerOf } from "../mako-layer.js"
import { codexHookHash, codexHookKey } from "./authoring.js"
import { codexLayer } from "./layer.js"

/** What `thread/start`, `thread/resume` and `thread/fork` carry in `config` for native routing (`codexLayer`). */
export function codexRoutingConfig(conversation: string, routing: (() => RoutedThread) | undefined): JsonObject {
  return codexLayer.apply(layerOf({ nativeRouting: routing }), conversation).config()
}

/** Where Codex's own hook for a call posts it (`/calls/before` on the conversation server), and the grant it posts with. */
export interface CodexCallGate {
  url: string
  token: string
}

/**
 * The calls Mako's hook is registered for: Codex's shell (`Bash` covers `exec_command`, direct and in code mode), its
 * file edits (`apply_patch`), and every MCP tool (`mcp__<server>__<tool>`: its bundled browser and computer servers,
 * Mako's own and the person's, any of which may write), so a turn's checkpoint can hold each; which wait is the
 * gate's (`hookMayWrite`). A name list of letters, digits, `_` and `|` matches exactly in Codex's matcher; the other is
 * a pattern. `write_stdin` into a running command runs no hook at all (Codex: it continues a command that already
 * ran its hook as `Bash`), so a turn holds no writes while one runs (`firstWrite.openCommands`).
 */
const CODEX_GATED = ["Bash|apply_patch", "^mcp__.*$"] as const

/**
 * Where Codex files the trust of a hook in the session's own config layer: a path that names no file, resolved from the
 * root of the disk, which on Windows is `C:\`. A hook whose trust is filed anywhere else never runs, and nothing says so.
 */
const sessionFlags = (windows: boolean) => windows ? "C:\\<session-flags>\\config.toml" : "/<session-flags>/config.toml"

/**
 * The hook's words for the shell Codex runs them in: the session's own. On a Mac and Linux that is `sh`'s family. On
 * Windows it is PowerShell, or cmd.exe where the session has no shell, so the line is one both read alike: only double
 * quotes, the lone `@-` quoted (PowerShell can't parse it bare), and Windows' curl by its whole path, since `curl` is
 * another command's alias in PowerShell and cmd.exe looks for a bare name in the project first.
 */
function postLine(gate: CodexCallGate, url: string, seconds: number, windows: boolean): string {
  const quoted = (text: string) => windows ? `"${text}"` : `'${text.replaceAll("'", "'\\''")}'`
  return `${windows ? windowsCurl() : "curl"} -s -m ${seconds} -X POST --data-binary ${windows ? quoted("@-") : "@-"} -H ${quoted(`Authorization: Bearer ${gate.token}`)} ${quoted(url)}`
}

/**
 * What `thread/start`, `thread/resume` and `thread/fork` carry in `config`
 * for native calls: a PreToolUse command hook per gated tool, posting the
 * call to Mako, and its trust in the same layer, so nothing is written to
 * the person's Codex home and their own untrusted hooks stay off. Proven on
 * 0.164.0 and 0.166.0 against a scripted model (2026-11-03): a deny is what
 * the model reads (`Command blocked by PreToolUse hook: …`) and the command
 * never runs; a note without a decision arrives as a developer message. A
 * hook that can't reach Mako fails, and the call goes on. The shell's hook
 * may be held while a build waits for its slot: Codex gives a PreToolUse
 * hook the timeout it's configured with (600 s by default, uncapped), so
 * the bound is the lane's, not Codex's. On Windows both the hook's words and
 * where its trust is filed are Windows' own; `scripts/test-codex-gate-live.ts`
 * checks on each platform that the hook runs, on 0.177.4 there (2026-12-21).
 */
export function codexCallsConfig(conversation: string, gate: CodexCallGate | undefined, windows = onWindows()): JsonObject {
  if (!gate) return {}
  const post = (url: string, seconds: number) => ({ type: "command", command: postLine(gate, url, seconds, windows), timeout: seconds + 2 })
  // The shell's hook may be held while a build waits for room (`BuildGate`), so it says how long and waits that long.
  const handlers = [post(buildWaitUrl(gate.url), BUILD_HOOK_SECONDS), post(gate.url, 8)]
  const layer = sessionFlags(windows)
  const state: JsonObject = {}
  const groups = CODEX_GATED.map((matcher, group) => {
    const handler = handlers[group]!
    const hash = codexHookHash("PreToolUse", matcher, handler)
    if (hash) state[codexHookKey(layer, { sourceId: layer, event: "PreToolUse", group, handler: 0 })] = { trusted_hash: hash }
    return { matcher, hooks: [handler] }
  })
  hostLog("routing", "native calls gated", { harness: "codex", via: "session-flags PreToolUse", conversation })
  return { hooks: { PreToolUse: groups, state } }
}
