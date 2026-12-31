import { grokPinnedBuild } from "./pinned-build.js"
import { grokExecutable } from "./executable.js"
import { createAcpLiveDriver } from "../acp-live-driver.js"
import { installHarness, lacks, notBuilt } from "../harness-definition.js"
import { createGrokCommands, createGrokHooks, createGrokMcpEditing } from "./authoring.js"
import type { ProviderModule } from "../host.js"
import { byDefault, harnessLacks, implemented, makoLacks, noOp } from "../live-capabilities.js"
import { makosOwn, native, shownAs, shownInTools, TOOL_ROWS } from "../../contracts/harness-features.js"
import { cloudAvailable } from "../../contracts/cloud-placement.js"
import { createGrokAcpSource } from "./acp.js"
import { grokMcpSource } from "./mcp.js"
import { grokNativeRunner } from "./native-runner.js"
import { grokProcessProbe } from "./process-probe.js"
import { grokProfileLoader } from "./profile.js"
import { grokSkillSource } from "./skills.js"
import { createGrokConnection } from "./connection.js"
import { withApiKeyAccounts } from "../api-key-accounts.js"
import { grokKeyEnvironment, grokAccountCapability } from "./accounts.js"
import { npmInstall, scriptInstall } from "../update-source.js"
import { GROK_VERSIONS } from "./versions.js"
import { grokUsageHistory } from "./usage-history.js"
import {
  environmentForExecutable,
  resolveExecutable,
} from "../../base/executable.js"
import { grokPresentation } from "./presentation.js"
import { localWords } from "@mako/protocol/computer-words"
import { grokModelEndpoint } from "./model-endpoint.js"
import { grokRunsAs } from "./runs-as.js"

/** xAI's installer, which takes a version as its argument. */
const GROK_INSTALLER = "https://x.ai/cli/install.sh"

export const installGrok: ProviderModule = (host, context) => {
  const acp = createGrokAcpSource()
  const profile = grokProfileLoader(host.discovery)
  installHarness(host, {
    provider: "grok",
    presentation: grokPresentation,
    diagnostics: { sdk: "@agentclientprotocol/sdk" },
    usage: {
      context: implemented("The main agent's last call, from each `response_completed`."),
      window: implemented("The current model's `totalContextTokens`, in the reply that opens the session and in Grok's model-list updates."),
      compaction: implemented("`auto_compact_completed`'s `tokens_after`."),
      tokens: implemented("Each `turn_completed`'s usage, and a subagent's turns that woke its parent (`subagent_finished` with `will_wake`) with the parent's next turn, as Grok's own ledger counts them (`GrokWokenSpend`)."),
      cost: implemented("Each `turn_completed`'s `costUsdTicks`, a woken subagent's with its parent's next turn."),
      missedCalls: implemented("`usageIsIncomplete` on a turn's usage."),
      resetCredits: harnessLacks("Grok's usage report has no reset credits."),
      balance: makoLacks("Grok's billing gives on-demand and prepaid amounts with no unit, so Mako doesn't show them until one is confirmed."),
      limitSwitch: implemented("Each account's credit use for its billing period, from `_x.ai/billing` under that account's login, and a refused turn's rate-limit error."),
      toolSpend: harnessLacks("Grok reports tokens per model call and per turn; its tool calls carry no tokens."),
    },
    rendering: {
      text: implemented("ACP `agent_message_chunk`s, as they stream."),
      thinking: implemented("ACP `agent_thought_chunk`s."),
      tools: implemented("ACP `tool_call` and `tool_call_update`s, named from its vocabulary."),
      toolOutput: implemented("A running call's `tool_call_update` content, as it grows."),
    },
    models: {
      reasoning: implemented("The `effort` option, from the session's config options."),
      fast: harnessLacks("A faster Grok is a model of its own in the list (`grok-4.7-build-fast`), not an option."),
    },
    features: {
      goals: { native: native("/goal", "`/goal <objective> [--budget <tokens>]` with `status`, `pause`, `resume` and `clear`, when goal mode is on; the `update_goal` tool; `goal_updated` updates"), mako: shownAs("`/goal` and the goal bar send Grok's `/goal` commands, a `--budget` with them, and the bar shows its `goal_updated` reports.") },
      review: { mako: makosOwn("Grok has no review command.") },
      sideQuestions: { native: native("/btw", "`/btw`, answered in a panel beside the turn"), mako: shownAs("`/btw` opens the side panel above the composer, and Grok answers through its own `/btw`.") },
      scheduledPrompts: { native: native("/loop", "`/loop [interval] <prompt>`; the `scheduler_create`, `scheduler_delete` and `scheduler_list` tools; `_x.ai/scheduled_task_*`"), mako: makoLacks("With Mako tools, the client hook directs scheduler_create to automation or wait. Existing schedules can still be listed and cancelled.") },
      cloudRuns: { mako: harnessLacks(localWords("Grok runs only on this Mac.")) },
      backgroundSessions: { mako: makosOwn() },
      fileRewind: { native: native("/rewind", "`/rewind` (`/undo`), which takes back turns but not files"), mako: makosOwn() },
      worktrees: { native: native("-w", "`-w` and `cli.worktree_type`"), mako: makosOwn() },
      computerUse: { mako: makosOwn() },
      notifications: { mako: makosOwn() },
      folderTrust: { native: native("folder trust", "`_x.ai/folder_trust/request` to a client that sets `x.ai/folderTrust.interactive`, saved in `~/.grok/trusted_folders.toml`"), mako: shownAs("A card asking whether to trust the folder.") },
      editApprovals: { mako: harnessLacks("Grok's approvals allow or reject; only a plan refusal carries words.") },
      plugins: { native: native("plugins", "`/plugins` and `/marketplace`"), mako: byDefault("Grok loads its installed plugins in sessions Mako starts.") },
      responseStyle: { native: native("/personas", "personas, which shape a subagent it starts"), mako: harnessLacks("Grok's personas shape its subagents, not its own replies.") },
      webSearch: { mako: TOOL_ROWS },
      imageGeneration: { native: native("image_gen, image_edit", "the `image_gen` and `image_edit` tools; `/imagine`"), mako: shownAs("Its tool rows in the transcript.") },
      codeMode: { mako: harnessLacks("Grok has no code mode; each tool is its own call.") },
    },
    severalAccounts: {
      several: { kind: "supported", isolation: { kind: "login-only", via: "`GROK_AUTH_PATH` per account names its `auth.json` (a key account's key beside it, `grokKeyEnvironment`); sessions, configuration and skills stay in the person's `~/.grok`." } },
      limits: {
        refusal: "A `rate_limited` error and a refused turn's words.",
        reading: "`_x.ai/billing` under each account's login: its credit use for the billing period.",
        scopes: "One credit window per account.",
        throttle: "A rate-limit error is a throttle unless its words name the usage limit or its reset is five minutes off or more, which make it the plan's (`limitKind`).",
      },
    },
    unique: [
      { name: "X search", native: "`x_search`, a server-side xAI search of X, reported by its title", mako: shownInTools(["x_search"]) },
      { name: "Video generation", native: "the `image_to_video` and `reference_to_video` tools; `/imagine-video`", mako: shownInTools(["image_to_video", "reference_to_video"]) },
      { name: "Announcements", native: "`_x.ai/announcements/update`", mako: noOp("They're xAI's product news for Grok's own pager, so Mako ignores them.") },
    ],
    cloud: cloudAvailable("Mako's pinned build is in the machine image, and the person's Grok sign-in reaches the machine (`cloudSignIn`).", "The staging instructions proof of 2026-12-03 ran a cloud Thread of it on a machine from the image, its turns answered by the stand-in model, and the moves proof (`moves-e2e`) took its Threads there and back."),
    modelEndpoint: grokModelEndpoint,
    runsAs: grokRunsAs,
    hooks: createGrokHooks(),
    commands: createGrokCommands(),
    toolEditing: lacks("Native tools are supplied by the runtime; additional tools use MCP"),
    skillEditing: { provider: "grok", route: "skill-registry", operations: ["import", "remove"] },
    mcpEditing: createGrokMcpEditing(),
    live: createAcpLiveDriver(acp, host, context),
    decoder: { provider: acp.provider, load: async () => (await import("../acp-decoder-source.js")).acpDecoderSource(acp) },
    profile,
    accounts: withApiKeyAccounts(grokAccountCapability(host.accounts.root, host.discovery), host.accounts.root, context.secrets.secrets, grokKeyEnvironment),
    acp,
    nativeRunner: grokNativeRunner,
    oneShot: notBuilt("Its CLI has a print mode, but Mako hasn't recorded how it runs without tools and without keeping a session. Its Threads are titled, and suggested a next prompt, through another harness's one-shot or the person's API key."),
    processProbe: grokProcessProbe,
    mcp: grokMcpSource,
    skills: grokSkillSource,
    connection: createGrokConnection(host.discovery, profile),
    // The install script keeps versioned binaries under ~/.grok/bin and links
    // `grok` at the current one; the npm package is the other install.
    updates: {
      provider: "grok",
      binary: (env) => grokExecutable(env),
      npmPackage: "@xai-official/grok",
      updateEnvironment: grokUpdateEnvironment,
      versions: GROK_VERSIONS,
      pinned: grokPinnedBuild,
      native: {
        label: `Update ${profile.label}`,
        args: ["update"],
        ownsPath: (path) => path.includes("/.grok/bin/"),
        // `grok update` goes to xAI's newest; its installer takes a version.
        installVersion: (version) => scriptInstall(GROK_INSTALLER, version),
      },
      install: [
        scriptInstall(GROK_INSTALLER, GROK_VERSIONS.tested),
        npmInstall("@xai-official/grok", GROK_VERSIONS.tested),
      ],
    },
    usageHistory: grokUsageHistory,  artifactPreview: lacks("It writes no artifact files of its own; the file viewer previews what it writes by file type."),
  })
}

/** Grok's own updater can spawn npm even when its binary lives in ~/.grok/bin.
 * Upstream: xai-grok-update/src/auto_update.rs, get_installer and install_npm.
 */
export function grokUpdateEnvironment(
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const npm = resolveExecutable("npm", env)
  const prepared = npm ? environmentForExecutable(npm, env) : env
  // npm 12 otherwise skips the postinstall that replaces ~/.grok/bin/grok.
  return { ...prepared, npm_config_allow_scripts: "@xai-official/grok" }
}
