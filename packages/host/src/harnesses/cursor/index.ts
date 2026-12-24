import { cursorCanvasPreview } from "./canvas-preview.js"
import { cursorSdkStateRoot, normalizeCursorSdkModels } from "@mako/sessions"
import { childProcessEnv } from "../../base/child-environment.js"
import { installHarness, lacks, notBuilt } from "../harness-definition.js"
import { createCursorHooks, createCursorMcpEditing } from "./authoring.js"
import { join } from "node:path"
import { logsRoot } from "../../base/host-log.js"
import type { ProviderModule } from "../host.js"
import { byDefault, harnessLacks, implemented, makoLacks } from "../live-capabilities.js"
import { makosOwn, native, shownInTools, TOOL_ROWS } from "../../contracts/harness-features.js"
import { cloudMakoLacks } from "../../contracts/cloud-placement.js"
import { createCursorAccountCapability } from "./accounts.js"
import { cursorConnection } from "./connection.js"
import { cursorMcpSource } from "./mcp.js"
import { cursorProcessProbe } from "./process-probe.js"
import { createCursorProfileLoader } from "./profile.js"
import { CursorSdkAuth } from "./sdk/auth.js"
import { CursorAccountKeys, CursorCredentialStore, cursorLegacyFiles } from "./sdk/credentials.js"
import { CursorCheckpointCollector } from "./sdk/checkpoint-collector.js"
import { createCursorLiveDriver } from "./sdk/live-declared.js"
import { createCursorModelCache, listCursorSdkModels } from "./sdk/models.js"
import { cursorSdkNativeRunner } from "./sdk/native-runner.js"
import { cursorSkillSource } from "./skills.js"
import { cursorUsageHistory } from "./usage-history.js"
import { resolveExecutable } from "../../base/executable.js"
import { cursorSdkAvailable, installCursorSdk } from "./sdk/installed.js"
import { scriptInstall } from "../update-source.js"
import { CURSOR_VERSIONS } from "./versions.js"
import { cursorPresentation } from "./presentation.js"
import { localWords } from "@mako/protocol/computer-words"
import { cursorModelEndpoint } from "./model-endpoint.js"
import { cursorRunsAs } from "./runs-as.js"

/**
 * Cursor runs through its SDK and nothing else. `cursor-agent acp` was the
 * transport before; it ended turns on one reset HTTP/2 frame, asked for
 * every command, and could not reopen the CLI's own `chats/` stores. The
 * SDK retries its stream, enforces the access ladder itself, and imports any
 * `cursor-agent` store it is asked to continue. What remains of the CLI is
 * its sign-in, which the SDK runs under when Mako holds no key of its own.
 */
export const installCursor: ProviderModule = (host, context) => {
  // Cursor's own login, whichever account new sessions use; a selected
  // account's key arrives in each launch's prepared environment instead.
  const env = async () => childProcessEnv(process.env)
  // The SDK's agents are kept in the host's user root: `~/.mako/cursor-sdk`, or an isolated host's own.
  const sdkRoot = cursorSdkStateRoot(context.userRoot)
  const stateRoot = () => sdkRoot
  context.secrets.adoptLegacy(cursorLegacyFiles(sdkRoot))
  const credentials = new CursorCredentialStore(context.secrets.secrets)
  const keys = new CursorAccountKeys(context.secrets.secrets)
  const auth = new CursorSdkAuth({ env, openUrl: (url) => context.openUrl(url), credentials })
  // Each account's models, kept an hour per credential and shared by display and starts.
  const modelCache = createCursorModelCache()
  // The fixture desk writes no store, so it collects none.
  const checkpoints = context.stores.strict ? undefined : new CursorCheckpointCollector({ stateRoot: sdkRoot, stampsPath: join(context.dataRoot, "cursor-checkpoints.json") })
  if (checkpoints) host.storage.register(checkpoints)
  installHarness(host, {
    provider: "cursor",
    presentation: cursorPresentation,
    diagnostics: { sdk: "@cursor/sdk", runsInSdk: true },
    usage: {
      context: implemented("Each checkpoint's `token_details.used_tokens`, the reading Cursor desktop's meter shows: the last model call's input and output, saved after every call."),
      window: implemented("The same reading's `max_tokens`, the answering model's window. The SDK's model list names none."),
      compaction: byDefault("Cursor doesn't say what a summary left: the checkpoint after the next model call measures it."),
      tokens: implemented("Each turn's `usage` message from the SDK."),
      cost: harnessLacks("Cursor's SDK reports tokens only and prices none of them."),
      missedCalls: harnessLacks("Cursor's usage messages never say they left a call out."),
      resetCredits: harnessLacks("Cursor's usage report has no reset credits."),
      balance: implemented("On-demand spend and promotional credit left, in Cursor's usage report."),
      limitSwitch: implemented("Each account's included usage for its billing period, from Cursor's dashboard service with that account's key, and a refused turn's usage or plan error."),
      toolSpend: harnessLacks("Cursor's SDK reports what each turn spent; its tool calls carry no tokens."),
    },
    rendering: {
      text: implemented("The SDK's text deltas, as they stream."),
      thinking: implemented("The SDK's `thinking-delta` updates."),
      tools: implemented("Each tool call the SDK reports, with its arguments and result."),
      toolOutput: implemented("A running shell call's output as the SDK streams it, while it is the only shell call running (`shellOutput`)."),
    },
    models: {
      reasoning: implemented("The `effort` option, from each model's own parameters."),
      fast: implemented("The `fast` option on the models that offer it."),
    },
    features: {
      goals: { native: native("goals", "goal tool calls in its protocol (`create_goal_tool_call`)"), mako: makosOwn("Neither SDK 1.0.31 nor 1.2.0, the newest, offers a goal to a local run: its goal tool calls are protocol types the SDK's stream drops, and its API has no goal.") },
      review: { mako: makosOwn("Cursor's SDK has no review; Bugbot reviews pull requests on Cursor's servers.") },
      sideQuestions: { mako: makosOwn("SDK 1.2.0 has no side question, so Mako asks a read-only copy of the agent.") },
      scheduledPrompts: { mako: harnessLacks("Cursor's SDK has no schedule.") },
      cloudRuns: { native: native("cloud agents", "`AgentOptions.cloud`; agent IDs starting `bc-`"), mako: makoLacks(localWords("Mako runs Cursor's agents on this Mac; starting a cloud agent isn't built.")) },
      backgroundSessions: { mako: makosOwn() },
      fileRewind: { mako: makosOwn() },
      worktrees: { mako: makosOwn() },
      computerUse: { mako: makosOwn() },
      notifications: { mako: makosOwn() },
      folderTrust: { mako: harnessLacks("A local SDK run has no folder trust.") },
      editApprovals: { mako: harnessLacks("A local SDK run asks for no approvals.") },
      plugins: { native: native("plugins", "the SDK's `plugins` setting source"), mako: makoLacks("Mako loads Cursor's project and user settings, not its plugins.") },
      responseStyle: { mako: harnessLacks("Cursor's SDK has no response style.") },
      webSearch: { native: native("webSearch", "`webSearch` in its CLI, ACP and Desktop stores"), mako: harnessLacks("The SDK reports no web search call, so a local run's searches don't show.") },
      imageGeneration: { mako: TOOL_ROWS },
      codeMode: { mako: harnessLacks("Cursor has no code mode; each tool is its own call.") },
    },
    severalAccounts: {
      several: { kind: "supported", isolation: { kind: "key", via: "A Cursor API key per account (`CURSOR_API_KEY`), minted by its browser sign-in or pasted; every account runs over Mako's one SDK store." } },
      limits: {
        refusal: "A refused turn's usage or plan words, its reset from them (`return on 11/8/2026`).",
        reading: "Cursor's dashboard: each account's included usage for its billing period, read with its key.",
        scopes: "One billing-period window per account, with the Auto models' share where Cursor reports it.",
        throttle: "The SDK's `RateLimitError`, or a run's `resource_exhausted` code, is a throttle unless its words or code say usage or quota, which make it the plan's (`cursorLimitEvidence`).",
      },
    },
    unique: [
      { name: "Screen recording", native: "the `recordScreen` tool: start, save or discard a recording of the screen", mako: shownInTools(["recordScreen"]) },
    ],
    cloud: cloudMakoLacks("Mako hasn't proven it on a cloud machine: its model runs on Cursor's own service, so no test can stand in for it, and a machine would need a Cursor sign-in."),
    modelEndpoint: cursorModelEndpoint,
    runsAs: cursorRunsAs,
    hooks: createCursorHooks(),
    commands: lacks("Cursor's SDK reads no command folder; Cursor moved its commands into skills, under Skills"),
    toolEditing: lacks("Native tools are supplied by the runtime; additional tools use MCP"),
    skillEditing: { provider: "cursor", route: "skill-registry", operations: ["import", "remove"] },
    mcpEditing: createCursorMcpEditing(),
    live: createCursorLiveDriver({
      auth,
      stateRoot,
      stores: context.stores,
      modelCache,
      streams: context.streams,
      heapSnapshots: join(logsRoot(context.dataRoot), "cursor-heaps"),
      checkpoints,
    }),
    decoder: { provider: "cursor", load: async () => (await import("./sdk/decoder-source.js")).cursorDecoderSource },
    profile: createCursorProfileLoader({
      sdkModels: async (base, cwd, context) => {
        const { env } = await auth.childLaunch(base)
        return modelCache(env, (signal) => listCursorSdkModels({ env, cwd, signal }), true, context?.signal)
      },
      accountKey: () => {
        const state = auth.current?.state
        return state?.status === "signed-in"
          ? `${state.source}:${state.email ?? ""}:${state.keyName ?? ""}`
          : "signed-out"
      },
    }),
    accounts: createCursorAccountCapability(auth, keys),
    acp: lacks("Runs on the Cursor SDK"),
    nativeRunner: cursorSdkNativeRunner({
      childLaunch: env => auth.childLaunch(env),
      stateRoot,
      stores: context.stores,
      checkpoints,
      models: async (env) => normalizeCursorSdkModels(await modelCache(env, (signal) => listCursorSdkModels({ env, signal }))),
    }),
    oneShot: notBuilt("Its SDK runs a whole agent with tools; Mako has no tool-free call on it yet. Its Threads are titled, and suggested a next prompt, through another harness's one-shot or the person's API key."),
    processProbe: cursorProcessProbe,
    mcp: cursorMcpSource,
    skills: cursorSkillSource,
    // Resolve credentials when Cursor is used. A locked keychain must not
    // prevent the shared host from starting for every other provider.
    connection: cursorConnection(auth, () => credentials.secure()),
    // The install script keeps versions under ~/.local/share/cursor-agent and
    // links ~/.local/bin/cursor-agent; there is no package to read a public
    // version from, so `cursor-agent update` is both the check and the update.
    updates: {
      provider: "cursor",
      // Installed is the CLI and the SDK its sessions run on: a host made without Cursor has neither until Settings
      // installs them, the SDK by `completeInstall` once the CLI's installer is through.
      binary: (env) => (cursorSdkAvailable() ? resolveExecutable("cursor-agent", env) : null),
      completeInstall: (env) => installCursorSdk(context.appRoot, env),
      versions: CURSOR_VERSIONS,
      native: {
        label: "Update Cursor Agent",
        args: ["update"],
        ownsPath: (path) =>
          path.includes("/.local/share/cursor-agent/") ||
          path.endsWith("/.local/bin/cursor-agent"),
      },
      install: [scriptInstall("https://cursor.com/install")],
    },
    usageHistory: cursorUsageHistory(context.stores),
    artifactPreview: cursorCanvasPreview,
  })
}
