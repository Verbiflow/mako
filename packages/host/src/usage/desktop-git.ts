import type { DesktopGitRead, DesktopGitGrant, DesktopGitScope, DesktopProjectRequest } from "@mako/protocol/desktop-git"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { type ProjectReadProof, UnlistedProjectSigner, checkoutFailure, isolatedProjectGit, populateProjectClone, projectClone } from "../base/project-clone.js"
import { hostLog } from "../base/host-log.js"
import { belowAgents } from "../base/background-priority.js"
import { resolveExecutable } from "../base/executable.js"
import { Git } from "@mako/git"
import { hostSpawn, closeHostChild } from "../base/host-command.js"

export type DesktopGitInput = {
  account: string
  device: string
  remote: string
  folder: string
  operation: "clone" | "fetch"
  commit?: string
  /** Only the headless project preparation path supplies a cancellation signal. */
  signal?: AbortSignal
  /** The project's identity check, before signing any repository grant. Host only. */
  confirm?(githubId: string): boolean
}
export type DesktopGitSigner = (scope: DesktopGitScope, project?: ProjectReadProof) => Promise<DesktopGitGrant | DesktopProjectRequest | undefined>

/** Only the host's verified checkout path supplies these. A grant never leaves the host via a method or event. */
interface DesktopGitAccess {
  current(): Promise<boolean>
  identity(): Promise<string | undefined>
  sign: DesktopGitSigner
  spend(grant: DesktopGitGrant, key?: DesktopProjectRequest["key"]): Promise<DesktopGitRead | undefined>
}

// Refuse local paths, credentials, query strings, ports and alternate hosts before asking the account anything.
const REMOTE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}?)(?:\.git)?\/?$/i

/** A fresh private destination only. An existing checkout can have its own helpers, filters and URL rewrites. */
export async function desktopGitRead(input: DesktopGitInput, access: DesktopGitAccess): Promise<boolean> {
  if (input.operation !== "clone" || input.commit !== undefined || !isAbsolute(input.folder)) return false
  const repository = REMOTE.exec(input.remote)?.[1]?.toLowerCase()
  if (!repository || repository.endsWith("/.") || repository.endsWith("/..")) return false
  const git = resolveExecutable("git")
  if (!git || !isAbsolute(git)) return false
  const { account, device, folder } = input
  let made = false
  let cloned = false
  let failure: string | undefined
  let stage = "enrollment"
  try {
    if (!await access.current()) return false
    stage = "identity"
    const githubId = await access.identity()
    if (!githubId || (input.confirm && !input.confirm(githubId)) || !await access.current()) return false
    stage = "signature"
    const signed = await access.sign({ account, device, repository, githubId })
    if (!signed || !await access.current()) return false
    const grant = "grant" in signed ? signed.grant : signed
    const key = "grant" in signed ? signed.key : undefined
    if (grant.account !== account || grant.device !== device || grant.repository !== repository || grant.githubId !== githubId ||
        ("grant" in signed && (!input.confirm || !key || key.id !== grant.key || key.device !== device))) return false
    stage = "folder"
    await mkdir(folder, { mode: 0o700 })
    made = true
    if (!await access.current()) return false
    stage = "grant"
    const read = await access.spend(grant, key)
    if (!read || read.account !== account || read.device !== device || read.githubId !== githubId ||
      read.nonce !== grant.nonce || read.repository !== repository || Date.parse(read.expiresAt) <= Date.now()) return false
    try {
      if (!await access.current()) return false
      stage = "clone"
      await clone(git, folder, repository, read.token, input.signal)
    } finally {
      // Each clone gets its own installation token. GitHub's expiry bounds it if the network has gone away.
      await fetch("https://api.github.com/installation/token", {
        method: "DELETE", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${read.token}`, "user-agent": "Mako" },
      }).catch(() => undefined)
    }
    // A long clone may outlive a sign-out or a change to the linked GitHub account.
    stage = "revalidation"
    cloned = await access.current() && await access.identity() === githubId && await access.current()
    return cloned
  } catch (error) {
    if (input.confirm && stage === "signature" && error instanceof UnlistedProjectSigner) throw error
    // Only known local failures may leave this boundary. A raw cause could include the authorization header.
    if (error instanceof Error) failure = checkoutFailure(error.message)
  } finally {
    if (!cloned && input.signal && !input.signal.aborted) hostLog("project-sync", "Private read stopped", { stage })
    if (made && !cloned) await rm(folder, { recursive: true, force: true })
  }
  if (failure) throw new Error(failure)
  return false
}

async function clone(binary: string, folder: string, repository: string, token: string, signal?: AbortSignal): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "mako-git-"))
  // Use Git directly. The shared helper and its trace must never see an authorization header.
  const git = new Git({ background: belowAgents, resolveExecutable: () => binary, processes: { spawn: hostSpawn, close: closeHostChild } })
  try {
    // Start outside the project with no inherited Git configuration. Only this process gets the header.
    const url = `https://github.com/${repository}.git`
    await git.run({
      args: [
        "-c", "credential.helper=", "-c", "http.followRedirects=false", `--config-env=http.${url}.extraHeader=MAKO_GIT_HEADER`,
        ...projectClone, "--template=", ...signal ? ["--no-checkout"] : [], "--", url, folder,
      ],
      cwd: home, signal, background: !!signal, timeoutMs: 15 * 60_000,
      env: {
        ...isolatedProjectGit(git, home, "https"),
        MAKO_GIT_HEADER: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      },
    })
    if (signal) await populateProjectClone(git, folder, home, signal)
  } finally {
    await git.close()
    await rm(home, { recursive: true, force: true })
  }
}
