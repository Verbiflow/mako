import { z } from "zod"

/** Signing `gh` in from Mako (`git/github-sign-in.ts`): the one-time code and the page it's entered on. */
export type GitHubSignInStart = { code: string; url: string }
/** How the sign-in ended: GitHub confirmed it, or why not, in words for people. */
export type GitHubSignInEnd = { signedIn: true } | { signedIn: false; reason: string }
/**
 * Who the person's cloud Threads are on GitHub, as the account says it: from their sign-in with GitHub, or linked by
 * Connect GitHub. Mako's GitHub App gives a cloud machine a repository's token only for a GitHub user who can read it.
 */
export const GitHubCloudAccountSchema = z.lazy(() => z.object({
  id: z.string().regex(/^\d{1,20}$/),
  login: z.string().min(1).max(100).nullable(),
  source: z.enum(["sign-in", "linked"]),
  linkedAt: z.string().optional(),
}))
/** Only the exact link confirmed on this enrollment can be removed. */
export type GitHubDisconnect = { account: string; device: string; createdAt: string; id: string; linkedAt: string }
export type GitHubDisconnectResult = "disconnected" | "changed" | "unavailable"
export type GitHubCloudAccount = z.infer<typeof GitHubCloudAccountSchema>
/** The account's answer: who, or none when Mako knows no GitHub account of the person's. */
export const GitHubCloudAccountAnswerSchema = z.lazy(() => z.object({ github: GitHubCloudAccountSchema.nullable(), deviceLink: z.boolean().optional(), projectRead: z.boolean().optional() }))

/**
 * Connect GitHub through Mako's GitHub App's device flow, from any of the person's devices: the code they enter on
 * GitHub's page (`verificationUri`), and the flow's ID to ask how it went, no sooner than `intervalMs` apart. GitHub's
 * device code stays in the account.
 */
export const GitHubDeviceStartSchema = z.lazy(() => z.object({
  flow: z.uuid(),
  userCode: z.string().min(1).max(32),
  verificationUri: z.url().refine((url) => url.startsWith("https://github.com/"), "GitHub's own page"),
  expiresAt: z.number().int().positive(),
  intervalMs: z.number().int().positive(),
}))
export type GitHubDeviceStart = z.infer<typeof GitHubDeviceStartSchema>
/** How a device flow stands: waiting (ask again after `retryInMs`), linked, or over and why. */
export const GitHubDevicePollSchema = z.lazy(() => z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending"), retryInMs: z.number().int().nonnegative() }),
  z.object({ state: z.literal("linked"), github: GitHubCloudAccountSchema.nullable() }),
  z.object({ state: z.enum(["expired", "denied", "gone"]) }),
  z.object({ state: z.literal("failed"), said: z.string().max(300) }),
]))
export type GitHubDevicePoll = z.infer<typeof GitHubDevicePollSchema>
/**
 * Connect GitHub for the cloud (`mako:github-connect`): this Mac's `gh` sign-in told the account who the person is on
 * GitHub, once, and the account kept only that; or `gh` isn't signed in here, which signing it in fixes.
 */
export type GitHubConnectAnswer = { connected: true; github: GitHubCloudAccount } | { connected: false; reason: "no-sign-in" }
/** How the GitHub CLI was installed for the person: with Homebrew, or GitHub's own release put in `~/.local/bin`. */
export type GitHubCliInstall = { via: "homebrew" } | { via: "release"; version: string; path: string }
