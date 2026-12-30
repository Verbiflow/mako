import { CpuIcon, FolderGit2Icon, GaugeIcon, GitBranchIcon, KeyRoundIcon, LaptopIcon, PaletteIcon, PlugIcon, SlidersHorizontalIcon, WrenchIcon } from "lucide-react"
import type { SettingsSection } from "@/components/settings/sections/manifest"
import { SettingsParts } from "@/components/settings/sections/parts"
import { AgentsSettings } from "./agents-settings"
import { ModelsSettings } from "./models-settings"
import { UsageSettings } from "./usage-settings"
import { WebDevices } from "./devices"
import { Fins } from "./fins"
import { WebCloudAccess } from "./cloud-access-settings"
import { WebApiKeys } from "./api-keys-settings"
import { AccountGroup, Appearance, Conversation, Diagnostics, Notifications, PullRequests, Setups, ThisBrowser, WebSharedLinks } from "./settings"

/**
 * Settings as a laptop's browser draws them, in the desktop's own panes (`SettingsPanes`): the sections a browser can
 * reach, under the desktop's ids (their deep links land here as on the desk), titles, groups and icons, each drawn by
 * the web's own group of the same settings. What lives only on a Mac (its MCP, Git, storage, updates, model keys) stays in its
 * own Settings. API keys are the account's, so a browser makes and revokes them as a Mac does.
 */
export function webSettingsSections(onSetup: (project: string) => void): readonly SettingsSection[] {
  return [
    { id: "agents", title: "Accounts", group: "Agents", icon: KeyRoundIcon, keywords: ["harness", "sign in", "signed in", "models", "mac"], perHarness: true, Component: AgentsSettings },
    { id: "models", aliases: ["fins"], title: "Models", group: "Agents", icon: CpuIcon, keywords: ["model", "your models", "order", "default", "pin", "run out", "runs out", "limit", "wait", "continue", "next", "fins", "apex", "rules", "at once"], perHarness: true, Component: () => (
      <SettingsParts page="Models" parts={[{ title: "Models", Component: ModelsSettings }, { title: "Fins", Component: Fins }]} />
    ) },
    { id: "usage", title: "Usage", group: "Agents", icon: GaugeIcon, keywords: ["cost", "spend", "tokens", "limits", "plan"], Component: UsageSettings },
    { id: "general", aliases: ["notifications", "transcript"], title: "General", group: "App", icon: SlidersHorizontalIcon, keywords: ["push", "quiet hours", "alerts", "notifications", "steer", "queue", "send", "conversation"], Component: () => (
      <SettingsParts page="General" parts={[{ title: "Notifications", Component: Notifications }, { title: "Conversation", Component: Conversation }]} />
    ) },
    { id: "appearance", title: "Appearance", group: "App", icon: PaletteIcon, keywords: ["theme", "dark", "light"], Component: Appearance },
    { id: "projects", aliases: ["setup", "apps"], title: "Projects", group: "Work", icon: FolderGit2Icon, keywords: ["project", "setup", "files", "accounts", "environments"], Component: () => <Setups onOpen={onSetup} /> },
    { id: "git", aliases: ["pull-requests"], title: "Git", group: "Work", icon: GitBranchIcon, keywords: ["github", "token", "commits", "author", "pull requests"], rows: [{ title: "Pull requests" }], Component: () => (
      <SettingsParts page="Git" parts={[{ title: "Pull requests", Component: PullRequests }]} />
    ) },
    { id: "integrations", aliases: ["cloud-access", "api-keys", "api"], title: "Integrations", group: "Work", icon: PlugIcon, keywords: ["api", "api key", "key", "token", "bearer", "webhook", "revoke", "cloud", "AWS", "IAM", "role", "Google Cloud", "GCP", "Azure", "Vault", "OIDC", "trust policy", "credentials", "account", "cloud access"], rows: [{ title: "API keys" }, { title: "Cloud access" }], Component: () => (
      <SettingsParts page="Integrations" parts={[{ title: "API keys", Component: WebApiKeys }, { title: "Cloud access", Component: WebCloudAccess }]} />
    ) },
    { id: "account", aliases: ["devices"], title: "Devices & sync", group: "Mako", icon: LaptopIcon, keywords: ["sign out", "email", "browser", "devices", "mac", "machine", "phone", "add a machine", "share", "shared links", "stop sharing"], Component: () => (
      <>
        <AccountGroup />
        <WebDevices />
        <WebSharedLinks />
        <ThisBrowser />
      </>
    ) },
    { id: "maintenance", aliases: ["diagnostics"], title: "Maintenance", group: "Mako", icon: WrenchIcon, keywords: ["connection", "logs", "copy", "diagnostics"], Component: Diagnostics },
  ]
}
