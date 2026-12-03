import { MAKO_LIST_PROVIDER, onMakoList } from "../contracts/mcp-reach.js"
import type { IntegrationCatalogSnapshot, IntegrationCategory, IntegrationConnection, IntegrationRecord, MakoComputerPermissions, McpProvider, McpRegistrySnapshot, McpServerRecord, CuaDriverStatus } from "../contracts/mcp-skills-integrations.js"
import type { BrowserControlStatus } from "@mako/control-runtime/contracts"

interface Definition {
  id: string
  label: string
  description: string
  category: IntegrationCategory
  trust: IntegrationRecord["trust"]
  auth: IntegrationRecord["auth"]
  capabilities: string[]
  events: string[]
  patterns: RegExp[]
  setupUrl?: string
}

const DEFINITIONS: Definition[] = [
  {
    id: "linear",
    label: "Linear",
    description: "Find, create, and update issues and projects.",
    category: "Planning",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Issues", "Projects", "Comments"],
    events: [],
    patterns: [/linear/i],
    setupUrl: "https://linear.app/docs/mcp",
  },
  {
    id: "github",
    label: "GitHub",
    description: "Work with repositories, issues, pull requests, and actions.",
    category: "Development",
    trust: "official",
    auth: "provider-cli",
    capabilities: ["Repositories", "Issues", "Pull requests", "Actions"],
    events: [],
    patterns: [/github/i],
    setupUrl: "https://github.com/github/github-mcp-server",
  },
  {
    id: "slack",
    label: "Slack",
    description: "Read and send channel and thread messages.",
    category: "Communication",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Channels", "Messages", "Threads", "Send"],
    events: [],
    patterns: [/slack/i],
  },
  {
    id: "notion",
    label: "Notion",
    description: "Read and update pages, databases, and comments.",
    category: "Productivity",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Pages", "Databases", "Comments"],
    events: [],
    patterns: [/notion/i],
  },
  {
    id: "teams",
    label: "Microsoft Teams",
    description: "Read channels and work with team conversations.",
    category: "Communication",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Channels", "Messages", "Members"],
    events: [],
    patterns: [/teams|microsoft.*graph/i],
  },
  {
    id: "sentry",
    label: "Sentry",
    description: "Investigate issues, events, releases, and traces.",
    category: "Development",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Issues", "Events", "Releases", "Traces"],
    events: [],
    patterns: [/sentry/i],
  },
  {
    id: "google",
    label: "Google Workspace",
    description: "Use signed-in Google apps through a local browser session.",
    category: "Productivity",
    trust: "official",
    auth: "local-browser",
    capabilities: ["Gmail", "Calendar", "Drive", "Docs", "Sheets"],
    events: [],
    patterns: [/gmail|google|gdrive|calendar/i],
  },
  {
    id: "atlassian",
    label: "Atlassian",
    description: "Search and update Jira, Confluence, and Bitbucket.",
    category: "Planning",
    trust: "official",
    auth: "provider-oauth",
    capabilities: ["Jira", "Confluence", "Bitbucket"],
    events: [],
    patterns: [/atlassian|jira|confluence/i],
    setupUrl: "https://www.atlassian.com/platform/remote-mcp-server",
  },
]

function haystack(server: McpServerRecord): string {
  return [server.name, server.url, server.command].filter(Boolean).join(" ")
}

function providers(servers: McpServerRecord[]): McpProvider[] {
  return [
    ...new Set(
      servers.flatMap((server) =>
        server.origins.flatMap((origin) =>
          origin.provider === MAKO_LIST_PROVIDER ? [] : [origin.provider]
        )
      )
    ),
  ].sort()
}

function serviceConnection(
  definition: Definition,
  servers: McpServerRecord[],
  githubConnected: boolean
): IntegrationConnection {
  const matches = servers.filter((server) =>
    definition.patterns.some((pattern) => pattern.test(haystack(server)))
  )
  if (matches.some((server) => server.conflict)) {
    return {
      kind: "conflict",
      detail: "Conflicting MCP definitions need review",
    }
  }
  const connected = providers(matches)
  if (matches.some(onMakoList)) return { kind: "connected", detail: "Every harness", providers: connected }
  if (connected.length > 0) {
    return {
      kind: "connected",
      detail: connected.join(", "),
      providers: connected,
    }
  }
  if (definition.id === "github" && githubConnected) {
    return { kind: "ready", detail: "Signed in with GitHub CLI" }
  }
  return {
    kind: "setup",
    detail: "Connect through an agent’s provider-owned sign-in",
  }
}

function localBrowserConnection(
  browsers: BrowserControlStatus[]
): IntegrationConnection {
  if (browsers.some((browser) => browser.connection.status === "connected"))
    return { kind: "ready", detail: "Local browser connected" }
  return {
    kind: "setup",
    detail: browsers.some(
      (browser) => browser.connection.status === "awaiting-approval"
    )
      ? "Waiting for browser connection approval"
      : "Connect a browser in Settings",
  }
}

function localConnection(
  permissions: MakoComputerPermissions,
  driver?: CuaDriverStatus
): IntegrationConnection {
  if (!driver?.executable)
    return {
      kind: "unavailable",
      detail: driver?.detail ?? "CUA Driver is not installed",
    }
  // A Linux desktop's own ask: its one action, or the login that finishes it (nothing to press meanwhile).
  const asked = permissions.desktop?.find((permission) => permission.state !== "granted" && permission.state !== "unavailable")
  if (asked?.state === "restart") return { kind: "unavailable", detail: "Log out and back in once to finish" }
  if (asked?.state === "blocked")
    return { kind: "unavailable", detail: asked.reason === "extension-list" ? "Install GNOME's gnome-extensions tool" : "Reinstall Mako at a plain path" }
  if (asked?.state === "extensions-off") return { kind: "needs-permission", detail: "Turn on GNOME's user extensions" }
  if (asked) return { kind: "needs-permission", detail: asked.id === "gnome-shell-helper" ? "Install Mako's Shell helper" : "Allow window capture" }
  if (!permissions.accessibility || permissions.screenRecording !== "granted") {
    return {
      kind: "needs-permission",
      detail: "Grant Accessibility and Screen Recording",
    }
  }
  if (driver?.outdated) return { kind: "needs-update", detail: driver.detail }
  return {
    kind: "ready",
    detail: permissions.persistentAcrossUpdates
      ? "Runs locally under Mako permissions"
      : "Granted for this build; unsigned updates may require access again",
  }
}

export function integrationCatalog(
  snapshot: McpRegistrySnapshot,
  permissions: MakoComputerPermissions,
  githubConnected: boolean,
  browsers: BrowserControlStatus[] = [],
  driver?: CuaDriverStatus
): IntegrationCatalogSnapshot {
  const services: IntegrationRecord[] = DEFINITIONS.map((definition) => ({
    ...definition,
    connection:
      definition.auth === "local-browser"
        ? localBrowserConnection(browsers)
        : serviceConnection(definition, snapshot.servers, githubConnected),
  }))
  const local: IntegrationRecord[] = [
    {
      id: "local-browser",
      label: "Browser Use",
      description: "Control your existing local Chrome through CDP.",
      category: "Local",
      trust: "mako",
      auth: "local-permission",
      capabilities: ["Local Chrome", "Inspect", "Interact", "Capture"],
      events: [],
      connection: localBrowserConnection(browsers),
    },
    {
      id: "computer-use",
      label: "Computer use",
      description: "Operate local applications without moving your pointer.",
      category: "Local",
      trust: "mako",
      auth: "local-permission",
      capabilities: ["Read UI", "Click", "Type", "Capture"],
      events: [],
      connection: localConnection(permissions, driver),
    },
    {
      id: "apple-mail",
      label: "Apple Mail",
      description: "Use Mail through Mako’s local application controls.",
      category: "Local",
      trust: "mako",
      auth: "local-permission",
      capabilities: ["Read UI", "Draft", "App automation"],
      events: [],
      connection: localConnection(permissions, driver),
    },
    {
      id: "apple-messages",
      label: "Apple Messages",
      description: "Use Messages through Mako’s local application controls.",
      category: "Local",
      trust: "mako",
      auth: "local-permission",
      capabilities: ["Read UI", "Draft", "App automation"],
      events: [],
      connection: localConnection(permissions, driver),
    },
  ]
  return {
    generatedAt: Date.now(),
    integrations: [...services, ...local],
  }
}
