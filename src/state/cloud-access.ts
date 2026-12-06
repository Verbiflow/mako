import { useCallback, useEffect, useState } from "react"
import { CLOUD_ACCESS_SETTINGS, type CloudAccessAnswer, type CloudAccessTest, type CloudConnection, type CloudConnectionInput, type CloudScope } from "@mako/host/contracts/cloud-access"
import { errorMessage } from "@mako/host/contracts/error-message"
import { getMako } from "@/lib/bridge"

/**
 * Settings › Cloud access as it reads and changes the account's, the same on the desktop, in a laptop's browser and on
 * a phone or iPad: each reaches the account its own way (the Mac through its host, a browser through the gateway), and
 * none keeps a credential. Connections are the account's, each by its ID.
 */
export interface CloudAccessClient {
  read(): Promise<CloudAccessAnswer>
  connect(target: CloudConnectionInput): Promise<CloudConnection>
  save(id: string, target: CloudConnectionInput): Promise<CloudConnection>
  remove(id: string): Promise<void>
  /** A test as a Thread of `repository` would sign in, when it names one of the person's projects. */
  test(id: string, repository?: string): Promise<CloudAccessTest>
}

/** The desktop's: through this Mac's host, signed in to the account. */
export const desktopCloudAccess: CloudAccessClient = {
  read: () => getMako().cloudAccess(),
  connect: (target) => getMako().cloudAccessConnect(target),
  save: (id, target) => getMako().cloudAccessSave(id, target),
  remove: (id) => getMako().cloudAccessRemove(id),
  test: (id, repository) => getMako().cloudAccessTest(id, repository),
}

/** A project Settings offers to narrow a connection to: its name, and its GitHub repository's URL, or null where its origin isn't on GitHub. */
export interface CloudAccessCandidate {
  name: string
  repository: string | null
  /** Its folder on this Mac, which its icon is read from; none in a browser. */
  folder?: string
}

/** Settings, open on Cloud access. */
export function openCloudAccess(): void {
  window.dispatchEvent(new CustomEvent("mako:settings", { detail: CLOUD_ACCESS_SETTINGS }))
}

/** A refusal in the cloud's own words, without the bridge's wrapping. */
export const said = (failure: Error) => errorMessage({ error: failure }).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")

export type CloudAccessPhase =
  | { kind: "loading" }
  | { kind: "ready"; answer: CloudAccessAnswer }
  | { kind: "failed"; message: string }

/** What the account says, reading it again, and a connection saved or removed in place of what was read. */
export function useCloudAccessAnswer(client: CloudAccessClient) {
  const [phase, setPhase] = useState<CloudAccessPhase>({ kind: "loading" })
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    void client.read().then(
      (answer) => live && setPhase({ kind: "ready", answer }),
      (failure: Error) => live && setPhase({ kind: "failed", message: said(failure) }),
    )
    return () => {
      live = false
    }
  }, [client, asked])
  const read = useCallback(() => {
    setPhase({ kind: "loading" })
    setAsked((count) => count + 1)
  }, [])
  const change = useCallback((connections: (held: CloudConnection[]) => CloudConnection[]) => {
    setPhase((current) => current.kind !== "ready" ? current : { kind: "ready", answer: { ...current.answer, connections: connections(current.answer.connections) } })
  }, [])
  /** A connection as a save answered it, in place of the one of its ID, or added. */
  const replace = useCallback((connection: CloudConnection) => change((held) => [...held.filter((each) => each.id !== connection.id), connection]), [change])
  const drop = useCallback((id: string) => change((held) => held.filter((each) => each.id !== id)), [change])
  return { phase, read, replace, drop }
}

/** Where a test of one target stands. */
export type TestPhase = { kind: "testing" } | { kind: "done"; result: CloudAccessTest } | { kind: "failed"; message: string }

const listed = (names: readonly string[]) => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)

/** "Every Thread, Apex and Fin", "Only acme/web and acme/api", "Only Release and Infra, and their Fins", or both. */
export function scopeWords(scope: CloudScope): string {
  const { projects, apexes } = scope
  if (!projects?.length && !apexes?.length) return "Every Thread, Apex and Fin"
  const fins = apexes?.length ? `${listed(apexes)}, and ${apexes.length === 1 ? "its" : "their"} Fins` : undefined
  if (!projects?.length) return `Only ${fins}`
  if (!fins) return `Only ${listed(projects)}`
  return `Only ${fins}, in ${listed(projects)}`
}

/** Whether a connection is narrowed at all. */
export const narrowed = (scope: CloudScope) => Boolean(scope.projects?.length || scope.apexes?.length)

/** The role or identity a connection signs in as, as its row says it. */
export function connectionIdentity(target: CloudConnection): string {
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
