/* ------------------------------------------------------------------ */
/* MCP servers                                                         */
/* ------------------------------------------------------------------ */

export interface ToolSummary {
  name: string
  description?: string
  active: boolean
  source?: string
}

export interface CommandSummary {
  name: string
  description?: string
  source?: string
}

export interface SkillSummary {
  name: string
  description: string
  source?: string
}

export type SkillProvider = McpProvider | "agents"
export type SkillScope = "user" | "workspace"

export interface SkillOrigin {
  provider: SkillProvider
  account: string
  scope: SkillScope
  provenance: string
  /** This copy's package hash; differs from the record's when the copies have drifted apart. */
  hash: string
}

export interface SkillRecord {
  id: string
  name: string
  description: string
  hash: string
  bytes: number
  files: number
  portable: boolean
  origins: SkillOrigin[]
  license?: string
  compatibility?: string
  allowedTools?: string[]
  /**
   * `disable-model-invocation: true` in the frontmatter: only the user may
   * invoke it. A typed `$name` is exactly that invocation, so a handover
   * carries it like any other skill; the menu labels it `manual`.
   */
  manual?: boolean
  blockReason?: string
  conflict?: "name" | "drift"
}

export interface SkillProviderStatus {
  id: Exclude<SkillProvider, "agents">
  label: string
  account: string
  available: boolean
  /**
   * Whether the installed CLI loads `~/.agents/skills` and `.agents/skills`
   * on its own. Declared by the provider module and read as `false` until
   * verified against the CLI, so an unverified provider is handed the skill
   * in the prompt rather than trusted to find it.
   */
  readsUniversalRoot: boolean
  /** Whether it loads a project's `.agents/skills` itself; `readsUniversalRoot` when absent. */
  readsUniversalWorkspace?: boolean
  /** Whether it loads this snapshot's project skills; Grok doesn't in a folder its person hasn't trusted. */
  readsWorkspace: boolean
  /** Whether a launch of it by Mako loads the Thread's own skills (`ProviderSkillSource.readsThreadSkills`). */
  readsThreadSkills?: boolean
}

/**
 * How a `$skill` typed into a message reaches the selected provider.
 *
 * `native`: the provider's own roots (or a universal root it is known to
 * read) hold the skill, so it loads it itself and the prompt only points at
 * it. `handover`: the skill lives somewhere this provider does not read, so
 * Mako carries the instructions inside the message and names the directory
 * that holds the skill's supporting files. `missing`: no skill of that name
 * anywhere Mako looks; the token goes out as typed.
 */
export type SkillDelivery =
  | { kind: "native"; path: string }
  | {
      kind: "handover"
      path: string
      from: SkillProvider
      /** Where it came from, as the prompt and the chip say it: from the snapshot's labels, never the window's state. */
      source: string
    }
  | { kind: "missing" }

/** One resolved `$skill` reference, ready to be written into a prompt. */
export interface SkillReference {
  name: string
  delivery: SkillDelivery
  description?: string
  hash?: string
  /** SKILL.md without its frontmatter; present for a handover within the size cap. */
  body?: string
  /** The body exceeded the cap, so the prompt points at SKILL.md instead of carrying it. */
  oversize?: boolean
}

export interface SkillRegistrySnapshot {
  cwd: string
  generatedAt: number
  skills: SkillRecord[]
  providers: SkillProviderStatus[]
}

export interface SkillSyncTarget {
  provider: Exclude<SkillProvider, "agents">
  account: string
  scope: SkillScope
}

export interface SkillSyncPreview {
  skillId: string
  target: SkillSyncTarget
  action: "add" | "replace" | "remove" | "unchanged" | "blocked"
  summary: string
  blockReason?: string
}

export interface Capabilities {
  tools: ToolSummary[]
  commands: CommandSummary[]
  skills: SkillSummary[]
}

/** Open provider id; MCP-capable harnesses register at host composition. */
export type McpProvider = string & {}
export type McpTransport = "stdio" | "http" | "sse"
export type McpScope = "user" | "workspace" | "effective"

export interface McpRegistryProviderStatus {
  id: McpProvider
  label: string
  account: string
  available: boolean
  source: string
  detail?: string
}

export interface McpServerDefinition {
  name: string
  transport: McpTransport
  command?: string
  args?: string[]
  url?: string
  envNames: string[]
  headerNames: string[]
  portable: boolean
  blockReason?: string
}

export interface McpServerOrigin {
  provider: McpProvider | "mako"
  account: string
  scope: McpScope
  provenance: string
  /** Native source-local disablement; absence keeps the source's default enabled state. */
  enabled?: boolean
  /** On Mako's list, signed in: it follows the account, so it's on every device and a removal reaches them all. */
  everyDevice?: true
  /**
   * On Mako's list, a stdio server: whether it runs once for every Thread on this device, which every harness reaches
   * through Mako's endpoint (`McpProxy`), or once for each harness session, which each harness starts itself.
   */
  shared?: boolean
}

export interface McpServerRecord extends McpServerDefinition {
  id: string
  origins: McpServerOrigin[]
  conflict?: "name" | "drift"
  availability?: "available" | "unavailable" | "unknown"
  detail?: string
  /** On Mako's list: the secrets it names whose values aren't saved yet, so no launch gets it. */
  missing?: string[]
  /** On Mako's list, a server that signs in with OAuth: whether the person has (`McpOAuth`). */
  signIn?: "needed" | "signed-in"
}

/**
 * A server on Mako's own list (`tools/mcp-list.ts`), which every harness gets. `secrets` names what it needs and never
 * holds a value: a stdio server's environment variables, an HTTP server's headers. Their values are kept in Mako's
 * secret store and reach only the server, through Mako's endpoint (`tools/mcp-proxy.ts`).
 */
export type McpListServer = {
  name: string
  enabled: boolean
  secrets: string[]
  /**
   * The project it's for, by its repository (`projectKey`: `github.com/<owner>/<name>[/<folder>]`), or by its folder's
   * path where that has no GitHub remote: only Threads there get it. Absent: every Thread.
   */
  project?: string
} & (
  | { transport: "stdio"; command: string; args: string[] }
  /** `oauth`: it asks for a sign-in (a 401 to an unauthenticated request), which the person gives on its card (`McpOAuth`). */
  | { transport: "http" | "sse"; url: string; auth?: "oauth" }
)

/** What Settings asks of Mako's list: add or replace one (`replaces` renames), switch one, remove one. */
export type McpListChange =
  | { action: "put"; server: McpListServer; replaces?: string }
  | { action: "enable"; name: string; enabled: boolean }
  /** A stdio server: whether it runs once for every Thread on this device, or once for each harness session. */
  | { action: "share"; name: string; shared: boolean }
  | { action: "remove"; name: string }
  /** One secret's value for a server on the list; `null` forgets it. Never read back. */
  | { action: "secret"; name: string; secret: string; value: string | null }

export interface McpRegistrySnapshot {
  cwd: string
  generatedAt: number
  servers: McpServerRecord[]
  providers: McpRegistryProviderStatus[]
}

export interface MakoComputerPermissions {
  supported: boolean
  persistentAcrossUpdates: boolean
  accessibility: boolean
  screenRecording:
    "not-determined" | "denied" | "restricted" | "granted" | "unknown"
  /**
   * What a Linux desktop asks of the person, each with where it stands (`desktop-grants.ts`); absent elsewhere and
   * where the desktop asks for nothing. While one is `needed` or `restart`, `screenRecording` is not granted.
   */
  desktop?: MakoDesktopPermission[]
}

/**
 * - `kwin-window-capture` (KDE): KWin's own capture of a window, allowed by a desktop entry for Mako's driver.
 * - `gnome-shell-helper` (GNOME): the Shell extension that lists and activates windows. `extensions-off` is
 *   installed with GNOME's user extensions turned off, which the same action turns on; `restart` is installed and not
 *   yet running: the Shell loads it at the person's next login.
 * - `pointer-input` (KDE Plasma 5): `unavailable`, since its portal has no input connection; Plasma 6.1 has.
 *
 * `blocked` is a grant Mako won't make as things are, with why: the driver sits at a path that isn't plain letters,
 * digits and `/._+-` (`driver-path`), or GNOME's extension list holds an entry Mako won't rewrite and GNOME's own
 * `gnome-extensions` tool isn't installed (`extension-list`).
 */
export interface MakoDesktopPermission {
  id: "kwin-window-capture" | "gnome-shell-helper" | "pointer-input"
  state: "needed" | "extensions-off" | "restart" | "granted" | "unavailable" | "blocked"
  reason?: "driver-path" | "extension-list"
}

/** Installed native computer-control driver against the release Mako verified. */
export interface CuaDriverStatus {
  executable: string | null
  version: string | null
  verified: string
  outdated: boolean
  detail: string
}

export type IntegrationCategory =
  "Communication" | "Planning" | "Development" | "Productivity" | "Local"

export type IntegrationConnection =
  | { kind: "connected"; detail: string; providers: McpProvider[] }
  | { kind: "ready"; detail: string }
  | { kind: "needs-permission"; detail: string }
  | { kind: "needs-update"; detail: string }
  | { kind: "setup"; detail: string }
  | { kind: "unavailable"; detail: string }
  | { kind: "conflict"; detail: string }

export interface IntegrationRecord {
  id: string
  label: string
  description: string
  category: IntegrationCategory
  trust: "official" | "mako" | "community"
  auth:
    | "provider-oauth"
    | "provider-cli"
    | "local-browser"
    | "local-permission"
  capabilities: string[]
  events: string[]
  connection: IntegrationConnection
  setupUrl?: string
}

export interface IntegrationCatalogSnapshot {
  generatedAt: number
  integrations: IntegrationRecord[]
}

export interface McpSyncTarget {
  provider: McpProvider
  account: string
  scope: "user" | "workspace"
}

export interface McpSyncPreview {
  serverId: string
  target: McpSyncTarget
  action: "add" | "replace" | "unchanged" | "blocked"
  summary: string
  blockReason?: string
}
