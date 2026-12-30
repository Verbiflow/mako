import { parse, type ParseError } from "jsonc-parser"
import { z } from "zod"
import type { AccessTier } from "../../contracts/access.js"
import { ruleFolder } from "../../base/host-environment.js"

const Rule = z.lazy(() => z.looseObject({ action: z.string(), resource: z.string(), effect: z.enum(["ask", "allow", "deny"]) }))
const Agent = z.lazy(() => z.looseObject({ permissions: z.array(Rule).optional() }))
const Config = z.lazy(() => z.looseObject({ agents: z.record(z.string(), z.unknown()).optional() }))

function inlineConfig(env: NodeJS.ProcessEnv): z.infer<typeof Config> {
  const errors: ParseError[] = []
  const config = Config.parse(parse(env.OPENCODE_CONFIG_CONTENT || "{}", errors, { allowTrailingComma: true }))
  if (errors.length) throw new Error("OpenCode inline configuration contains invalid JSON.")
  return config
}

/** Native configuration only. OpenCode evaluates these rules and owns saved grants. */
export function configureOpenCodePermissions(env: NodeJS.ProcessEnv, access: AccessTier): void {
  if (access !== "ask" && access !== "edits" && access !== "full") return
  const config = inlineConfig(env)
  const permissions: z.infer<typeof Rule>[] = access === "full"
    ? [{ action: "*", resource: "*", effect: "allow" }]
    : [
        { action: "*", resource: "*", effect: "ask" },
        ...["read", "glob", "grep", "list", "question", "todoread", "todowrite"].map(action => ({ action, resource: "*", effect: "allow" as const })),
        ...(access === "edits" ? [{ action: "edit", resource: "*", effect: "allow" as const }] : []),
      ]
  // Agent-specific rules follow global rules in v2. Scope the selected preset
  // to Build so Plan and custom agents retain their own native policies.
  const build = Agent.default({}).parse(config.agents?.build)
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    ...config,
    agents: { ...config.agents, build: { ...build, permissions: [...(build.permissions ?? []), ...permissions] } },
  })
}

/** The agents Mako runs. Custom agents keep their own settings and use the call gate. */
const MAKO_AGENTS = ["build", "plan"]

/** Put the native spawn denial after even Full's wildcard grant, only in this server's inline configuration. */
export function excludeOpenCodeSpawns(env: NodeJS.ProcessEnv): void {
  const deny = ["subagent", "task"].map(action => ({ action, resource: "*", effect: "deny" as const }))
  appendAgentRules(env, deny)
}

function appendAgentRules(env: NodeJS.ProcessEnv, rules: z.infer<typeof Rule>[]): void {
  const config = inlineConfig(env)
  const agents = { ...config.agents }
  for (const name of MAKO_AGENTS) {
    const agent = Agent.default({}).parse(agents[name])
    agents[name] = { ...agent, permissions: [...(agent.permissions ?? []), ...rules] }
  }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, agents })
}

/**
 * Reads of the folder Mako stages a prompt's files in (`stagedAttachmentsFolder`), allowed in every agent Mako runs.
 * The folder is outside the project, where OpenCode 2.4.3 asks `external_directory` before its model's read of a
 * staged file at any tier but Full (`attached-read`), naming the folder as `<folder>/*`. One rule for that folder, last
 * so it holds at every tier; reads of any other folder outside the project still ask.
 */
export function configureOpenCodeAttachments(env: NodeJS.ProcessEnv, folder: string | undefined): void {
  const staged = ruleFolder(folder)
  if (!staged) return
  appendAgentRules(env, [{ action: "external_directory", resource: `${staged}/*`, effect: "allow" }])
}
