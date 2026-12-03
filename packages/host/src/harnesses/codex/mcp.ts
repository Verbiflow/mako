import { join } from "node:path"
import { inEveryAncestor, type ProviderMcpSource } from "../../tools/index.js"
import { codexHome } from "./accounts.js"
import { codexExecutableCandidates } from "./executable.js"

export const codexMcpSource: ProviderMcpSource = {
  provider: "codex",
  readFormat: "named-map-or-list",
  // Mako's own copy, as a launch runs it (`docs/pinned-harness-builds.md`): never the person's install in a host.
  command: (env) => codexExecutableCandidates(env)[0] ?? null,
  // Codex keeps a remote server's OAuth itself, and asks for it in these words ("Run `codex mcp login <server>`").
  login: (server) => ({ kind: "command", args: ["mcp", "login", "--", server] }),
  userFiles: () => [],
  workspaceFiles: () => [],
  // A trusted project's `.codex/config.toml` is found from any folder below it.
  cliList: {
    declared: { table: "mcp_servers", user: (env) => join(codexHome(env), "config.toml") },
    inputs: (env, cwd) => [join(codexHome(env), "config.toml"), ...inEveryAncestor(cwd, ".codex/config.toml")],
  },
  // Codex gives Mako's own servers fifteen minutes (mcp-runtime.ts).
  callWaitMs: 10 * 60_000,
  write: {
    kind: "cli",
    scopes: "user",
    args(definition, _scope, environment) {
      if (definition.transport === "stdio") {
        const envArgs = Object.entries(environment).flatMap(([name, value]) => [
          "--env",
          `${name}=${value}`,
        ])
        return [
          "mcp",
          "add",
          ...envArgs,
          definition.name,
          "--",
          definition.command ?? "",
          ...(definition.args ?? []),
        ]
      }
      return ["mcp", "add", definition.name, "--url", definition.url ?? ""]
    },
  },
}
