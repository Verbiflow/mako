import { isAbsolute, join } from "node:path"
import { AuthoringFiles } from "./authoring-files.js"
import type { MethodTable } from "../base/methods.js"
import { deletePlugin, listPlugins, pluginsDir, watchPlugins, writePlugin, type PluginWatch, type PluginWatchPort } from "./plugins.js"
import { mcpRegistry, type McpRegistry } from "./mcp-registry.js"
import type { McpListChange } from "../contracts/mcp-skills-integrations.js"
import type { Secrets } from "../base/secrets.js"
import { McpList, mcpListPath, type McpProjectOf } from "./mcp-list.js"
import { mcpListingsPath } from "./mcp-listing-store.js"
import { McpFailures, mcpFailuresPath } from "./mcp-failures.js"
import { StdioListings, stdioListingsPath } from "./stdio-listings.js"
import { integrationCatalog } from "./integrations.js"
import { mcpSync, type McpSync } from "./mcp-sync.js"
import { nativeAuthoring, type NativeAuthoring } from "./native-authoring.js"
import type { AuthoringChange, AuthoringTarget } from "../contracts/native-authoring.js"
import { resolveSkillReferences, skillRegistry, type SkillRegistry } from "./skill-registry.js"
import { SkillSnapshots } from "./skill-snapshots.js"
import { BackupHistory, declareBackupHistoryMethods } from "./backup-history.js"
import { skillSync, type SkillSync } from "./skill-sync.js"
import type { ToolHarnesses } from "./harnesses.js"
import { githubStatus } from "../git/index.js"
import { presentMachine, type MachineCapability } from "../base/machine.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { McpSyncTarget, SkillSyncTarget } from "../contracts/mcp-skills-integrations.js"
import type { Control } from "../control/index.js"

export { startConversationMcp, type ConversationMcp, type MakoTools, type ToolGrant } from "./conversation-mcp.js"
export type { Catalog, HarnessAccount, ToolHarnesses } from "./harnesses.js"
export type { ProviderMcpSource, McpJsonFormat, McpLogin } from "./mcp-source.js"
export { McpSignIns, declareMcpSignInMethods, type McpSetupFailure } from "./mcp-sign-ins.js"
export { inEveryAncestor, scopedMcpWriteArgs } from "./mcp-source.js"
export type { ProviderSkillSource } from "./skill-source.js"
export type { AuthoringContext, AuthoringEdit, AuthoringFormat, AuthoringReading, AuthoringSourceSpec, ProviderAuthoringCapability, ProviderEditingCapability, ProviderMcpEditing, ReadSource } from "./editing-capability.js"
export { commandEntryId, commandFolderEdit, commandSource, configCommandEdit, moduleFolderEdit, readCommandFolder, readConfigCommands, readModuleFolder, type CommandFolder } from "./authoring-commands.js"
export { hookDocument, hookEntryId, hookFileEdit, parseHookEntryId, readHooks, type HookAddress, type HookDialect } from "./authoring-hooks.js"
export { jsonDocument, jsonMcpRemove, jsonMcpSwitch, mcpEntryId, nameListSwitch, namesAt, parseMcpEntryId, readMcpServers, tomlDocument, tomlMcpRemove, tomlMcpServers, tomlMcpSwitch, verifyToml, type McpSwitchKey } from "./authoring-mcp.js"
export { ensureTomlTable, parseJsonc, parseTomlText, removeTomlTables, setJsonValue, setTomlKey, tomlKey, tomlString, tomlTables } from "./authoring-text.js"
export { AuthoringFiles, boundedRead, listFiles } from "./authoring-files.js"
export { foldersDown, gitRoot, mainCheckout, readOnly, realOr, tilde, WRITABLE } from "./authoring-places.js"
export { acpMcpServers, codexMcpConfig, mergeCodexConfig, MAKO_TOOL_TIMEOUT_MS } from "./mcp-runtime.js"
export { unlaunchableMcpServers } from "./mcp-preflight.js"
export { migrateRetiredMakoMcpFile, removeRetiredMakoMcp } from "./retired-mcp.js"

/** Every harness's MCP servers, skills and native configuration, read and copied between them. */
export interface Tools {
  mcp: McpRegistry
  mcpSync: McpSync
  /** Mako's own MCP servers, which every harness gets; absent without a user root and a secret store to keep them in. */
  mcpList?: McpList
  /** What the person's stdio servers answered as they started, which launches answer their handshakes from. */
  stdioListings: StdioListings
  /** The person's stdio servers that failed to start on this device, which launches leave out for a while. */
  mcpFailures: McpFailures
  skills: SkillRegistry
  /** What a note says of the skills a Thread reaches, kept until a skill is written (`SkillSnapshots`). */
  skillSnapshots: SkillSnapshots
  skillSync: SkillSync
  authoring: NativeAuthoring
  /** What Mako's writes replaced, for Settings › Rules & skills and Restore (`BackupHistory`). */
  history: BackupHistory
}

/** Where Mako keeps each native config file as it was before Mako wrote it. */
export function authoringBackups(dataRoot: string): string {
  return join(dataRoot, "backups", "native-config")
}

/** Where Mako keeps each skill folder a sync replaced or removed. */
export function skillBackups(dataRoot: string): string {
  return join(dataRoot, "backups", "skills")
}

/**
 * `idle` resolves when no harness start is waiting: background work on a start's path waits for it. `userRoot` is where
 * the harnesses' MCP listings are kept between hosts (`mcpListingsPath`); without it they are kept in memory alone.
 * `repository` names the repository a folder is a checkout of, for a new worktree to borrow another's listing.
 * Mako's own MCP servers (`McpList`) are kept under `userRoot`, their values in `secrets`; `projectOf` names the project a
 * folder is, for the servers that are a project's.
 */
export function openTools(harnesses: ToolHarnesses, dataRoot: string, idle?: () => Promise<void>, userRoot?: string, repository?: (folder: string) => string, secrets?: Secrets, projectOf?: McpProjectOf): Tools {
  const mcpList = userRoot === undefined || !secrets ? undefined : new McpList(mcpListPath(userRoot), secrets, projectOf)
  const mcpFailures = new McpFailures(userRoot === undefined ? undefined : mcpFailuresPath(userRoot))
  const stdioListings = new StdioListings(userRoot === undefined ? undefined : stdioListingsPath(userRoot))
  const mcp = mcpRegistry(harnesses, idle, { ...userRoot !== undefined && { listings: mcpListingsPath(userRoot) }, ...repository && { repository }, ...mcpList && { list: mcpList }, failures: mcpFailures })
  const skills = skillRegistry(harnesses)
  const skillSnapshots = new SkillSnapshots(skills)
  const synced = skillSync(harnesses, skills, skillBackups(dataRoot))
  // One writer, so a sync and an edit of the same file in this process queue behind each other.
  const files = new AuthoringFiles(authoringBackups(dataRoot))
  return {
    mcp,
    ...mcpList && { mcpList },
    stdioListings,
    mcpFailures,
    mcpSync: mcpSync(harnesses, mcp, files),
    skills,
    skillSnapshots,
    // A sync writes skills: what a note says of them is read again.
    skillSync: { ...synced, apply: (snapshot, skillId, target) => synced.apply(snapshot, skillId, target).finally(() => skillSnapshots.changed()) },
    authoring: nativeAuthoring(harnesses, files),
    history: new BackupHistory({ skills: skillBackups(dataRoot), config: authoringBackups(dataRoot), files, skillsChanged: () => skillSnapshots.changed() }),
  }
}

export function watchPluginChanges(dataRoot: string, emit: (event: HostEvent) => void, watch: PluginWatchPort): PluginWatch {
  return watchPlugins(pluginsDir(dataRoot), () => emit({ type: "plugins-changed" }), watch)
}

interface ToolMethodsDeps {
  tools: Tools
  /** Browser and computer use, loaded for the first call that reads it. */
  control(reason: string): Promise<Control>
  /** The folder of the tab in front. */
  workspace(): Promise<string>
  dataRoot: string
  machine: MachineCapability
  /** Loads what a first launch loads into the host, should any of it not be in memory (`HostWarmer`). */
  warmLaunch?(): void
}

/** Each harness's own hooks, commands and MCP servers, for the project in front. */
export function declareAuthoringMethods(methods: MethodTable, authoring: NativeAuthoring, workspace: () => Promise<string>): void {
  methods.handle("mako:native-authoring-catalog", () => workspace().then(authoring.catalog))
  methods.handle("mako:native-authoring-view", (target: AuthoringTarget) => workspace().then((cwd) => authoring.view(cwd, target)))
  methods.handle("mako:native-authoring-preview", (target: AuthoringTarget, change: AuthoringChange) => workspace().then((cwd) => authoring.preview(cwd, target, change)))
  methods.handle("mako:native-authoring-apply", (target: AuthoringTarget, change: AuthoringChange, revision: string | null) =>
    workspace().then((cwd) => authoring.apply(cwd, target, change, revision)))
}

/** Plugins, MCP servers, skills and each harness's own instructions, as people manage them. */
export function declareToolMethods(methods: MethodTable, { tools, control, workspace, dataRoot, machine, warmLaunch }: ToolMethodsDeps): void {
  const { mcp, skills, authoring } = tools
  declareBackupHistoryMethods(methods, () => tools.history)
  const plugins = pluginsDir(dataRoot)
  methods.handle("mako:list-plugins", () => listPlugins(plugins))
  methods.handle("mako:plugins-dir", () => plugins)
  methods.handle("mako:write-plugin", (id: string, source: string) => writePlugin(plugins, id, source))
  methods.handle("mako:delete-plugin", (id: string) => deletePlugin(plugins, id))
  methods.handle("mako:reveal-plugins", async () => {
    await presentMachine(machine).open(plugins)
  })
  methods.handle("mako:mcp-discover", () => workspace().then(mcp.discover))
  // The person's Try again on a server that waits after failed starts: the next launch starts it.
  methods.handle("mako:mcp-retry", (server: string) => tools.mcpFailures.forgetNamed(server))
  /** Someone is writing a new conversation's first message in `cwd`; listing its MCP servers now lets the launch find them cached. */
  methods.handle("mako:launch-prewarm", (cwd: string) => {
    if (isAbsolute(cwd)) void mcp.discover(cwd).catch(() => undefined)
    // And what the launch loads into the host: in memory already unless the host sat idle or the harness is new here.
    warmLaunch?.()
  })
  methods.handle("mako:integrations", () =>
    workspace().then(async (cwd) => {
      const opened = await control("the integrations' catalog")
      await opened.ensureLocalControl().catch(() => null)
      const [snapshot, github, driver, permissions] = await Promise.all([
        mcp.discover(cwd),
        githubStatus(cwd),
        opened.driverStatus(),
        opened.computerPermissions(),
      ])
      return integrationCatalog(snapshot, permissions, github.authenticated, opened.browser.status(), driver)
    })
  )
  methods.handle("mako:mcp-list-change", async (change: McpListChange) => {
    const list = tools.mcpList
    if (!list) throw new Error("This host keeps no MCP servers of its own.")
    const enrollment = list.enrollment
    const cwd = await workspace()
    list.checkEnrollment(enrollment)
    await list.change(change)
    return mcp.discover(cwd)
  })
  methods.handle("mako:mcp-sync-preview", (serverId: string, target: McpSyncTarget) =>
    workspace().then(async (cwd) => tools.mcpSync.preview(await mcp.discover(cwd), serverId, target))
  )
  methods.handle("mako:mcp-sync-apply", (serverId: string, target: McpSyncTarget) =>
    workspace().then(async (cwd) => {
      const snapshot = await mcp.discover(cwd)
      await tools.mcpSync.apply(snapshot, serverId, target)
      return mcp.discover(cwd)
    })
  )
  methods.handle("mako:skills-discover", () => workspace().then(skills.discover))
  declareAuthoringMethods(methods, authoring, workspace)
  methods.handle("mako:skills-resolve", (names: string[], harness: string) =>
    workspace().then(async (cwd) => resolveSkillReferences(await skills.discover(cwd), names, harness))
  )
  methods.handle("mako:skills-sync-preview", (skillId: string, target: SkillSyncTarget) =>
    workspace().then(async (cwd) => tools.skillSync.preview(await skills.discover(cwd), skillId, target))
  )
  methods.handle("mako:skills-remove-preview", (skillId: string, target: SkillSyncTarget) =>
    workspace().then(async (cwd) => tools.skillSync.previewRemove(await skills.discover(cwd), skillId, target))
  )
  methods.handle("mako:skills-sync-apply", (skillId: string, targets: SkillSyncTarget[]) =>
    workspace().then(async (cwd) => {
      const snapshot = await skills.discover(cwd)
      const source = snapshot.skills.find((skill) => skill.id === skillId)?.origins[0]
      const ordered = [...targets].sort((left, right) => {
        const matches = (target: SkillSyncTarget) =>
          source?.provider === target.provider &&
          source.account === target.account &&
          source.scope === target.scope
        return Number(matches(left)) - Number(matches(right))
      })
      for (const target of ordered) {
        await tools.skillSync.apply(snapshot, skillId, target)
      }
      return skills.discover(cwd)
    })
  )
}
export { retireLegacyMcpServers, type LegacyMcpOutcome } from "./mcp-legacy.js"
export { McpProxy, type HandedStdio } from "./mcp-proxy.js"
export { ownStdioServers, throughMakoEndpoint } from "./handed-stdio.js"
export { SkillAccount } from "./skill-account.js"
export { RulesAccount, accountRulesRoot } from "./rules-account.js"
export { SkillTool, declareSkillToolMethods } from "./skill-tool.js"
export { SkillSnapshots } from "./skill-snapshots.js"
export { BackupHistory, declareBackupHistoryMethods } from "./backup-history.js"
export { workspaceBases } from "./skill-registry.js"
export { McpProposals } from "./mcp-proposals.js"
export { HookTool, declareHookToolMethods, declareConfigProposalMethods } from "./hook-tool.js"
export { diffLines } from "./authoring-text.js"
export { CREDENTIAL_TEXT } from "./skill-folder.js"
export { McpTool, ThreadServers, declareMcpToolMethods } from "./mcp-tool.js"
export { McpListAccount, followedServers } from "./mcp-list-account.js"
export { McpOAuth } from "./mcp-oauth.js"
