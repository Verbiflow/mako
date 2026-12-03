import { join } from "node:path"
import { grokHome } from "@mako/sessions"
import {
  inEveryAncestor,
  scopedMcpWriteArgs,
  type ProviderMcpSource,
} from "../../tools/index.js"
import { grokExecutable } from "./executable.js"

export const grokMcpSource: ProviderMcpSource = {
  provider: "grok",
  readFormat: "named-map-or-list",
  // Mako's own copy, as a launch runs it (`docs/pinned-harness-builds.md`): never the person's install in a host.
  command: (env) => grokExecutable(env),
  userFiles: () => [],
  workspaceFiles: () => [],
  cliList: {
    declared: { table: "mcp_servers", user: (env) => join(grokHome(env), "config.toml") },
    inputs: (env, cwd) => [join(grokHome(env), "config.toml"), ...inEveryAncestor(cwd, ".grok/config.toml")],
  },
  write: { kind: "cli", scopes: "both", args: scopedMcpWriteArgs },
}
