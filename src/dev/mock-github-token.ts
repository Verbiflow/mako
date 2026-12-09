import type { CommitAuthor, GitHubAuthorship } from "@mako/host/contracts/github-authorship"
import type { GitHubTokenListing } from "@mako/host/contracts/github-person"

/**
 * "Open pull requests as me" and who cloud commits are authored as, for `?mock`: off until a token is saved, and As
 * you. Saving checks the shape a GitHub token has and answers after a moment, as the cloud does; one ending `refused` is
 * refused with GitHub's words, so the form's error can be seen. The group's other states are rendered from authorships
 * of their own in `scripts/test-commit-authorship.tsx`.
 */
export function mockGitHubToken() {
  const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
  let kept: GitHubTokenListing | null = null
  let as: CommitAuthor = "you"
  const authorship = (): GitHubAuthorship => ({ as, pullRequests: as === "mako" ? "mako" : kept ? "you" : "mako-fallback", login: kept?.login ?? null })
  const pause = () => new Promise((resolve) => setTimeout(resolve, 700))
  return {
    githubToken: async () => kept,
    githubTokenSave: async (token: string, repository?: string) => {
      await pause()
      if (token.endsWith("refused")) throw new Error(`This token can't reach ${repository ?? "acme/shop"}. Give it access to that repository on GitHub.`)
      kept = { login: "ada", savedAt: new Date().toISOString(), expiresAt: daysFromNow(90) }
      return kept
    },
    githubTokenRemove: async () => {
      await pause()
      kept = null
    },
    githubAuthorship: async () => authorship(),
    githubAuthorshipSave: async (next: CommitAuthor) => {
      await pause()
      as = next
      return authorship()
    },
  }
}
