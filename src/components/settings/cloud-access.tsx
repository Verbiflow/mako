import { useEffect, useState, type ReactNode } from "react"
import { CircleAlertIcon } from "lucide-react"
import { CLOUD_KINDS, CLOUD_NAMES, CLOUD_TOKEN_MINUTES, cloudProjectOf, type CloudConnection, type CloudKind } from "@mako/host/contracts/cloud-access"
import { Action, Chip, Eyebrow, ListCard, ListCardRow } from "@/components/ui/kit"
import { cn } from "@/lib/utils"
import { TOKEN_CLAIMS } from "@/lib/cloud-access-setup"
import {
  connectionIdentity,
  said,
  scopeWords,
  TEST_REFUSALS,
  useCloudAccessAnswer,
  type CloudAccessCandidate,
  type CloudAccessClient,
  type TestPhase,
} from "@/state/cloud-access"
import { CloudSetup } from "./cloud-access-setup"
import { CloudAccessLayoutContext, useCloudAccessLayout, type CloudAccessLayout } from "./cloud-access-layout"

/** Said where this environment issues no cloud logins, and nothing else. */
const UNAVAILABLE = "Cloud logins aren't available in this environment yet."

/** What each cloud's row says before it's connected. */
const OFFERS = {
  aws: "Assume an IAM role",
  gcp: "Act as a service account through workload identity",
  azure: "Sign in as an app registration",
  vault: "Log in with a JWT role",
  oidc: "Any service that trusts an OIDC issuer",
} as const satisfies Record<CloudKind, string>

/**
 * Settings › Integrations, one page for the account: each cloud's connections, to connect, test, change and
 * disconnect. A connection is the whole account's unless narrowed to some projects or Apexes. `candidates` are the
 * person's projects (undefined while they're read), offered to narrow a connection to and to test as; `apexes` the
 * account's Apex names; `blocked` what stands in the way of reading the account at all, with the one action that
 * clears it.
 */
export function CloudAccessSettings({ client, candidates, apexes, blocked, layout = "desk" }: {
  client: CloudAccessClient
  candidates: readonly CloudAccessCandidate[] | undefined
  apexes: readonly string[]
  blocked?: ReactNode
  layout?: CloudAccessLayout
}) {
  return (
    <CloudAccessLayoutContext value={layout}>
      {blocked ? blocked : <AccountPage client={client} candidates={candidates ?? []} apexes={apexes} />}
    </CloudAccessLayoutContext>
  )
}

function AccountPage({ client, candidates, apexes }: { client: CloudAccessClient; candidates: readonly CloudAccessCandidate[]; apexes: readonly string[] }) {
  const { phase, read, replace, drop } = useCloudAccessAnswer(client)
  const answer = phase.kind === "ready" ? phase.answer : undefined
  if (answer && answer.issuer === null) return <p className="text-ui text-muted-foreground" data-cloud-access="unavailable">{UNAVAILABLE}</p>
  const projects = [...new Set(candidates.flatMap((each) => (each.repository ? [cloudProjectOf(each.repository)] : [])))]
  const facts = answer?.issuer ? { issuer: answer.issuer, account: answer.account } : undefined
  return (
    <div className="flex flex-col gap-7" data-cloud-access="account">
      <p className="text-ui leading-relaxed text-muted-foreground">
        Connect a cloud once, and every cloud Thread, Apex and Fin in your account can sign in to it as the role you choose. Threads get {CLOUD_TOKEN_MINUTES}-minute credentials. No keys are stored.
      </p>
      {phase.kind === "failed" ? <ReadFailed message={phase.message} onRetry={read} /> : null}
      <section className="flex flex-col gap-2" data-setting-row="clouds">
        <Eyebrow>Clouds</Eyebrow>
        <ListCard className={cn(phase.kind === "loading" && "opacity-70")}>
          {CLOUD_KINDS.map((kind) => (
            <CloudKindRows
              key={kind}
              kind={kind}
              client={client}
              facts={facts}
              connections={(answer?.connections ?? []).filter((each) => each.kind === kind)}
              projects={projects}
              testAs={candidates.find((each) => each.repository)?.repository ?? undefined}
              apexes={apexes}
              onSaved={replace}
              onRemoved={drop}
            />
          ))}
        </ListCard>
      </section>
      {facts ? <TokenClaims issuer={facts.issuer} /> : null}
    </div>
  )
}

type Facts = { issuer: string; account: string }

/** One cloud: each of its connections, the way to add one, and the setup when one is being added. */
function CloudKindRows({ kind, client, facts, connections, projects, testAs, apexes, onSaved, onRemoved }: {
  kind: CloudKind
  client: CloudAccessClient
  /** Undefined while the account is read. */
  facts: Facts | undefined
  connections: CloudConnection[]
  projects: readonly string[]
  testAs: string | undefined
  apexes: readonly string[]
  onSaved: (connection: CloudConnection) => void
  onRemoved: (id: string) => void
}) {
  const layout = useCloudAccessLayout()
  const [adding, setAdding] = useState(false)
  /** A connection just made: its row tests it at once. */
  const [fresh, setFresh] = useState<string | undefined>(undefined)
  const name = CLOUD_NAMES[kind]
  const setup = (connection: CloudConnection | undefined, done: () => void, tested: (connection: CloudConnection) => void) =>
    facts ? (
      <ListCardRow>
        <CloudSetup
          kind={kind}
          issuer={facts.issuer}
          account={facts.account}
          connection={connection}
          projects={projects}
          apexes={apexes}
          save={(input) => (connection ? client.save(connection.id, input) : client.connect(input))}
          onCancel={done}
          onSaved={(saved) => {
            done()
            onSaved(saved)
            tested(saved)
          }}
        />
      </ListCardRow>
    ) : null
  return (
    <>
      {connections.length === 0 ? (
        <ListCardRow data-cloud={kind} className="flex flex-col gap-2">
          <div className={cn("flex min-h-8 items-center gap-4", layout === "touch" && "gap-3")}>
            <span className={cn("shrink-0 text-ui font-medium text-foreground", layout === "desk" ? "w-28" : "min-w-0 flex-1")}>
              {name}
              {layout === "touch" ? <span className="mt-0.5 block truncate text-label font-normal text-faint">{OFFERS[kind]}</span> : null}
            </span>
            {layout === "desk" ? <span className="min-w-0 flex-1 truncate text-label text-faint">{OFFERS[kind]}</span> : null}
            {adding ? null : (
              <Action size={layout === "touch" ? "sm" : "xs"} tone="tonal" disabled={!facts} data-cloud-connect={kind} onClick={() => setAdding(true)}>Connect</Action>
            )}
          </div>
        </ListCardRow>
      ) : (
        connections.map((connection, index) => (
          <ConnectionRow
            key={connection.id}
            first={index === 0}
            connection={connection}
            client={client}
            testAs={connection.scope.projects?.length ? undefined : testAs}
            setup={setup}
            testNow={fresh === connection.id}
            onRemoved={onRemoved}
          />
        ))
      )}
      {connections.length > 0 && !adding ? (
        <ListCardRow className={cn("py-1.5", layout === "desk" && "md:pl-32")}>
          <Action size="xs" className="-ml-1.5 text-faint" disabled={!facts} data-cloud-add={kind} onClick={() => setAdding(true)}>Add another {name} connection</Action>
        </ListCardRow>
      ) : null}
      {adding ? setup(undefined, () => setAdding(false), (saved) => setFresh(saved.id)) : null}
    </>
  )
}

/** One connection: its identity, who may use it and its last test; Test, Edit and Disconnect. */
function ConnectionRow({ first, connection, client, testAs, setup, testNow, onRemoved }: {
  first: boolean
  connection: CloudConnection
  client: CloudAccessClient
  testAs: string | undefined
  setup: (connection: CloudConnection | undefined, done: () => void, tested: (connection: CloudConnection) => void) => ReactNode
  /** Just connected: tested once, as it's drawn, as an edit is tested once saved. */
  testNow: boolean
  onRemoved: (id: string) => void
}) {
  const layout = useCloudAccessLayout()
  const [mode, setMode] = useState<"idle" | "editing" | "confirming">("idle")
  const [test, setTest] = useState<TestPhase | undefined>(testNow ? { kind: "testing" } : undefined)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const { kind } = connection
  const name = CLOUD_NAMES[kind]
  const runTest = (id = connection.id) => {
    setTest({ kind: "testing" })
    void client.test(id, testAs).then(
      (result) => setTest({ kind: "done", result }),
      (failure: Error) => setTest({ kind: "failed", message: said(failure) }),
    )
  }
  // Just connected: tested once, as it's first drawn.
  useEffect(() => {
    if (!testNow) return
    let live = true
    void client.test(connection.id, testAs).then(
      (result) => live && setTest({ kind: "done", result }),
      (failure: Error) => live && setTest({ kind: "failed", message: said(failure) }),
    )
    return () => {
      live = false
    }
  }, [testNow, client, connection.id, testAs])
  const disconnect = () => {
    setRemoving(true)
    setError(undefined)
    void client.remove(connection.id).then(
      () => onRemoved(connection.id),
      (failure: Error) => setError(said(failure)),
    ).finally(() => setRemoving(false))
  }
  const size = layout === "touch" ? "sm" : "xs"
  const actions = (
    <span className={cn("flex shrink-0 items-center gap-0.5", layout === "touch" && "-ml-2 gap-1")}>
      {layout === "desk" ? <TestChip test={test} /> : null}
      <Action size={size} className="text-muted-foreground" disabled={test?.kind === "testing" || mode === "editing"} onClick={() => runTest()}>Test</Action>
      <Action size={size} className="text-muted-foreground" disabled={mode === "editing"} onClick={() => setMode("editing")}>Edit</Action>
      <Action size={size} className="text-muted-foreground" disabled={mode !== "idle"} onClick={() => setMode("confirming")}>Disconnect</Action>
    </span>
  )
  const identity = (
    <>
      <span className="block truncate font-mono text-label text-foreground" title={connectionIdentity(connection)}>{connectionIdentity(connection)}</span>
      <span className="mt-0.5 block truncate text-label text-muted-foreground" data-cloud-scope>{scopeWords(connection.scope)}</span>
    </>
  )
  return (
    <>
      <ListCardRow data-cloud={kind} data-cloud-connected="" data-cloud-connection={connection.id} className="flex flex-col gap-2">
        {layout === "desk" ? (
          <div className="flex min-h-8 items-center gap-4">
            <span className="w-28 shrink-0 text-ui font-medium text-foreground">{first ? name : ""}</span>
            <span className="min-w-0 flex-1">{identity}</span>
            {actions}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-ui font-medium text-foreground">{name}</span>
              <TestChip test={test} />
            </div>
            <span className="min-w-0">{identity}</span>
            {actions}
          </div>
        )}
        {test ? <TestOutcome test={test} connection={connection} /> : null}
        {mode === "confirming" ? (
          <div className="flex flex-wrap items-center gap-3 bg-raised/60 px-3 py-2">
            <p className="min-w-0 flex-1 text-label leading-relaxed text-muted-foreground">
              Disconnect {name}? New credentials stop within minutes, and Threads lose what they hold within the hour.
            </p>
            <span className="flex items-center gap-1">
              <Action size={size} disabled={removing} onClick={() => setMode("idle")}>Cancel</Action>
              <Action size={size} tone="danger" disabled={removing} onClick={disconnect}>{removing ? "Disconnecting…" : "Disconnect"}</Action>
            </span>
          </div>
        ) : null}
        {error && mode !== "editing" ? <p role="alert" className="text-label text-negative">{error}</p> : null}
      </ListCardRow>
      {mode === "editing"
        ? setup(connection, () => setMode("idle"), (saved) => runTest(saved.id))
        : null}
    </>
  )
}

function ReadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <ListCard>
      <ListCardRow className="flex items-center gap-2 text-label">
        <CircleAlertIcon className="size-3.5 shrink-0 text-caution" />
        <span className="min-w-0 flex-1 text-muted-foreground">{message}</span>
        <Action size="xs" onClick={onRetry}>Try again</Action>
      </ListCardRow>
    </ListCard>
  )
}

function TestChip({ test }: { test: TestPhase | undefined }) {
  if (!test) return null
  if (test.kind === "testing") return <Chip className="mr-1.5">Testing…</Chip>
  if (test.kind === "failed") return <Chip tone="caution" className="mr-1.5">Not tested</Chip>
  if (test.result.ok) return <Chip tone="positive" className="mr-1.5">Works</Chip>
  return <Chip tone={test.result.reason === "untestable" ? "neutral" : "negative"} className="mr-1.5">{TEST_REFUSALS[test.result.reason]}</Chip>
}

/** What a test found, in the cloud's own words. */
function TestOutcome({ test, connection }: { test: TestPhase; connection: CloudConnection }) {
  const indent = useCloudAccessLayout() === "desk" ? "md:pl-32" : ""
  if (test.kind === "testing") return null
  if (test.kind === "failed") return <p className={cn(indent, "text-label leading-relaxed text-muted-foreground")}>{test.message}</p>
  const result = test.result
  if (result.ok)
    return (
      <p className={cn(indent, "text-label leading-relaxed text-muted-foreground")} data-cloud-test="ok">
        Signed in as <span className="font-mono text-foreground wrap-anywhere">{result.identity}</span>
      </p>
    )
  if (result.reason === "untestable")
    return (
      <p className={cn(indent, "text-label leading-relaxed text-muted-foreground")} data-cloud-test="untestable">
        Only the service itself can check its tokens. Each carries the audience <span className="font-mono text-foreground">{connection.audience}</span> and a subject matching <span className="font-mono text-foreground wrap-anywhere">{connection.subjects.join(", ")}</span>.
      </p>
    )
  return (
    <p className={cn(indent, "text-label leading-relaxed", result.reason === "not-issuing" ? "text-muted-foreground" : "text-negative")} data-cloud-test={result.reason}>
      {result.said}
    </p>
  )
}

/** What a token says, for writing a trust policy by hand: the issuer, its keys, and each claim. */
function TokenClaims({ issuer }: { issuer: string }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="flex flex-col gap-2" data-setting-row="what-your-cloud-sees">
      <div className="flex items-center gap-3">
        <Eyebrow>What your cloud sees</Eyebrow>
        <Action size="xs" className="text-faint" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "Hide" : "Show the token’s claims"}</Action>
      </div>
      {open ? (
        <ListCard>
          <ListCardRow>
            <p className="text-label leading-relaxed text-muted-foreground">
              Each Thread signs in with a token from <span className="font-mono text-foreground wrap-anywhere">{issuer}</span>. It lives {CLOUD_TOKEN_MINUTES} minutes and is renewed before it lapses.
            </p>
            <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-label">
              {TOKEN_CLAIMS.map((each) => (
                <div key={each.claim} className="contents">
                  <dt className="font-mono text-foreground/90">{each.claim}</dt>
                  <dd className="min-w-0 text-muted-foreground wrap-anywhere">{each.says}</dd>
                </div>
              ))}
            </dl>
          </ListCardRow>
        </ListCard>
      ) : null}
    </section>
  )
}
