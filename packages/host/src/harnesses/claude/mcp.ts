import { homedir } from "node:os"
import { join } from "node:path"
import type { ProviderMcpSource } from "../../tools/index.js"
import { claudeRuntime } from "./runtime.js"

export const claudeMcpSource: ProviderMcpSource = {
  provider: "claude",
  // A claude.ai connector is signed in on claude.ai, where the account keeps it; Claude Code names it "claude.ai <name>".
  login: (server) => (server.startsWith("claude.ai ") ? { kind: "page", url: "https://claude.ai/settings/connectors" } : undefined),
  readFormat: "named-map",
  // The build sessions run (the Agent SDK's, else Mako's copy), never the person's install in a host.
  command: (env) => claudeRuntime(env)?.executable ?? null,
  // Claude Code keeps `.claude.json` inside CLAUDE_CONFIG_DIR, which Mako sets
  // only for an account it keeps; the default account's folder is ~/.claude
  // and its `.claude.json` sits beside that folder, in the home.
  userFiles: (account) => [
    account.dir && account.dir !== join(homedir(), ".claude") ? join(account.dir, ".claude.json") : join(homedir(), ".claude.json"),
  ],
  workspaceFiles: (cwd) => [join(cwd, ".mcp.json")],
  cliList: null,
  // Mako's own servers are given MAKO_TOOL_TIMEOUT_MS in sdk-options.ts; without it Claude Code ends a call after 60 seconds.
  callWaitMs: 10 * 60_000,
  write: { kind: "file", format: { root: ["mcpServers"], command: "string", remote: "transport" } },
}
