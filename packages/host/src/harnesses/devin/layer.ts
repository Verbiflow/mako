import type { LayerCapabilities } from "../../contracts/mako-layer.js"
import { DEVIN_VOCABULARY } from "@mako/sessions/harnesses"

/** How Devin takes the Mako layer, through Mako's ACP driver (`acpLayer`). */
export const DEVIN_LAYER: LayerCapabilities = {
  instructions: { kind: "fallback", via: "prompt-note", loses: "they arrive in Mako's note ahead of the person's message, in the user's voice, whole once per transcript and then only as they change: ACP has no slot of its own for them" },
  toolServing: { kind: "native", via: "http-mcp", how: "MCP servers in the launch's own `mcp_config.json`, the grant as a bearer header", inUse: true, verified: { version: "3000.16.11", how: "`npm run harness:layer`, 2026-12-02: its model was offered both servers and its call reached Mako's server" } },
  environment: { kind: "native", via: "process-env", how: "the `devin acp` process's environment, which its commands inherit", inUse: true, verified: { version: "3000.16.11", how: "`npm run harness:layer`, 2026-12-02: its shell had the Thread's values and Git's `core.hooksPath`" } },
  removal: { kind: "native", via: "config-switch", how: "`subagents_enabled: false` in the launch's copy of the person's `config.json` would take out spawning; Mako refuses `run_subagent` per call instead, so the model reads where the work goes", inUse: false },
  interception: { kind: "native", via: "pre-tool-hook", how: "hooks appended to the person's own in the launch's copy of `config.json`, posting each call to Mako, `run_subagent` included", inUse: true },
  subagents: { kind: "fallback", via: "words", loses: "Devin declares no agents Mako can define; the instructions say when to start a Fin" },
  hooks: { kind: "native", via: "config-hooks", how: "hooks in the launch's own config folder", inUse: true },
  projectInstructions: { reads: DEVIN_VOCABULARY.concepts.instructions, via: "block" },
  personSetup: "kept",
  serverInstructions: { kind: "unread", reason: "`mcp_list_servers` gives the model each server's name only: in 29 stored Devin CLI 3000.10.23 rows the `mako` instructions never reached it (2026-11-17 audit)" },
}
