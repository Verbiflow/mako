import type { CloudStartPlan } from "@mako/host/contracts/cloud-start"
import type { FolderSource } from "@mako/host/contracts/place-checkout"
import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import type { PlaceHarnesses, PlaceInstall } from "@mako/host/contracts/place-harnesses"
import type { PlaceSignInInput, PlaceSignInStarted, PlaceSignInWaited } from "@mako/host/contracts/place-sign-in"

/**
 * What a cloud start of a folder starts from and leaves here, for `?mock`: `cloud-start=changes` (the default) has 3
 * uncommitted files and 2 unpushed commits; `clean` nothing; `private` a repository Mako's GitHub App can't read yet,
 * until a test says access was given on GitHub (`window.__mockGitHubAccessGiven`); `denied` one the person's GitHub
 * account can't read; `unknown` an account Mako knows no GitHub account of, until Connect GitHub links one
 * (`window.__mockGitHubLinked`); `held` an unpushed commit that holds a secret; `away` a remote not on GitHub.
 * `remote=none` is a folder with no remote at all, which no other device can clone either. `remote=project` is a
 * project folder of three repositories, each with a GitHub remote, which another device can set up whole but a cloud
 * start, cloning one repository, can't; `remote=project-partial` the same with one repository that has no remote.
 * `remote=same` the same project folder, which build-box already has as its own folder of it (`mock-bridge.ts`).
 *
 * Another device's harnesses (`deviceHarnesses`), the same on each: Claude Code ready with two models and two
 * accounts, Codex installed and not signed in, which a sign-in asked from here (`deviceSignIn`) signs in once its
 * code is pasted back, Grok installed and not signed in with no sign-in from elsewhere, and Cursor not installed and
 * installable, which an install asked from here (`deviceHarnessInstall`) installs at its next reading.
 */
/** The mock project folder's repositories, for `remote=project` and its kin. */
const PROJECT_MEMBERS = [
  { path: "docs", remote: "https://github.com/acme/docs.git" },
  { path: "mako", remote: "https://github.com/acme/mako.git" },
  { path: "api", remote: "https://github.com/acme/api.git" },
]

export function mockCloudStart() {
  const scene = new URLSearchParams(globalThis.location?.search).get("cloud-start") ?? "changes"
  const plan = (folder: string): CloudStartPlan => {
    const name = folder.split("/").filter(Boolean).at(-1) ?? "shop"
    if (scene === "away") return { kind: "away", why: "other-remote", remote: "gitlab.com" }
    const access =
      scene === "private" && !("__mockGitHubAccessGiven" in globalThis) ? { kind: "not-installed" as const, install: "https://github.com/apps/mako/installations/new" }
      : scene === "denied" ? { kind: "denied" as const }
      : scene === "unknown" && !("__mockGitHubLinked" in globalThis) ? { kind: "no-github" as const }
      : { kind: "open" as const }
    const changes = scene === "clean" ? { uncommitted: 0, unpushed: 0 } : { uncommitted: 3, unpushed: 2 }
    return { kind: "clones", repository: `acme/${name}`, url: `https://github.com/acme/${name}`, base: "origin/main", ...changes, access, ...scene === "held" && { held: ".env.production" } }
  }
  const remoteScene = new URLSearchParams(globalThis.location?.search).get("remote")
  const noRemote = remoteScene === "none"
  const projectFolder = remoteScene === "project" || remoteScene === "project-partial" || remoteScene === "same"
  const installed = new Set<string>()
  const signedIn = new Set<string>()
  const signingIn = new Map<string, string>()
  const deviceHarnesses = async (): Promise<PlaceHarnesses> => ({
    harnesses: [
      { harness: "claude", installed: true, installable: false, installing: false, ready: true, models: [{ id: "sonnet", label: "Sonnet 4.6" }, { id: "opus", label: "Opus 4.6" }], defaultModel: "sonnet", accounts: [{ name: "default", label: "ada@example.com", active: true }, { name: "work", label: "ada@work.example", active: false }] },
      signedIn.has("codex")
        ? { harness: "codex", installed: true, installable: false, installing: false, ready: true, signIn: true, models: [{ id: "gpt-5", label: "GPT-5" }], defaultModel: "gpt-5", accounts: [{ name: "account-1", label: "ada@example.com", active: true }] }
        : { harness: "codex", installed: true, installable: false, installing: false, ready: false, signIn: true, why: "Sign in to Codex.", models: [], accounts: [] },
      { harness: "grok", installed: true, installable: false, installing: false, ready: false, signIn: false, why: "Sign in to Grok.", models: [], accounts: [] },
      installed.has("cursor")
        ? { harness: "cursor", installed: true, installable: false, installing: false, ready: true, models: [{ id: "auto", label: "Auto" }], defaultModel: "auto", accounts: [] }
        : { harness: "cursor", installed: false, installable: true, installing: false, ready: false, models: [], accounts: [] },
    ],
  })
  return {
    deviceHarnesses,
    deviceHarnessInstall: async (_device: string, harness: string): Promise<PlaceInstall> => {
      installed.add(harness)
      return { kind: "installing" }
    },
    deviceSignIn: async (_device: string, input: PlaceSignInInput): Promise<PlaceSignInStarted | null> => {
      if (input.action === "start") {
        const id = `mock-sign-in-${input.harness}`
        signingIn.set(id, input.harness)
        return { login: { id, harness: input.harness, url: "https://auth.example.com/device", paste: "code", pasteOnly: true } }
      }
      if (input.action === "use") return null
      const harness = signingIn.get(input.id)
      if (harness && input.action === "code") signedIn.add(harness)
      if (input.action === "cancel") signingIn.delete(input.id)
      return null
    },
    deviceSignInWait: async (_device: string, id: string): Promise<PlaceSignInWaited> => {
      const harness = signingIn.get(id)
      if (!harness) return { kind: "cancelled" }
      if (signedIn.has(harness)) return { kind: "signed-in", email: "ada@example.com" }
      await new Promise((resolve) => setTimeout(resolve, 300))
      return { kind: "waiting" }
    },
    cloudStartPlan: async (folder: string): Promise<CloudStartPlan> => (noRemote ? { kind: "away", why: "no-remote" } : projectFolder ? { kind: "away", why: "project-folder", repositories: PROJECT_MEMBERS.map((member) => member.path) } : plan(folder)),
    threadMoveCheck: async (): Promise<DeviceMoveCheck> => ({ kind: "ready" }),
    folderSource: async (folder: string): Promise<FolderSource> => {
      if (noRemote) return { kind: "none", why: "no-remote" }
      if (projectFolder) return { kind: "project", name: folder.split("/").filter(Boolean).at(-1) ?? "project", members: PROJECT_MEMBERS.map((member) => remoteScene === "project-partial" && member.path === "docs" ? { path: member.path } : member) }
      return { kind: "repository", remote: `git@github.com:acme/${folder.split("/").filter(Boolean).at(-1) ?? "shop"}.git` }
    },
  }
}
