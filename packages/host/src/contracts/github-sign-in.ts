/** Signing `gh` in from Mako (`git/github-sign-in.ts`): the one-time code and the page it's entered on. */
export type GitHubSignInStart = { code: string; url: string }
/** How the sign-in ended: GitHub confirmed it, or why not, in words for people. */
export type GitHubSignInEnd = { signedIn: true } | { signedIn: false; reason: string }
