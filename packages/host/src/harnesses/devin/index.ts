import { devinPinnedBuild } from "./pinned-build.js"
import { createAcpLiveDriver } from "../acp-live-driver.js"
import { installHarness, lacks, notBuilt } from "../harness-definition.js"
import { createDevinHooks, createDevinMcpEditing } from "./authoring.js"
import type { ProviderModule } from "../host.js"
import { byDefault, harnessLacks, implemented, makoLacks } from "../live-capabilities.js"
import { makosOwn, native, shownAs, TOOL_ROWS } from "../../contracts/harness-features.js"
import { cloudAvailable } from "../../contracts/cloud-placement.js"
import { createDevinAccountCapability } from "./accounts.js"
import { createDevinAcpSource } from "./acp.js"
import { devinMcpSource } from "./mcp.js"
import { devinNativeRunner } from "./native-runner.js"
import { createDevinProcessProbe } from "./process-probe.js"
import { devinProfileLoader } from "./profile.js"
import { devinSkillSource } from "./skills.js"
import { devinExecutable } from "./executable.js"
import { DEVIN_VERSIONS, devinNewest, devinSetup } from "./versions.js"
import { devinPresentation } from "./presentation.js"
import { devinUsageHistory } from "./usage-history.js"
import { localWords } from "@mako/protocol/computer-words"
import { devinModelEndpoint } from "./model-endpoint.js"
import { devinRunsAs } from "./runs-as.js"

export const installDevin: ProviderModule = (host, context) => {
  const acp = createDevinAcpSource(context.stores)
  installHarness(host, {
    provider: "devin",
    presentation: devinPresentation,
    diagnostics: { sdk: "@agentclientprotocol/sdk" },
    usage: {
      context: implemented("ACP's `usage_update` from the main agent: what is in context."),
      window: implemented("The same `usage_update`'s `size`."),
      compaction: byDefault("Devin doesn't say what a compaction left: its notice carries only the summary, and its store counts the summary's own tokens, not the context around it. The next reply measures it."),
      tokens: implemented("The tokens in each `usage_update`'s `_meta`."),
      cost: implemented("What Devin billed, in credits or ACUs, never dollars: the session's running `totalCreditCost` (hundredths of a credit) or `totalAcuCost` on its usage updates, and each call's `committed_credit_cost` in its store. Dollars only at a price per unit you set. A seat billed by quota reports 0 of both, so it shows no charge rather than $0."),
      missedCalls: harnessLacks("Devin's usage updates never say they left a call out."),
      resetCredits: harnessLacks("Devin's usage report has no reset credits."),
      balance: implemented("Extra usage left beyond the plan, in Devin's plan status."),
      limitSwitch: implemented("Each account's daily and weekly quota from its plan status, read with that account's key. A turn Devin stops with `quota_exhausted` ends without failing, so it is the reading at its limit that offers the switch."),
      toolSpend: harnessLacks("Devin's `usage_update` reports tokens per model call; its tool calls carry no tokens."),
    },
    rendering: {
      text: implemented("ACP `agent_message_chunk`s, as they stream."),
      thinking: implemented("ACP `agent_thought_chunk`s, where the model returns them."),
      tools: implemented("ACP `tool_call` and `tool_call_update`s, named from its vocabulary."),
      toolOutput: implemented("A running call's `tool_call_update` content, as it grows."),
    },
    models: {
      reasoning: implemented("The `effort` option, from the session's config options."),
      fast: implemented("Fast mode (`fast`) on the models that offer it."),
    },
    features: {
      goals: { mako: makosOwn("Devin has no goal; its `/loop` repeats until its own review of the diff passes.") },
      review: { native: native("/loop", "`/loop`, which runs a prompt, then reviews the diff and fixes it, in a loop"), mako: makosOwn("Devin has no command that only reviews, so Mako's review prompt asks Devin to hand the review to its read-only review subagent.") },
      sideQuestions: { native: native("/btw", "`/btw`, a quick question that doesn't disrupt the main conversation"), mako: shownAs("`/btw` opens the side panel above the composer, and Devin answers on its side chain.") },
      scheduledPrompts: { mako: harnessLacks("Devin's scheduled sessions run in its cloud; the CLI has no schedule.") },
      cloudRuns: { native: native("/handoff", "`/handoff` and `/cloud-attach`"), mako: makoLacks(localWords("Mako runs Devin on this Mac; handing a session to Devin's cloud isn't built.")) },
      backgroundSessions: { mako: makosOwn() },
      fileRewind: { native: native("/revert", "`_cognition.ai/revert/*`, which takes back files and history"), mako: makosOwn() },
      worktrees: { mako: makosOwn() },
      computerUse: { mako: makosOwn() },
      notifications: { mako: makosOwn() },
      folderTrust: { native: native("workspace trust", "workspace trust, which Mako's headless runs respect with `--respect-workspace-trust`"), mako: makoLacks("A conversation doesn't show or set Devin's workspace trust.") },
      editApprovals: { native: native("editable commands", "`cognition.ai/editableCommand` on an approval, and `command/revise`"), mako: makoLacks("The approval card shows the command Devin proposes; editing it before it runs isn't built.") },
      plugins: { native: native("plugins", "`cognition.ai/plugins`, with `_cognition.ai/plugins/changed`"), mako: byDefault("Devin loads its plugins in sessions Mako starts.") },
      responseStyle: { mako: harnessLacks("Devin has no response style.") },
      webSearch: { mako: TOOL_ROWS },
      imageGeneration: { mako: harnessLacks("Devin has no image generation tool.") },
      codeMode: { mako: harnessLacks("Devin has no code mode; each tool is its own call.") },
    },
    severalAccounts: {
      several: { kind: "supported", isolation: { kind: "login-only", via: "`XDG_DATA_HOME` per account holds its `credentials.toml`; every other entry of Devin's data links the person's, one `sessions.db` among them." } },
      limits: {
        refusal: "`quota_exhausted`, which ends a turn without failing it, so the reading at its limit is what holds work.",
        reading: "Each account's daily and weekly quota from its plan status, read with its key.",
        scopes: "The daily and weekly windows are both the account's.",
        throttle: "`quota_exhausted` is the plan's; a 429 without a usage limit's words is a throttle, waited out on the delivery steps (`limitKind`).",
      },
    },
    unique: [],
    cloud: cloudAvailable("Mako's pinned build is in the machine image, and the person's Devin credentials reach the machine (`cloudSignIn`).", "The staging instructions proof of 2026-12-03 ran a cloud Thread of it on a machine from the image, its turns answered by the stand-in model, and the moves proof (`moves-e2e`) took its Threads there and back."),
    modelEndpoint: devinModelEndpoint,
    runsAs: devinRunsAs,
    hooks: createDevinHooks(),
    commands: lacks("Devin's slash commands are its skills, under Skills; 3000.10.23 reads no command folder"),
    toolEditing: lacks("Native tools are supplied by the runtime; additional tools use MCP"),
    skillEditing: { provider: "devin", route: "skill-registry", operations: ["import", "remove"] },
    mcpEditing: createDevinMcpEditing(),
    live: createAcpLiveDriver(acp, host, context, "launch"),
    decoder: { provider: acp.provider, load: async () => (await import("../acp-decoder-source.js")).acpDecoderSource(acp) },
    profile: devinProfileLoader(context.stores, host.discovery),
    accounts: createDevinAccountCapability(host.accounts.root),
    acp,
    nativeRunner: devinNativeRunner,
    oneShot: notBuilt("Its headless mode runs the agent with its tools; Mako has no tool-free call on it yet. Its Threads are titled, and suggested a next prompt, through another harness's one-shot or the person's API key."),
    processProbe: createDevinProcessProbe(),
    mcp: devinMcpSource,
    skills: devinSkillSource,
    connection: lacks("Signs in through `devin auth login`"),
    // Devin.app and Zed each replace their bundled copy on their own schedule;
    // `devin update` asks before it installs, so it is not run unattended.
    updates: {
      provider: "devin",
      binary: (env) => devinExecutable(env),
      managedBy: [["external_agents", "Zed"]],
      versions: DEVIN_VERSIONS,
      pinned: devinPinnedBuild,
      // The standalone install keeps versions under ~/.local/share/devin and
      // links ~/.local/bin/devin; its versioned setup script installs one. No `args`: Mako's Update is that script
      // at `tested`, never `devin update`.
      native: {
        label: "Update Devin",
        ownsPath: (path) => path.includes("/.local/share/devin/"),
        installVersion: devinSetup,
      },
      install: [devinSetup(DEVIN_VERSIONS.tested)],
      // Devin serves a version's installer only until it ships the next; then Install and Update take its newest.
      newest: devinNewest(),
    },
    usageHistory: devinUsageHistory(context.stores),
    artifactPreview: lacks("It writes no artifact files of its own; the file viewer previews what it writes by file type."),
  })
}
