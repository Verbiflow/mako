import type { LayerCapabilities } from "../../contracts/mako-layer.js"
import { GROK_VOCABULARY } from "@mako/sessions/harnesses"

/** How Grok takes the Mako layer, through Mako's ACP driver (`acpLayer`). */
export const GROK_LAYER: LayerCapabilities = {
  instructions: { kind: "fallback", via: "prompt-note", loses: "they arrive in Mako's note ahead of the person's message, in the user's voice, whole once per transcript and then only as they change: ACP has no slot of its own for them" },
  toolServing: { kind: "native", via: "http-mcp", how: "`session/new` MCP servers, the grant as a bearer header", inUse: true, verified: { version: "1.0.98", how: "`npm run harness:layer`, 2026-12-02: its model was offered both servers and its call reached Mako's server" } },
  environment: { kind: "native", via: "process-env", how: "the `grok` ACP process's environment, which its commands inherit", inUse: true, verified: { version: "1.0.98", how: "`npm run harness:layer`, 2026-12-02: its shell had the Thread's values and Git's `core.hooksPath`" } },
  removal: { kind: "native", via: "environment-switch", how: "`GROK_SUBAGENTS=0` and `GROK_WORKFLOWS=0`, which take out spawning only; any other native tool falls back to interception", inUse: true },
  interception: { kind: "native", via: "client-hook", how: "ACP client hooks in the session's `_meta`, answered in Mako's process", inUse: true },
  subagents: { kind: "fallback", via: "words", loses: "Grok declares no agents Mako can define; the instructions say when to start a Fin" },
  hooks: { kind: "native", via: "client-hooks", how: "ACP client hooks Mako answers", inUse: true },
  projectInstructions: { reads: GROK_VOCABULARY.concepts.instructions, via: "block" },
  personSetup: "kept",
  serverInstructions: { kind: "cut", at: 2_047, reason: "Grok shows a server's instructions only up to about 2,047 characters, so the lines past that reach it in Mako's note" },
}
