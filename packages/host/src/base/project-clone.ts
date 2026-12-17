import { statfs } from "node:fs/promises"
import { dirname } from "node:path"
import type { Git } from "@mako/git"
import { PROJECT_GITHUB_VERIFICATION_REQUIRED, PROJECT_PATH_TOO_LONG, PROJECT_SIGNER_UNLISTED, PROJECT_SPACE_NEEDED } from "../contracts/synced-project.js"
import { onWindows } from "./platform.js"

/** The current response selects the route. Later observations can only wake a fresh preflight. */
export interface ProjectReadProof {
  verified?: boolean
  current(): boolean
  eligible(): boolean
}

/** Host only. Neither an error string nor an unknown signing result can wake a checkout. */
export class UnlistedProjectSigner extends Error {
  readonly githubId: string
  readonly eligible: () => boolean

  constructor(githubId: string, eligible: () => boolean, needsGitHub = false) {
    super(needsGitHub ? PROJECT_GITHUB_VERIFICATION_REQUIRED : PROJECT_SIGNER_UNLISTED)
    this.githubId = githubId
    this.eligible = eligible
  }
}

// clone's own --config takes effect before checkout and stays in this repository for later worktrees.
export const projectClone = ["clone", "--quiet", ...onWindows() ? ["--config=core.longpaths=true"] : []]

/** These local failures cannot be helped by another credential. Never forward Git's stderr. */
export function checkoutFailure(message: string): string | undefined {
  if (message === PROJECT_PATH_TOO_LONG || /ENAMETOOLONG|file ?name too long|file name or extension is too long/i.test(message))
    return PROJECT_PATH_TOO_LONG
  if (message === PROJECT_SPACE_NEEDED || /ENOSPC|EDQUOT|no space left|disk quota exceeded|not enough space on the disk/i.test(message))
    return PROJECT_SPACE_NEEDED
}

/** Only local metadata. A partial checkout may otherwise fetch objects just to answer a HEAD probe. */
export async function projectOutput(git: Git, cwd: string, args: string[], signal?: AbortSignal) {
  if (!signal) return git.output(cwd, args)
  const result = await git.run({
    cwd, args, signal, read: true, background: true, idle: true, maxBytes: 16_384,
    env: { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" },
  })
  if (result.truncated) throw new Error("Git could not verify the checkout.")
  return result.stdout.toString("utf8").trim()
}

/** Never inherit a helper, askpass, template, URL rewrite, filter or credential from the desktop. */
export function isolatedProjectGit(git: Git, home: string, protocol: "https" | "file") {
  return {
    ...Object.fromEntries(Object.keys(git.environment()).map(name => [name, undefined])),
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home,
    HOME: home, USERPROFILE: home, GIT_CEILING_DIRECTORIES: dirname(home), GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: protocol, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1",
    GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "http.followRedirects", GIT_CONFIG_VALUE_1: "false",
  }
}

/** A remote cannot quote its pack size. Leave headroom before each clone and weigh HEAD before writing files. */
export async function projectSpace(folder: string, bytes = 0) {
  const disk = await statfs(folder)
  if (disk.bavail * disk.bsize < bytes + 1024 ** 3) throw new Error(PROJECT_SPACE_NEEDED)
}

/** Only for a new --no-checkout clone in a private directory. Never overwrite a file, even there. */
export async function populateProjectClone(git: Git, cwd: string, home: string, signal: AbortSignal) {
  const options = { cwd, signal, background: true, env: isolatedProjectGit(git, home, "file") }
  const sizes = await git.run({ ...options, args: ["ls-tree", "-rlz", "HEAD"], read: true, idle: true, maxBytes: 16 * 1024 ** 2 })
  if (sizes.truncated) throw new Error(PROJECT_SPACE_NEEDED)
  let total = 0
  for (const row of sizes.stdout.toString("utf8").split("\0")) {
    if (!row) continue
    const size = row.slice(0, row.indexOf("\t")).split(" ").at(-1)
    if (!size || (size !== "-" && !/^\d+$/.test(size))) throw new Error(PROJECT_SPACE_NEEDED)
    total += 4096 + (size === "-" ? 0 : Number(size))
  }
  await projectSpace(cwd, total)
  await git.run({ ...options, args: ["read-tree", "HEAD"] })
  await git.run({ ...options, args: ["checkout-index", "--all"], timeoutMs: 15 * 60_000 })
}
