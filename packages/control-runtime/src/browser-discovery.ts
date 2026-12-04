import {
  mergeInstalledBrowsers,
  type InstalledBrowsers,
} from "./browser-installed.js"
import { extensionBrowsers } from "./browser-extension-registration.js"
import { registeredDeskBrowsers } from "./desk-browser-registration.js"

export interface LocalBrowser {
  id: string
  name: string
  endpoint: () => Promise<string>
  requiresApproval?: boolean
  applicationPath?: string
  setupRequired?: boolean
  icon?: string
  product?: string
  profileName?: string
  transport?: "extension" | "direct"
  kind?: "chromium" | "desk"
  profile?: string
  origin?: string
  sourceRoot?: string
  /** A desk whose host refuses every call outside the fixture allowlist. */
  fixture?: true
  /**
   * Its tabs open in front, whatever the opener asked: a browser drawn on a display that is the agents' own (the
   * machine's, headed on a cloud machine's desktop), whose picture is the preview. A tab opened behind another is
   * nowhere in it, and nobody else's tab is covered.
   */
  foreground?: true
}

export async function localBrowsers(
  installedBrowsers: InstalledBrowsers,
  additionalApplications: string[] = []
): Promise<LocalBrowser[]> {
  const [installed, extensions] = await Promise.all([
    installedBrowsers.list(additionalApplications),
    extensionBrowsers(),
  ])
  return [
    ...mergeInstalledBrowsers(installed, extensions),
    ...registeredDeskBrowsers(),
  ]
}
