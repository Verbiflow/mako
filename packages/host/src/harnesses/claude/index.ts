import { claudePinnedBuild } from "./pinned-build.js"
import { installHarness, lacks } from "../harness-definition.js"
import { byDefault, harnessLacks, implemented, makoLacks } from "../live-capabilities.js"
import { makosOwn, native, shownAs, TOOL_ROWS } from "../../contracts/harness-features.js"
import { cloudAvailable } from "../../contracts/cloud-placement.js"
import { createClaudeCommands, createClaudeHooks, createClaudeMcpEditing } from "./authoring.js"
import type { ProviderModule } from "../host.js"
import { createClaudeLiveDriver } from "./live-driver.js"
import { withApiKeyAccounts } from "../api-key-accounts.js"
import { claudeKeyEnvironment, claudeAccountCapability } from "./accounts.js"
import { claudeMcpSource } from "./mcp.js"
import { claudeNativeRunner } from "./native-runner.js"
import { claudeOneShot } from "./one-shot.js"
import { claudeProcessProbe } from "./process-probe.js"
import { createClaudeProfileLoader } from "./profile.js"
import { claudeSkillSource } from "./skills.js"
import type { RuntimeUpdateSource } from "../update-source.js"
import { CLAUDE_VERSIONS } from "./versions.js"
import { claudeInstall, claudeRuntime, terminalClaudeExecutable } from "./runtime.js"
import { claudeUsageHistory } from "./usage-history.js"
import { claudePresentation } from "./presentation.js"
import { CLAUDE_AUTH_LOG } from "./auth-diagnostics.js"
import { localWords } from "@mako/protocol/computer-words"
import { claudeModelEndpoint } from "./model-endpoint.js"
import { claudeRunsAs } from "./runs-as.js"

export const installClaude: ProviderModule = (host, context) => installHarness(host, {
  provider: "claude",
  presentation: claudePresentation,
  diagnostics: { sdk: "@anthropic-ai/claude-agent-sdk", signInLog: CLAUDE_AUTH_LOG },
  usage: {
    context: implemented("The main agent's last call: what it read, cached or not, and wrote."),
    window: implemented("The answering model's `contextWindow` in each result's `modelUsage`."),
    compaction: implemented("The compact boundary's `post_tokens`."),
    tokens: implemented("Each result's session totals, less what the process had counted before."),
    cost: implemented("Each result's `total_cost_usd`, less what the process had counted before."),
    missedCalls: harnessLacks("Claude Code's results never say they left a call out."),
    resetCredits: implemented("Anthropic's usage endpoint lists the account's resets (`cedar_ember`) by kind, and the account's row or a limit's card claims one through `reset_rate_limits`."),
    balance: implemented("Prepaid usage credits and extra usage left beyond the plan, in Claude's usage report."),
    limitSwitch: implemented("Each account's 5-hour, weekly and per-model windows from Anthropic's usage endpoint, amended live by the stream's `rate_limit_event`, and a refused turn's rate-limit error."),
    toolSpend: harnessLacks("Claude Code reports tokens per API call, and one call reads every tool result before it, so no call's spend is one tool's. What MCP servers, skills and memory hold in the context is its context breakdown."),
  },
  rendering: {
    text: implemented("The Agent SDK's partial messages: each text delta as it streams."),
    thinking: implemented("Its thinking blocks, as deltas, where the model returns them."),
    tools: implemented("Each `tool_use` block, its input streamed, and the `tool_result` that answers it."),
    toolOutput: harnessLacks("Claude Code hands a command's output back only when it returns; its `tool_progress` messages carry the time elapsed, no output."),
  },
  models: {
    reasoning: implemented("The `effort` option on the models that take one."),
    fast: implemented("Fast mode (`fast`) on the models that offer it."),
  },
  features: {
    goals: { native: native("/goal", "`/goal <condition>`, which runs without a terminal too; the `ProposeGoal` tool; `active_goal` events for its own goal indicator, which the SDK stream doesn't carry (Claude Code 2.1.290)"), mako: shownAs("`/goal` and the goal bar send Claude's `/goal`, and the bar reads each unmet verdict from Claude's Stop hook feedback as the turn runs, then the transcript's `goal_status` record at its end. Claude has no pause, so pausing clears the goal and resuming sets it again. It has no token budget either: Mako counts the goal's tokens and stops the turn that spends the last of a `--budget`.") },
    review: { native: native("/code-review, /security-review, /ultrareview", "`/code-review` (or `/review`) of a branch, commit or path, which reports through `ReportFindings` when `CLAUDE_CODE_REPORT_FINDINGS` is set; `/security-review` of the branch's pending changes; `/ultrareview` in a cloud session"), mako: shownAs("`/review` opens the review picker above the composer and sends Claude's `/code-review` for the target. Its `ReportFindings` call shows as the review's card.") },
    sideQuestions: { native: native("/btw", "`/btw`, answered without interrupting the main conversation"), mako: shownAs("`/btw` opens the side panel above the composer, and Claude answers through its own side question, with the panel's earlier exchanges as its history.") },
    scheduledPrompts: { native: native("/loop", "`/loop [interval] <prompt>` through `CronCreate`, `CronDelete` and `CronList`, or `ScheduleWakeup` when it paces itself"), mako: makoLacks("Mako draws the calls that set one up but doesn't track schedules, so closing an idle conversation's process can end them.") },
    cloudRuns: { native: native("--cloud, /schedule", "`--cloud` and `--remote` sessions; `/schedule` (`/routines`) and `RemoteTrigger` for remote agents"), mako: makoLacks(localWords("Mako runs Claude Code on this Mac; handing a conversation to its cloud isn't built.")) },
    backgroundSessions: { native: native("claude --bg", "`claude --bg` and `/background`, listed by `claude agents`"), mako: makosOwn("It doesn't attach to sessions started with `claude --bg`.") },
    fileRewind: { native: native("/rewind", "`/rewind` (`/checkpoint`, `/undo`); the SDK's `enableFileCheckpointing` and `rewindFiles`"), mako: makosOwn("Claude Code's own checkpoints aren't used.") },
    worktrees: { native: native("--worktree", "`--worktree`, the `EnterWorktree` and `ExitWorktree` tools, and agents started with `isolation: \"worktree\"`"), mako: makosOwn() },
    computerUse: { native: native("computer use", "its `computer-use` MCP server and Claude in Chrome, in its own terminal only"), mako: makosOwn() },
    notifications: { native: native("PushNotification", "the `PushNotification` tool, with `agentPushNotifEnabled`"), mako: makosOwn() },
    folderTrust: { native: native("trust dialog", "the first-run trust dialog, kept per project as `hasTrustDialogAccepted`"), mako: makoLacks("Mako doesn't read or set whether Claude Code trusts the folder.") },
    editApprovals: { native: native("updatedInput", "a `canUseTool` answer can carry `updatedInput`"), mako: makoLacks("The approval card runs the input Claude Code proposed; editing it first isn't built.") },
    plugins: { native: native("plugins", "`.claude-plugin/plugin.json`, marketplaces, `/plugin`"), mako: byDefault("Claude Code loads the plugins its settings enable in sessions Mako starts.") },
    responseStyle: { native: native("output styles", "`outputStyle`, and `output-styles` folders in `~/.claude` and the project"), mako: byDefault("Claude Code applies the output style its settings name in sessions Mako starts.") },
    webSearch: { mako: TOOL_ROWS },
    imageGeneration: { mako: harnessLacks("Claude Code has no image generation tool.") },
    codeMode: { mako: harnessLacks("Claude Code has no code mode; each tool is its own call.") },
  },
  severalAccounts: {
    several: { kind: "supported", isolation: { kind: "login-only", via: "A config folder per account (`CLAUDE_CONFIG_DIR`) holds its login and `.claude.json`, which names who signed in; `projects`, `file-history`, `todos`, `plans` and the person's skills, agents, commands, workflows, plugins, hooks, CLAUDE.md, rules, memory, output styles and settings link the person's `~/.claude` (`CLAUDE_SHARED_ENTRIES`), so every account reads one session store. The stores are made in `~/.claude` before the first link on a fresh machine, and a store an account made of its own is merged in once without overwriting. `CLAUDE_SECURESTORAGE_CONFIG_DIR` was tried instead on 2.1.335 and splits the token but not `.claude.json`. A pasted key runs on a folder of its own linked the same way." } },
    limits: {
      refusal: "The rate-limit error a refused turn ends with, its reset from the stream's `rate_limit_event` or the error's words.",
      reading: "Anthropic's usage endpoint for each account: its 5-hour, weekly and per-model windows and its extra usage, amended live by `rate_limit_event`; read every five minutes while a window is open, since the person's own Claude spends it too. A `rate_limit_event` on extra usage marks its window spent and billed past it, which offers another account with room (`because: \"overage\"`).",
      scopes: "The 5-hour and weekly windows are the account's; the weekly Opus and Sonnet windows are one model family's.",
      throttle: "A refusal in a usage limit's words, the stream's limit event, or a reset five minutes off or more is the plan's; a bare 429 or `rate_limit_error` is a throttle, waited out on the delivery steps without taking the account out (`limitKind`).",
    },
  },
  unique: [],
  cloud: cloudAvailable("Mako's pinned build is in the machine image, and the person's Claude sign-in reaches the machine, refresh token withheld (`cloudSignIn`).", "The staging instructions proof of 2026-12-03 ran a cloud Thread of it on a machine from the image, its turns answered by the stand-in model, and the moves proof (`moves-e2e`) took its Threads there and back."),
  modelEndpoint: claudeModelEndpoint,
  runsAs: claudeRunsAs,
  hooks: createClaudeHooks(),
  commands: createClaudeCommands(),
  toolEditing: lacks("Native tools are supplied by the runtime; additional tools use MCP"),
  skillEditing: { provider: "claude", route: "skill-registry", operations: ["import", "remove"] },
  mcpEditing: createClaudeMcpEditing(),
  live: createClaudeLiveDriver(context, host.accounts.root),
  decoder: { provider: "claude", load: async () => (await import("./decoder-source.js")).claudeDecoderSource },
  profile: createClaudeProfileLoader(host.discovery),
  accounts: withApiKeyAccounts(claudeAccountCapability(host.accounts.root), host.accounts.root, context.secrets.secrets, claudeKeyEnvironment),
  acp: lacks("Runs on the Claude Agent SDK"),
  nativeRunner: claudeNativeRunner,
  oneShot: claudeOneShot,
  processProbe: claudeProcessProbe,
  mcp: claudeMcpSource,
  skills: claudeSkillSource,
  connection: lacks("Signs in through Claude Code’s own login"),
  // The row sessions run first; the user's own `claude` is shown beside it
  // with its own updater, because updating it does not change sessions.
  updates: {
    provider: "claude",
    primary: true,
    versions: CLAUDE_VERSIONS,
    pinned: claudePinnedBuild,
    binary: (env) => claudeRuntime(env)?.executable ?? null,
    ...claudeReleasePolicy,
    // Sessions run the Claude Code build the Agent SDK ships inside Mako; a host made without it installs that build.
    install: claudeInstall(),
    installations: [
      {
        id: "terminal",
        label: "Claude Code CLI",
        binary: terminalClaudeExecutable,
        ...claudeReleasePolicy,
      },
    ],
  },
  usageHistory: claudeUsageHistory,
  artifactPreview: lacks("It writes no artifact files of its own; the file viewer previews what it writes by file type."),
})

const claudeReleasePolicy = {
  npmPackage: "@anthropic-ai/claude-code",
  homebrew: { name: "claude-code", cask: true },
  // The native installer keeps versions under ~/.local/share/claude and links
  // ~/.local/bin/claude at the current one; `claude update` owns that layout
  // and refuses an npm install, which updates through npm.
  native: {
    label: "Update Claude Code",
    args: ["update"],
    ownsPath: (path: string) =>
      path.includes("/.local/share/claude/") ||
      path.endsWith("/.local/bin/claude") ||
      path.includes("/.claude/local/"),
  },
  // The Agent SDK's build changes only with the SDK version Mako ships.
  managedBy: [["/@anthropic-ai/claude-agent-sdk-", "Mako"]],
} satisfies Omit<RuntimeUpdateSource, "binary">
