import { getMako } from "@/lib/bridge"
import { github } from "@/state/github"

/**
 * Connecting GitHub on this Mac (Settings › Projects & Git's GitHub on this Mac): installing gh, its device sign-in, and signing it
 * in with the account's token. Apart from `github`, so the desk's start doesn't load what only that row needs.
 */
export const githubConnect = {
  /** Starts `gh`'s sign-in on this Mac: the one-time code, and GitHub's page to enter it on. */
  startSignIn: () => getMako().githubSignIn(),
  /** Installs the GitHub CLI, then reads gh's standing again. */
  async installCli() {
    const installed = await getMako().githubCliInstall()
    await github.reloadStatus()
    return installed
  },
  /** Resolves once the sign-in started here ends, confirmed by GitHub or not. */
  signInFinished: () => getMako().githubSignInFinished(),
  cancelSignIn: () => getMako().githubSignInCancel(),
  /** Signs gh in with the account's GitHub token, then reads gh's standing again. */
  async signInFromAccount() {
    const end = await getMako().githubSignInAccount()
    if (end.signedIn) await github.reloadStatus()
    return end
  },
  openPage: (url: string) => getMako().openUrl(url),
}
