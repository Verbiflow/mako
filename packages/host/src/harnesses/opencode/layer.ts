import type { LayerAdapter } from "../../contracts/mako-layer.js"
import { OPENCODE_VOCABULARY } from "@mako/sessions/harnesses"
import { bearerServers } from "../mako-layer.js"

interface OpenCodeLayerFragment {
  /** Mako's servers as `mcp.add` takes them, beside the person's own. */
  servers: Array<{ name: string; config: { type: "remote"; url: string; headers: Record<string, string>; oauth: false } }>
}

export const opencodeLayer: LayerAdapter<OpenCodeLayerFragment> = {
  harness: "opencode",
  capabilities: {
    instructions: { kind: "native", via: "instructions-file", how: "a file named in `OPENCODE_CONFIG_CONTENT`'s `instructions`, which OpenCode appends. Never an agent's `prompt`, which replaces the provider's own", inUse: true },
    instructionsStay: { version: "2.5.1", how: "`npx tsx scripts/prove-instructions-stay.ts`, 2026-12-21: after a compaction its next request held every line of the running launch's file" },
    toolServing: { kind: "native", via: "http-mcp", how: "`mcp.add` with a remote config, the grant as a bearer header; a plugin could serve them in-process", inUse: true, verified: { version: "2.4.3", how: "`npm run harness:layer`, 2026-12-02: its model was offered both servers and its call reached Mako's server" } },
    environment: { kind: "native", via: "process-env", how: "the OpenCode server process's environment, which its shell inherits", inUse: true, verified: { version: "2.4.3", how: "`npm run harness:layer`, 2026-12-02: its shell had the Thread's values and Git's `core.hooksPath`" } },
    removal: { kind: "native", via: "config-switch", how: "a deny on a permission, last in the agents Mako runs, in `OPENCODE_CONFIG_CONTENT`, drops a tool (the `subagent` permission drops `subagent`); none today, as Mako refuses `subagent` per call instead, so the model reads where the work goes", inUse: false },
    interception: { kind: "native", via: "plugin", how: "a plugin of Mako's named in `OPENCODE_CONFIG_CONTENT`, posting each call to Mako, `subagent` included", inUse: true },
    subagents: { kind: "native", via: "declared", how: "agent definitions in `OPENCODE_CONFIG_CONTENT`", inUse: false },
    hooks: { kind: "native", via: "plugin", how: "a plugin in the inline config", inUse: true },
    projectInstructions: { reads: OPENCODE_VOCABULARY.concepts.instructions, via: "instruction-paths" },
    personSetup: "kept",
  },
  apply(layer) {
    return {
      servers: bearerServers(layer).map(({ name, url, authorization }) => ({ name, config: { type: "remote", url, headers: { Authorization: authorization }, oauth: false } })),
    }
  },
}
