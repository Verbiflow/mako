import type { GitHubAccessAnswer } from "./cloud-threads.js"

/**
 * What a cloud start of a folder would start from and leave behind, read as Cloud is chosen beside the composer
 * (`mako:cloud-start-plan`), before anything is sent:
 * - `clones`: a machine clones `repository` at `base` (`origin/main`); `uncommitted` files and `unpushed` commits are
 *   this folder's own and stay here unless the start brings them (`CloudPlacement.bring`); `access` is whether a cloud
 *   machine can read the repository, and what fixes it when it can't; `held`: an unpushed commit adds a file named
 *   like a secret or whose text looks like one (relative to the checkout), so nothing can be brought.
 * - `away`: no machine can clone it: no Git, no remote, or a remote that isn't on GitHub (`remote` names its host); or
 *   a project folder of several repositories (`repositories`, each one's folder inside it), when a cloud start clones
 *   one repository.
 */
export type CloudStartPlan =
  | {
      kind: "clones"
      /** `owner/name`, as the person names the repository. */
      repository: string
      url: string
      base: string
      uncommitted: number
      unpushed: number
      access: CloudStartAccess
      held?: string
    }
  | { kind: "away"; why: "not-git" | "no-remote" | "other-remote"; remote?: string }
  | { kind: "away"; why: "project-folder"; repositories: string[] }

/**
 * Whether a cloud machine can clone the repository: `open` (public, or the account's access is granted), `unknown`
 * (it couldn't be asked just now: the clone says), or the account's refusal (`GitHubAccessAnswer`), with the GitHub
 * App's install page when installing it is what fixes it.
 */
export type CloudStartAccess = { kind: "open" } | { kind: "unknown" } | { kind: "not-installed"; install?: string } | { kind: "denied" } | { kind: "no-github" }

/** The account's answer for a private repository, as a plan says it. */
export function startAccess(answer: GitHubAccessAnswer | undefined): CloudStartAccess {
  if (!answer || answer.state === "none") return { kind: "unknown" }
  if (answer.state === "granted") return { kind: "open" }
  if (answer.state === "not-installed") return { kind: "not-installed", ...answer.install && { install: answer.install } }
  return { kind: answer.state }
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** What stays on this Mac, in a few words: "3 uncommitted files and 2 commits"; empty when nothing does. */
export function staysWords(plan: { uncommitted: number; unpushed: number }): string {
  const parts = [plan.uncommitted ? counted(plan.uncommitted, "uncommitted file", "uncommitted files") : "", plan.unpushed ? counted(plan.unpushed, "commit", "commits") : ""].filter(Boolean)
  return parts.join(" and ")
}

/**
 * What a start that brings the folder's changes leaves on this Mac all the same, in the words a cloud checkpoint
 * says it with: the same things never leave either way (`captureLeaving`).
 */
export const LEFT_HERE_WORDS = "Ignored files, secrets, dependency and build folders, and files over 8 MB stay here."

/** Why a folder can't start in the cloud, as the Cloud choice says it in place of an offer. */
export function awayWords(plan: Extract<CloudStartPlan, { kind: "away" }>): string {
  if (plan.why === "project-folder") {
    const names = plan.repositories
    const list = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    return `A cloud start clones one repository, and this project folder holds ${names.length}: ${list}. Start it in one of them to run it in the cloud.`
  }
  if (plan.why === "not-git") return "This folder isn't a Git repository, so a cloud machine has nothing to clone."
  if (plan.why === "no-remote") return "This repository has no remote, so a cloud machine has nothing to clone."
  return `This project's remote is on ${"remote" in plan && plan.remote || "another host"}, not GitHub, so a cloud machine can't clone it yet.`
}

/**
 * Why a machine can't read the repository, and what changes it, as the line beside the Cloud choice says it: give
 * Mako's GitHub App access where that's what's missing; Connect GitHub where Mako doesn't know the person's GitHub
 * account to check it against; otherwise the person's GitHub account can't read it, which only its owner changes, so
 * the start runs on this Mac instead.
 */
export function accessWords(access: CloudStartAccess, repository: string): { words: string; action: "give-access" | "connect-github" | "run-here" } | undefined {
  if (access.kind === "open" || access.kind === "unknown") return undefined
  if (access.kind === "not-installed" && access.install) return { words: `${repository} is private, and Mako's GitHub App can't read it yet`, action: "give-access" }
  if (access.kind === "no-github") return { words: `Mako doesn't know your GitHub account, so a cloud machine can't read ${repository}`, action: "connect-github" }
  return { words: `Your GitHub account can't read ${repository}, so a cloud machine can't clone it`, action: "run-here" }
}
