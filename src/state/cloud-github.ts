import type { GitHubAccessAnswer } from "@mako/host/contracts/cloud-threads"
import { getMako } from "@/lib/bridge"

/** What the account says of a cloud machine's access to a repository: why there's none, and the App's install page when installing it is what fixes it. */
export type CloudRepositoryAccess = Pick<GitHubAccessAnswer, "state" | "install">

/** A cloud machine's access to `repo` (`owner/name`), as the account says it; undefined when it couldn't be asked. */
export async function cloudAccessFor(repo: string): Promise<CloudRepositoryAccess | undefined> {
  return await getMako().githubAccess(`https://github.com/${repo}`).catch(() => undefined)
}
