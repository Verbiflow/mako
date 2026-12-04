import { getMako } from "@/lib/bridge"

/**
 * Where installing Mako's GitHub App gives a cloud machine access to `repo` (`owner/name`), as the account says it; none
 * when the App is already there or installing it isn't what's missing.
 */
export async function appInstallFor(repo: string): Promise<string | undefined> {
  const answer = await getMako().githubAccess(`https://github.com/${repo}`).catch(() => undefined)
  return answer?.install
}
