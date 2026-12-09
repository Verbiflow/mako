import { ActivityIcon, BellIcon, KeyRoundIcon, CloudIcon, CpuIcon, GaugeIcon, CircleUserRoundIcon, FolderGit2Icon, GitPullRequestIcon, MessagesSquareIcon, PaletteIcon, WorkflowIcon } from "lucide-react"
import type { SettingsSection } from "@/components/settings/sections/manifest"
import { AgentsSettings } from "./agents-settings"
import { ModelsSettings } from "./models-settings"
import { UsageSettings } from "./usage-settings"
import { WebDevices } from "./devices"
import { Fins } from "./fins"
import { WebCloudAccess } from "./cloud-access-settings"
import { AccountGroup, Appearance, Conversation, Diagnostics, Notifications, PullRequests, Setups, ThisBrowser } from "./settings"

/**
 * Settings as a laptop's browser draws them, in the desktop's own panes (`SettingsPanes`): the sections a browser can
 * reach, under the desktop's ids (their deep links land here as on the desk), titles, groups and icons, each drawn by
 * the web's own group of the same settings. What lives only on a Mac (its MCP, Git, storage, updates, keys) stays in its
 * own Settings.
 */
export function webSettingsSections(onSetup: (project: string) => void): readonly SettingsSection[] {
  return [
    { id: "agents", title: "Accounts", group: "Agents", icon: KeyRoundIcon, keywords: ["harness", "sign in", "signed in", "models", "mac"], perHarness: true, Component: AgentsSettings },
    { id: "models", title: "Models", group: "Agents", icon: CpuIcon, keywords: ["model", "your models", "order", "default", "pin", "run out", "runs out", "limit", "wait", "continue", "next"], perHarness: true, Component: ModelsSettings },
    { id: "usage", title: "Usage", group: "Agents", icon: GaugeIcon, keywords: ["cost", "spend", "tokens", "limits", "plan"], Component: UsageSettings },
    { id: "fins", title: "Fins", group: "Agents", icon: WorkflowIcon, keywords: ["apex", "rules", "at once", "model"], Component: Fins },
    { id: "notifications", title: "Notifications", group: "App", icon: BellIcon, keywords: ["push", "quiet hours", "alerts"], Component: Notifications },
    { id: "transcript", title: "Conversation", group: "App", icon: MessagesSquareIcon, keywords: ["steer", "queue", "send"], Component: Conversation },
    { id: "appearance", title: "Appearance", group: "App", icon: PaletteIcon, keywords: ["theme", "dark", "light"], Component: Appearance },
    { id: "projects", aliases: ["setup", "apps"], title: "Projects", group: "Projects", icon: FolderGit2Icon, keywords: ["project", "setup", "files", "accounts", "environments"], Component: () => <Setups onOpen={onSetup} /> },
    { id: "pull-requests", aliases: ["git"], title: "Pull requests", group: "Projects", icon: GitPullRequestIcon, keywords: ["github", "token", "commits", "author"], Component: PullRequests },
    { id: "cloud-access", title: "Cloud access", group: "Tools", icon: CloudIcon, keywords: ["cloud", "AWS", "IAM", "role", "Google Cloud", "GCP", "Azure", "Vault", "OIDC", "trust policy", "credentials", "account"], Component: WebCloudAccess },
    { id: "account", aliases: ["devices"], title: "Account", group: "Mako", icon: CircleUserRoundIcon, keywords: ["sign out", "email", "browser", "devices", "mac", "machine", "phone", "add a machine"], Component: () => (
      <>
        <AccountGroup />
        <WebDevices />
        <ThisBrowser />
      </>
    ) },
    { id: "diagnostics", title: "Diagnostics", group: "Mako", icon: ActivityIcon, keywords: ["connection", "logs", "copy"], Component: Diagnostics },
  ]
}
