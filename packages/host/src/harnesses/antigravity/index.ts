import { antigravityPinnedBuild } from "./pinned-build.js"
import { agyExecutable } from "./executable.js"
import { antigravityMcp, antigravityMcpEditing } from "./mcp.js"
import { antigravityProbe } from "./resume.js"
import { onWindows } from "../../base/platform.js"
import { homedir } from "node:os"
import { join } from "node:path"
import { makosOwn, TOOL_ROWS } from "../../contracts/harness-features.js"
import { cloudAvailable } from "../../contracts/cloud-placement.js"
import { createAcpLiveDriver } from "../acp-live-driver.js"
import { installHarness, lacks, notBuilt } from "../harness-definition.js"
import { byDefault, harnessLacks, implemented, makoLacks } from "../live-capabilities.js"
import type { ProviderModule } from "../host.js"
import { antigravityInstall } from "./install.js"
import { ANTIGRAVITY_VERSIONS } from "./versions.js"
import { antigravityAccounts } from "./accounts.js"
import { antigravityAcp as acp } from "./acp.js"
import { antigravityProfile } from "./profile.js"
import { antigravityUsageHistory } from "./usage-history.js"
import { antigravityModelEndpoint } from "./model-endpoint.js"
import { antigravityRunsAs } from "./runs-as.js"

const skillRoot = (folder: string) => join(process.env.GEMINI_HOME || join(homedir(), ".gemini"), folder, "skills")
export const installAntigravity: ProviderModule = (host, context) => {
  const install = antigravityInstall()
  return installHarness(host, {
    provider: acp.provider,
    presentation: { mark: {
      viewBox: "0 0 24 24", tint: "#4285F4",
      paths: [{ d: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" }],
    } },
    diagnostics: { sdk: "@agentclientprotocol/sdk" },
    usage: {
      context: implemented("The used tokens in an ACP usage update."),
      window: implemented("The context size in the same update."),
      compaction: byDefault("agy sends no usage update for its /compact, and its store's checkpoint counts the summary call's tokens, not the context it left. The next reply's update measures it (the compaction pair)."),
      tokens: implemented("Token usage on the ACP prompt response, which counts the parent conversation's calls only; each subagent's and workflow agent's calls are read from its own conversation in agy's store while the session runs."),
      cost: harnessLacks("Antigravity reports token counts without a billed amount."),
      missedCalls: harnessLacks("agy's usage updates and prompt replies never say they left a call out."),
      resetCredits: makoLacks("Mako does not read Google reset credits."),
      balance: makoLacks("Mako does not read the Google billing balance."),
      limitSwitch: implemented("Each Google sign-in's five-hour and weekly quota for each model group from `agy usage --json` (the quota summary in the reply's `command.data`, as agy 1.5.22 printed it in a signed-in run T3 Code recorded), a sign-in Mako keeps read in a home of its own that links its sign-in; and a refused turn's quota or rate-limit error, with its window and reset where the error names them. A Gemini API key has no quota for agy to read."),
      toolSpend: harnessLacks("agy reports tokens per model call (`usage_update`, the prompt reply's `usage`, each step's usage in its store); its tool calls carry no tokens."),
    },
    rendering: {
      text: implemented("ACP `agent_message_chunk`s, as they stream."),
      thinking: implemented("ACP `agent_thought_chunk`s."),
      tools: implemented("ACP `tool_call` and `tool_call_update`s, named from its vocabulary."),
      toolOutput: implemented("A command it sent to the background, read from the task file agy writes as it runs (`AgyLiveFiles`), which no recording holds; a foreground command's output shows when it returns."),
    },
    models: {
      reasoning: implemented("The `effort` option (Thinking Level), from the session's config options."),
      fast: harnessLacks("A faster Gemini is a model of its own in the list (the Flash models), not an option."),
    },
    features: {
      goals: { mako: makosOwn() }, review: { mako: makosOwn() },
      sideQuestions: { mako: makoLacks("Mako does not open a separate Antigravity session for side questions.") },
      scheduledPrompts: { mako: makoLacks("Mako does not schedule Antigravity prompts.") },
      cloudRuns: { mako: makoLacks("This integration launches the local ACP agent.") },
      backgroundSessions: { mako: makosOwn() }, fileRewind: { mako: makosOwn() },
      worktrees: { mako: makosOwn() }, computerUse: { mako: makosOwn() }, notifications: { mako: makosOwn() },
      folderTrust: { mako: byDefault("The CLI applies its workspace configuration.") },
      editApprovals: { mako: makoLacks("The client returns an option from the agent's permission request.") },
      plugins: { mako: byDefault("Antigravity loads installed plugins.") },
      responseStyle: { mako: makoLacks("Mako does not set a response style.") },
      webSearch: { mako: TOOL_ROWS },
      imageGeneration: { mako: byDefault("The agent can report image generation as ACP tool calls.") },
      codeMode: { mako: makoLacks("Mako does not decode a separate code mode.") },
    },
    severalAccounts: {
      several: { kind: "supported", isolation: { kind: "login-only", via: "The terminal's Google sign-in in agy's default app data dir (`antigravity-cli`), and each Google sign-in, Gemini Enterprise sign-in, Agent Platform project or Gemini API key added in Mako in an `--app-data-dir` of its own (`MAKO_AGY_DATA_DIRECTORY`), where agy keeps that sign-in (`antigravity-oauth-token`, with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`), the settings it signs in by (`settings.json`'s `auth.type` and `gcp`) and its state; its `conversations`, `brain`, `annotations` and `implicit` link `antigravity-cli`'s (`ensureAgyAccountDirectory`). A launch while another agy runs in that folder runs in one beside it, `mako-antigravity-runs/<folder>/<n>`, every entry but its summaries, state and logs linked to the account's (`claimAgyRunDirectory`)." } },
      limits: {
        refusal: "A 429, `RESOURCE_EXHAUSTED` or `QUOTA_EXHAUSTED` error, its reset from `quotaResetTimeStamp`, in the Go map agy words its error with or in the JSON body it may give after it.",
        reading: "`agy usage --json` for each Google sign-in, per model group: a sign-in Mako keeps read in a home of its own whose `antigravity-cli` links its sign-in; a key has no plan to read.",
        scopes: "Each model group's quota is its own.",
        throttle: "A per-minute quota (its `quotaId`), or a reset only minutes off, is a throttle: waited out on the delivery steps with no other account offered, and the plan's once it outlives five minutes; an hourly or daily quota is the plan's (`limitKind`).",
      },
    },
    unique: [],
    acp, live: createAcpLiveDriver(acp, host, context), decoder: { provider: acp.provider, load: async () => (await import("../acp-decoder-source.js")).acpDecoderSource(acp) },
    profile: antigravityProfile(host.discovery, context.dataRoot), accounts: antigravityAccounts(host.accounts.root, context.secrets.secrets),
    skills: { provider: acp.provider, command: () => agyExecutable(), userRoots: () => [skillRoot("config"), skillRoot("antigravity-cli")],
      // A project's `.agents/skills` loads, `~/.agents/skills` doesn't (agy 1.5.22, `npm run harness:skills`, 2026-12-03).
      workspaceFolder: ".gemini", targetUserRoot: () => skillRoot("config"), readsUniversalRoot: false, readsUniversalWorkspace: true },
    skillEditing: { provider: acp.provider, route: "skill-registry", operations: ["import", "remove"] },
    cloud: cloudAvailable("Mako's pinned build of agy is in the machine image, and the person's Antigravity key is a sign-in the account gives its machines (`cloudSignIn`); a Google, Gemini Enterprise or Agent Platform sign-in stays on the Mac.", "The staging instructions proof of 2026-12-03 ran a cloud Thread of it on a machine from the image, its turns answered by the stand-in model."),
    modelEndpoint: antigravityModelEndpoint,
    runsAs: antigravityRunsAs,
    hooks: notBuilt("Mako does not edit Antigravity hooks."),
    commands: notBuilt("Antigravity supplies commands to the running session."),
    toolEditing: lacks("The runtime supplies native tools."),
    mcp: antigravityMcp,
    mcpEditing: antigravityMcpEditing,
    nativeRunner: notBuilt("Unattended work uses the ACP driver."),
    oneShot: notBuilt("Its ACP is its only headless form, and a call there is a whole agent session with tools. Its Threads are titled, and suggested a next prompt, through another harness's one-shot or the person's API key."),
    processProbe: antigravityProbe,
    usageHistory: antigravityUsageHistory(context.stores),
    artifactPreview: notBuilt("Mako does not collect the agent's brain directory."),
    connection: lacks("Sign-in uses the agent's own ACP authentication."),
    updates: { provider: acp.provider, binary: (env) => agyExecutable(env), pinned: antigravityPinnedBuild,
      // Tested is the build `builds` holds the files and digests of: the install and Update put exactly it in place.
      versions: ANTIGRAVITY_VERSIONS,
      install: install ? [install] : [],
      // Its own updater is the CLI itself, so Update is the verified install at `tested`, never the bare `agy`.
      native: install && { label: "Update Antigravity", installVersion: antigravityInstall, ownsPath: (path, env) => path === join(env?.HOME || env?.USERPROFILE || homedir(), ".local", "bin", onWindows() ? "agy.exe" : "agy") },
    },
  })
}
