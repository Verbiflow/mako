import type { LayerAdapter } from "../../contracts/mako-layer.js"
import { CURSOR_VOCABULARY } from "@mako/sessions/harnesses"
import { bearerServers, spawnsRemoved } from "../mako-layer.js"

export interface CursorLayerFragment {
  /** Mako's servers for the agent's `mcpServers`, beside the person's own. */
  servers: Record<string, { type: "http"; url: string; headers: Record<string, string> }>
  /** `disallowedTools: ["task"]` on every create and resume, read as the agent opens; the SDK keeps no exclusion on the agent. */
  noTask(): true | undefined
}

export const cursorLayer: LayerAdapter<CursorLayerFragment> = {
  harness: "cursor",
  capabilities: {
    instructions: { kind: "fallback", via: "prompt-note", loses: "they arrive in Mako's note ahead of the person's message, in the user's voice, whole once per transcript and then only as they change; the SDK's `systemPrompt` replaces Cursor's own prompt, so Mako never uses it" },
    toolServing: { kind: "native", via: "http-mcp", how: "the agent's `mcpServers`, the grant as a bearer header", inUse: true, verified: { version: "1.4.1", how: "the SDK's local agent, given this adapter's servers and a stand-in for Cursor's service (as `harness:self-report` runs it), connected to both and sent their tools and the mako server's instructions in its request context, 2026-12-02; Cursor's model sits behind its service, so `harness:layer` has no sealed run of it" } },
    environment: { kind: "native", via: "process-env", how: "the SDK child's environment, which its shell inherits", inUse: true },
    removal: { kind: "native", via: "tool-list", how: "`disallowedTools` (deny wins over `tools`; main loop only); today only `task`, on every Thread with `agents_start`", inUse: true },
    interception: { kind: "native", via: "shell-guard", how: "the SDK child's shell spawn guard; tools other than the shell fall back to words", inUse: true },
    subagents: { kind: "fallback", via: "words", loses: "Cursor curates its own `task` subagents; the instructions say when to start a Fin" },
    hooks: { kind: "native", via: "config-hooks", how: "the SDK's run events, and the project's `.cursor/hooks.json` through `settingSources`", inUse: true },
    projectInstructions: { reads: CURSOR_VOCABULARY.concepts.instructions, via: "block" },
    personSetup: "kept",
  },
  apply(layer, conversation) {
    const servers: CursorLayerFragment["servers"] = {}
    for (const { name, url, authorization } of bearerServers(layer))
      servers[name] = { type: "http", url, headers: { Authorization: authorization } }
    return {
      servers,
      noTask: () => spawnsRemoved(layer, "cursor", "disallowedTools task", conversation) || undefined,
    }
  },
}
