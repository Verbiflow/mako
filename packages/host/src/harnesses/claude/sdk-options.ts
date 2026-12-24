import type { Options } from "@anthropic-ai/claude-agent-sdk"
import type { ClaudeSdkConfiguration } from "./sdk-driver.js"
import { acpMcpServers, MAKO_TOOL_TIMEOUT_MS, ownStdioServers, throughMakoEndpoint } from "../../tools/index.js"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import type { AdmittedStartOptions } from "../live-driver.js"
import { applyLayerEnvironment, layerOf } from "../mako-layer.js"
import { claudeLayer } from "./layer.js"
import { CLAUDE_FIN_AGENT, CLAUDE_FIN_DEFINITION } from "./routing.js"
import { ClaudeModeSchema, ClaudeTuningSchema } from "./input.js"
import { claudeRuntime } from "./runtime.js"
import type { ProviderLaunchTrace } from "../provider-launch.js"
import { ruleFolder } from "../../base/host-environment.js"
import { claudeThreadPlugin } from "./thread-plugin.js"
import { claudeMcpSource } from "./mcp.js"

/**
 * `attachments`: where Mako stages a prompt's files (`stagedAttachmentsFolder`), outside the project, where Claude Code
 * asks before every read at Ask (checked on 2.1.334 against the scripted model: `attached-read`). A read rule for that
 * folder alone, `Read(//<folder>/**)`, lets it read them unasked; it grants no edit, and the person's own deny and
 * ask rules still win over it.
 */
export async function claudeSdkOptions(
  cwd: string,
  input: Omit<AdmittedStartOptions, "emit" | "observeUsage" | "trace">,
  trace: ProviderLaunchTrace,
  attachments?: string
): Promise<ClaudeSdkConfiguration> {
  const { env, account } = input.accountLaunch
  applyLayerEnvironment(env, input)
  const runtime = trace.sync("runtime-discovery", () => claudeRuntime(env))
  if (env.CLAUDE_CODE_EXECUTABLE && !runtime)
    throw new Error("The configured Claude Code executable is unavailable")
  const tuning = ClaudeTuningSchema.parse(input.tuning?.options ?? {})
  const initialMode = ClaudeModeSchema.safeParse(input.modeId)
  const layer = claudeLayer.apply(layerOf(input), input.conversationId)
  const agentTeams = layer.agentTeams(tuning.agentTeams)
  if (agentTeams !== undefined) env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = agentTeams
  // Without it, `/code-review` reports its findings only as prose; with it,
  // the review runs inline and reports them through `ReportFindings`.
  env.CLAUDE_CODE_REPORT_FINDINGS = "1"
  if (!input.mcpSnapshot)
    throw new Error("The host did not provide MCP discovery")
  const snapshot = await trace.step("mcp-preparation", input.mcpSnapshot)
  const mcpServers: NonNullable<Options["mcpServers"]> = {}
  // Each one projected from another harness's file that runs a process is on Mako's endpoint, started on its first call.
  for (const server of await throughMakoEndpoint(acpMcpServers(
    snapshot,
    "claude",
    ["stdio", "http"]
  ), input.conversationTools, env)) {
    if ("command" in server) {
      mcpServers[server.name] = {
        type: "stdio",
        command: server.command,
        args: server.args,
        env: Object.fromEntries(
          server.env.map(({ name, value }) => [name, value])
        ),
      }
    } else if (server.type === "http") {
      mcpServers[server.name] = {
        type: "http",
        url: server.url,
        headers: Object.fromEntries(
          server.headers.map(({ name, value }) => [name, value])
        ),
      }
    }
  }
  const tools = input.conversationTools
  // The person's own stdio servers in Claude Code's file: Mako's endpoint serves each under its name, started on the
  // agent's first call, so a session that never calls one holds no copy of it (a server Mako names here replaces the
  // file's: checked on 2.1.356). Claude Code reads no `disabled` of a server's own, so one Mako shows off, or one
  // waiting after failed starts, is denied by name and never starts.
  const own = await ownStdioServers(snapshot, "claude", claudeMcpSource.readFormat)
  for (const server of tools?.stdio ? own.handed : []) {
    const url = await tools!.stdio!({ ...server, env })
    if (url) mcpServers[server.name] = { type: "http", url, headers: { Authorization: `Bearer ${tools!.token}` } }
  }
  Object.assign(mcpServers, layer.servers)
  const primer = input.primer !== false
  const inProcess = primer && input.inProcessMako !== false ? tools?.makoServer : undefined
  if (inProcess && tools?.makoUrl)
    mcpServers[MAKO_THREAD_SERVER] = { type: "sdk", name: MAKO_THREAD_SERVER, instance: await inProcess(), timeout: MAKO_TOOL_TIMEOUT_MS }
  const appended = layer.append
  const staged = ruleFolder(attachments)
  // The Thread's own skills and the project's in `.agents/skills`, which Claude Code doesn't read, as Mako's plugin.
  const threadData = primer && tools?.makoUrl ? input.threadEnvironment?.threadDataDir : undefined
  const plugin = threadData ? await claudeThreadPlugin(threadData, cwd) : undefined
  // Asked only where the person drives the Thread and keeps suggestions on: a Fin's turns would spend on nothing.
  const promptSuggestions = (await input.promptSuggestions?.().catch(() => false)) === true
  return { account, ...plugin && threadData && { skills: async () => void (await claudeThreadPlugin(threadData, cwd)) }, options: {
    cwd,
    env,
    // Native approval observation requires the SDK to choose its own build.
    pathToClaudeCodeExecutable:
      runtime && runtime.kind !== "bundled" ? runtime.executable : undefined,
    resume: input.fork?.nativeId ?? input.resume,
    sessionId: input.fork || !input.resume ? input.conversationId : undefined,
    forkSession: input.fork ? true : undefined,
    resumeSessionAt: input.fork?.runId,
    model: input.tuning?.model,
    effort: tuning.effort,
    // The launch tier, when one was chosen. The bypass capability is always
    // granted at launch so a later switch to Full access through
    // setPermissionMode is accepted; the mode itself stays explicit.
    permissionMode: initialMode.success ? initialMode.data : undefined,
    allowDangerouslySkipPermissions: true,
    ...staged?.startsWith("/") && { allowedTools: [`Read(/${staged}/**)`] },
    // Mako credits itself on agents' commits and pull requests (`git/commit-attribution.ts`), so Claude Code adds no
    // `Co-Authored-By: Claude`, "Generated with Claude Code" or session link of its own, whatever the person's own
    // settings say: flag settings rank above theirs. The object form, and `includeCoAuthoredBy`, are what a configured
    // older build reads.
    settings: { attribution: { commit: "", pr: "", sessionUrl: false }, includeCoAuthoredBy: false, ...tuning.fast !== undefined && { fastMode: tuning.fast }, ...own.off.length && { deniedMcpServers: own.off.map((serverName) => ({ serverName })) } },
    // These settings hold no credential, so the command line (`--settings`) is safe, and every build reads it, a
    // configured older one too. Said outright: SDK 0.3.346 warns once a process when it's unset beside
    // spawnClaudeCodeProcess, and a later SDK moves the default to stdin.
    settingsDelivery: "argv",
    settingSources: ["user", "project", "local"],
    systemPrompt: { type: "preset", preset: "claude_code", ...appended && { append: appended } },
    ...primer && tools?.makoUrl && { agents: { [CLAUDE_FIN_AGENT]: CLAUDE_FIN_DEFINITION } },
    mcpServers,
    ...plugin && { plugins: [{ type: "local" as const, path: plugin, skipMcpDiscovery: true }] },
    // Over stdin, in the initialize request: on the command line (`--mcp-config`) every user of the machine could read
    // a server's env and headers, the Authorization of Mako's own computer server among them. The SDK's own build and
    // the one Mako installs are the SDK's version, which reads it; a configured executable may be older, and an older
    // one exits at an option it doesn't know, so it keeps the command line.
    mcpServersDelivery: runtime?.kind === "configured" ? "argv" : "initialize",
    includePartialMessages: true,
    // A `prompt_suggestion` after each turn's result (`promptSuggestions` `pushed`), which the driver passes on.
    ...promptSuggestions && { promptSuggestions: true },
    // Claude Code names a session itself only when it is given no title, and
    // a title it is given reads back as a rename that no later name replaces.
    // So the first prompt's cut stays Mako's, and only a chosen title is sent.
    title: input.placeholderTitle ? undefined : input.title,
  } }
}
