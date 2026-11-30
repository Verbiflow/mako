import type { GitHubAccessAnswer } from "../contracts/cloud-threads.js"

/**
 * A move's repositories weighed before anything is made: one its cloud machine couldn't clone refuses the move here and
 * now, with what fixes it, rather than after a machine booted and failed (13 of 14 production moves, 2026-11-03..10,
 * each refused 2 to 25 s after the person asked, in Git's "repository not found"). A public repository needs nothing;
 * a private one needs Mako's GitHub App on it and the person able to read it, which the cloud says.
 */

/** A repository the cloud can't clone yet, and the page that fixes it when installing the App does. */
export class MoveAccessError extends Error {
  readonly repository: string
  readonly install: string | undefined
  constructor(repository: string, message: string, install?: string) {
    super(message)
    this.name = "MoveAccessError"
    this.repository = repository
    this.install = install
  }
}

export type MoveAccessDeps = {
  /** Whether anyone can clone it: GitHub's smart-HTTP refs, read with no credential. */
  isPublic?(url: string): Promise<boolean>
  /** The cloud's answer for a private one; undefined from a cloud that can't say, which then isn't asked. */
  access?(url: string): Promise<GitHubAccessAnswer | undefined>
}

const NAMED = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/

/** Anonymous read of a repository's refs: GitHub answers 200 for a public one, 401 for a private or missing one. */
export async function publicOnGitHub(url: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const named = NAMED.exec(url)
  if (!named) return false
  const response = await fetchFn(`https://github.com/${named[1]}/${named[2]}.git/info/refs?service=git-upload-pack`, { redirect: "manual", signal: AbortSignal.timeout(8_000) })
  await response.body?.cancel()
  return response.status === 200
}

/**
 * Throws `MoveAccessError` for the first repository (of `urls`, the Thread's own first) a cloud machine couldn't clone.
 * A check that can't be made (offline, an older cloud) refuses nothing: the machine's clone still says why.
 */
export async function checkMoveAccess(deps: MoveAccessDeps, urls: readonly string[]): Promise<void> {
  const { isPublic, access } = deps
  if (!isPublic || !access) return
  const answers = await Promise.all([...new Set(urls)].map(async (url) => {
    if (await isPublic(url).catch(() => false)) return undefined
    const answer = await access(url).catch(() => undefined)
    return answer && { url, answer }
  }))
  for (const each of answers) {
    if (!each || each.answer.state === "granted" || each.answer.state === "none") continue
    const named = NAMED.exec(each.url)
    const repository = named ? `${named[1]}/${named[2]}` : each.url
    const { state, install } = each.answer
    if (state === "not-installed")
      throw new MoveAccessError(repository, `Mako's GitHub App can't read ${repository} yet, so a cloud machine couldn't clone it. Give the App access to it; the move goes on once it can.`, install)
    if (state === "denied") throw new MoveAccessError(repository, `Your GitHub account can't read ${repository}, so a cloud machine couldn't clone it.`)
    throw new MoveAccessError(repository, `Mako can't tell who you are on GitHub, so a cloud machine couldn't clone ${repository}: sign in to Mako with GitHub.`)
  }
}
