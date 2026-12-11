import { nodePlatform } from "./platform.js"

/**
 * What every Chromium that Mako starts on a profile of its own passes, so it never reaches the operating system's
 * keychain. Chromium encrypts cookies and saved passwords with a key it keeps in the login keychain on macOS
 * ("Chromium Safe Storage") and in the desktop's secret service on Linux. A scratch or machine profile reaching for
 * it shows the person a keychain dialog, and Chromium's network service can wait on that key before it sends a
 * request, so navigations stall while the dialog is open. On macOS, `--use-mock-keychain` keeps the key in the
 * profile. On Linux, `--password-store=basic` does the same and never calls the secret service, which can hang a
 * machine without one. Windows keeps the key with DPAPI, which never asks. A person's own browser, started on their
 * own profile, never gets these: its cookies are encrypted with their real key.
 */
export function ownProfileChromiumFlags(platform: NodeJS.Platform = nodePlatform()): string[] {
  if (platform === "darwin") return ["--use-mock-keychain"]
  if (platform === "linux") return ["--password-store=basic"]
  return []
}
