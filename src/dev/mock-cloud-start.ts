import type { CloudStartPlan } from "@mako/host/contracts/cloud-start"

/**
 * What a cloud start of a folder starts from and leaves here, for `?mock`: `cloud-start=changes` (the default) has 3
 * uncommitted files and 2 unpushed commits; `clean` nothing; `private` a repository Mako's GitHub App can't read yet,
 * until a test says access was given on GitHub (`window.__mockGitHubAccessGiven`); `denied` one the person's GitHub
 * account can't read; `unknown` an account Mako knows no GitHub account of, until Connect GitHub links one
 * (`window.__mockGitHubLinked`); `held` an unpushed commit that holds a secret; `away` a remote not on GitHub.
 * `remote=none` is a folder with no remote at all, which no other device can clone either.
 */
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
  const noRemote = new URLSearchParams(globalThis.location?.search).get("remote") === "none"
  return {
    cloudStartPlan: async (folder: string): Promise<CloudStartPlan> => (noRemote ? { kind: "away", why: "no-remote" } : plan(folder)),
    folderRemote: async (folder: string): Promise<string | null> => (noRemote ? null : `git@github.com:acme/${folder.split("/").filter(Boolean).at(-1) ?? "shop"}.git`),
  }
}
