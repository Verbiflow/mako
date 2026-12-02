import { useCallback, useEffect, useState } from "react"
import { CLOUD_ACCESS_SETTINGS, type CloudAccessAnswer, type CloudAccessProject, type CloudAccessTest, type CloudKind, type CloudScope, type CloudTarget, type CloudTargetInput } from "@mako/host/contracts/cloud-access"
import { errorMessage } from "@mako/host/contracts/error-message"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Settings › Cloud access as it reads and changes the account's, the same on the desktop and in a laptop's browser:
 * each reaches the account its own way (the Mac through its host, a browser through the gateway), and neither keeps
 * a credential. A project is its GitHub repository's URL.
 */
export interface CloudAccessClient {
  read(repository?: string): Promise<CloudAccessAnswer>
  save(repository: string, target: CloudTargetInput): Promise<CloudAccessProject>
  remove(repository: string, kind: CloudKind): Promise<void>
  test(repository: string, kind: CloudKind): Promise<CloudAccessTest>
}

/** The desktop's: through this Mac's host, signed in to the account. */
export const desktopCloudAccess: CloudAccessClient = {
  read: (repository) => getMako().cloudAccess(repository),
  save: (repository, target) => getMako().cloudAccessSave(repository, target),
  remove: (repository, kind) => getMako().cloudAccessRemove(repository, kind),
  test: (repository, kind) => getMako().cloudAccessTest(repository, kind),
}

/** A project Settings offers: its name, and its GitHub repository's URL, or null where its origin isn't on GitHub. */
export interface CloudAccessCandidate {
  name: string
  repository: string | null
  /** Its folder on this Mac, which its icon is read from; none in a browser. */
  folder?: string
}

/** The project Settings › Cloud access shows, by its repository; none shows the list. */
export const cloudAccessChoiceStore = createStore<{ chosen?: string }>({})
export const useCloudAccessChoice = createHook(cloudAccessChoiceStore)

/** Settings, open on one project's cloud access, or on the list. */
export function openCloudAccess(repository?: string): void {
  cloudAccessChoiceStore.set({ chosen: repository })
  window.dispatchEvent(new CustomEvent("mako:settings", { detail: CLOUD_ACCESS_SETTINGS }))
}

/** A refusal in the cloud's own words, without the bridge's wrapping. */
export const said = (failure: Error) => errorMessage({ error: failure }).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")

export type CloudAccessPhase =
  | { kind: "loading" }
  | { kind: "ready"; answer: CloudAccessAnswer }
  | { kind: "failed"; message: string }

/** What the account says, for every project or for `repository`, and reading it again. */
export function useCloudAccessAnswer(client: CloudAccessClient, repository?: string) {
  const [phase, setPhase] = useState<CloudAccessPhase>({ kind: "loading" })
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    void client.read(repository).then(
      (answer) => live && setPhase({ kind: "ready", answer }),
      (failure: Error) => live && setPhase({ kind: "failed", message: said(failure) }),
    )
    return () => {
      live = false
    }
  }, [client, repository, asked])
  const read = useCallback(() => {
    setPhase({ kind: "loading" })
    setAsked((count) => count + 1)
  }, [])
  /** A project as a save answered it, in place of what was read. */
  const replace = useCallback((project: CloudAccessProject) => {
    setPhase((current) => current.kind !== "ready" ? current : {
      kind: "ready",
      answer: { ...current.answer, projects: [...current.answer.projects.filter((each) => each.repository !== project.repository), project] },
    })
  }, [])
  return { phase, read, replace }
}

/** Where a test of one target stands. */
export type TestPhase = { kind: "testing" } | { kind: "done"; result: CloudAccessTest } | { kind: "failed"; message: string }

/** "Every Thread in acme/web", or "Only Release and Infra, and their Fins". */
export function scopeWords(scope: CloudScope, project: string): string {
  if (scope.kind === "project") return `Every Thread in ${project}`
  const names = scope.apexes
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  return `Only ${list}, and ${names.length === 1 ? "its" : "their"} Fins`
}

/** The role or identity a target signs in as, as its row says it. */
export function targetIdentity(target: CloudTarget): string {
  switch (target.kind) {
    case "aws": return target.roleArn
    case "gcp": return target.serviceAccount ?? target.provider
    case "azure": return `Client ${target.clientId}`
    case "vault": return `${target.role} on ${target.address.replace(/^https:\/\//, "")}`
    case "oidc": return `Audience ${target.audience}`
  }
}

/** What a failed test is called, by why. */
export const TEST_REFUSALS = {
  "not-issuing": "Not issuing",
  refused: "Refused",
  unreachable: "Unreachable",
  misconfigured: "Not set up",
  untestable: "Can't be tested",
} as const satisfies Record<Exclude<CloudAccessTest, { ok: true }>["reason"], string>
