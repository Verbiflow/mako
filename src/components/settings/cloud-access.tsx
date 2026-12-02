import { useMemo, useState, type ReactNode } from "react"
import { ChevronLeftIcon, ChevronRightIcon, CircleAlertIcon } from "lucide-react"
import { CLOUD_KINDS, CLOUD_NAMES, CLOUD_TOKEN_MINUTES, type CloudAccessAnswer, type CloudAccessProject, type CloudKind, type CloudTarget } from "@mako/host/contracts/cloud-access"
import { Action, Chip, Eyebrow, ListCard, ListCardRow } from "@/components/ui/kit"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { cn } from "@/lib/utils"
import { TOKEN_CLAIMS, type SetupFacts } from "@/lib/cloud-access-setup"
import {
  cloudAccessChoiceStore,
  said,
  scopeWords,
  targetIdentity,
  TEST_REFUSALS,
  useCloudAccessAnswer,
  useCloudAccessChoice,
  type CloudAccessCandidate,
  type CloudAccessClient,
  type TestPhase,
} from "@/state/cloud-access"
import { CloudSetup } from "./cloud-access-setup"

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

const sameRepository = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const ownerRepo = (repository: string) => repository.replace(/^https:\/\/github\.com\//, "")

/**
 * Settings › Cloud access, the desktop's and a laptop browser's: each project's clouds, and one project's page to
 * connect, test, change and disconnect them. `candidates` are the person's projects (undefined while they're read),
 * `apexes` the account's Apex names a target can be kept to, and `blocked` what stands in the way of reading the
 * account at all, with the one action that clears it.
 */
export function CloudAccessSettings({ client, candidates, apexes, blocked }: {
  client: CloudAccessClient
  candidates: readonly CloudAccessCandidate[] | undefined
  apexes: readonly string[]
  blocked?: ReactNode
}) {
  const chosen = useCloudAccessChoice((state) => state.chosen)
  if (blocked) return <>{blocked}</>
  if (chosen) {
    const candidate = candidates?.find((each) => each.repository && sameRepository(each.repository, chosen))
    return <ProjectPage key={chosen} client={client} repository={chosen} name={candidate?.name ?? ownerRepo(chosen)} folder={candidate?.folder} apexes={apexes} onBack={() => cloudAccessChoiceStore.set({ chosen: undefined })} />
  }
  return <ProjectList client={client} candidates={candidates} onOpen={(repository) => cloudAccessChoiceStore.set({ chosen: repository })} />
}

/* ------------------------------------------------------------------ */
/* Every project                                                       */
/* ------------------------------------------------------------------ */

function ProjectList({ client, candidates, onOpen }: { client: CloudAccessClient; candidates: readonly CloudAccessCandidate[] | undefined; onOpen: (repository: string) => void }) {
  const { phase, read } = useCloudAccessAnswer(client)
  const answer = phase.kind === "ready" ? phase.answer : undefined
  const rows = useMemo(() => projectRows(candidates ?? [], answer), [candidates, answer])
  if (answer && answer.issuer === null) return <p className="text-ui text-muted-foreground" data-cloud-access="unavailable">{UNAVAILABLE}</p>
  const reachable = rows.filter((row) => row.repository)
  const local = rows.filter((row) => !row.repository)
  return (
    <div className="flex flex-col gap-7" data-cloud-access="list">
      <p className="text-ui leading-relaxed text-muted-foreground">
        Let a project’s cloud Threads sign in to AWS, Google Cloud, Azure or Vault as a role you choose. Threads get {CLOUD_TOKEN_MINUTES}-minute credentials. No keys are stored.
      </p>
      {phase.kind === "failed" ? <ReadFailed message={phase.message} onRetry={read} /> : null}
      <section className="flex flex-col gap-2">
        <Eyebrow>Projects</Eyebrow>
        <ListCard className="px-0">
          {!candidates || phase.kind === "loading" ? (
            <ListCardRow className="px-4 text-label text-faint">Reading your projects…</ListCardRow>
          ) : reachable.length === 0 && local.length === 0 ? (
            <ListCardRow className="px-4 text-label text-faint">Start a Thread in a GitHub project and it shows up here.</ListCardRow>
          ) : null}
          {phase.kind !== "loading" && candidates ? (
            <>
              {reachable.map((row) => (
                <button
                  key={row.repository}
                  type="button"
                  data-cloud-access-project={row.name}
                  onClick={() => onOpen(row.repository!)}
                  className="group flex w-full items-center gap-3 py-3 pr-4 pl-4 text-left transition-colors duration-100 hover:bg-fill-hover"
                >
                  <ProjectAvatar name={row.name} folder={row.folder} className="size-5" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui font-medium text-foreground">{row.name}</span>
                    <span className="mt-0.5 block truncate text-label text-faint">{ownerRepo(row.repository!)}</span>
                  </span>
                  {row.connected.length ? (
                    <span className="flex shrink-0 items-center gap-1">
                      {row.connected.map((kind) => <Chip key={kind}>{CLOUD_NAMES[kind]}</Chip>)}
                    </span>
                  ) : (
                    <span className="shrink-0 text-label text-faint">Not connected</span>
                  )}
                  <ChevronRightIcon className="size-3.5 shrink-0 text-faint transition-colors duration-100 group-hover:text-muted-foreground" />
                </button>
              ))}
              {local.map((row) => (
                <div key={row.name} data-cloud-access-local={row.name} className="flex items-center gap-3 py-3 pr-4 pl-4">
                  <ProjectAvatar name={row.name} folder={row.folder} className="size-5 opacity-60" />
                  <span className="min-w-0 flex-1 opacity-70">
                    <span className="block truncate text-ui text-muted-foreground">{row.name}</span>
                    <span className="mt-0.5 block truncate text-label text-faint">Its origin isn’t on GitHub, so it has no cloud Threads to sign in.</span>
                  </span>
                </div>
              ))}
            </>
          ) : null}
        </ListCard>
      </section>
    </div>
  )
}

type ProjectRow = CloudAccessCandidate & { connected: CloudKind[] }

/** The person's projects, with any the account has targets for that this device doesn't list, connected ones first. */
function projectRows(candidates: readonly CloudAccessCandidate[], answer: CloudAccessAnswer | undefined): ProjectRow[] {
  const projects = answer?.projects ?? []
  const connected = (repository: string | null) => {
    const kinds = repository ? projects.find((each) => sameRepository(each.repository, repository))?.targets.map((target) => target.kind) ?? [] : []
    return CLOUD_KINDS.filter((kind) => kinds.includes(kind))
  }
  const rows: ProjectRow[] = []
  for (const candidate of candidates) {
    if (candidate.repository && rows.some((row) => row.repository && sameRepository(row.repository, candidate.repository!))) continue
    rows.push({ ...candidate, connected: connected(candidate.repository) })
  }
  for (const project of projects)
    if (!rows.some((row) => row.repository && sameRepository(row.repository, project.repository)))
      rows.push({ name: ownerRepo(project.repository), repository: project.repository, connected: connected(project.repository) })
  return rows.sort((a, b) => Number(b.connected.length > 0) - Number(a.connected.length > 0))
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

/* ------------------------------------------------------------------ */
/* One project                                                         */
/* ------------------------------------------------------------------ */

function ProjectPage({ client, repository, name, folder, apexes, onBack }: {
  client: CloudAccessClient
  repository: string
  name: string
  folder: string | undefined
  apexes: readonly string[]
  onBack: () => void
}) {
  const { phase, read, replace } = useCloudAccessAnswer(client, repository)
  const answer = phase.kind === "ready" ? phase.answer : undefined
  const project = answer?.projects.find((each) => sameRepository(each.repository, repository))
  const facts: SetupFacts | undefined = answer?.issuer && project ? { issuer: answer.issuer, project } : undefined
  return (
    <div className="flex flex-col gap-7" data-cloud-access-page={ownerRepo(repository)}>
      <div>
        <Action size="xs" className="-ml-1.5 mb-3 text-faint" onClick={onBack}>
          <ChevronLeftIcon />
          All projects
        </Action>
        <div className="flex items-center gap-2.5">
          <ProjectAvatar name={name} folder={folder} className="size-6" />
          <h3 className="min-w-0 truncate text-title font-semibold text-foreground">{name}</h3>
          <span className="min-w-0 truncate font-mono text-label text-faint">{ownerRepo(repository)}</span>
        </div>
      </div>
      {answer?.issuer === null ? (
        <p className="text-ui text-muted-foreground" data-cloud-access="unavailable">{UNAVAILABLE}</p>
      ) : phase.kind === "failed" ? (
        <ReadFailed message={phase.message} onRetry={read} />
      ) : (
        <>
          <p className="-mt-3 text-ui leading-relaxed text-muted-foreground">
            Connect a cloud once and every Thread allowed to use it signs in on its own. Threads get {CLOUD_TOKEN_MINUTES}-minute credentials for each role. No keys are stored.
          </p>
          <section className="flex flex-col gap-2">
            <Eyebrow>Clouds</Eyebrow>
            <ListCard>
              {CLOUD_KINDS.map((kind) => (
                <CloudRow
                  key={kind}
                  kind={kind}
                  client={client}
                  repository={repository}
                  facts={facts}
                  project={project}
                  target={project?.targets.find((target) => target.kind === kind)}
                  apexes={apexes}
                  onChanged={replace}
                />
              ))}
            </ListCard>
          </section>
          {facts ? <TokenClaims facts={facts} /> : null}
        </>
      )}
    </div>
  )
}

/** One cloud of the project: connected with its identity, who may use it and its last test, or the way to connect it. */
function CloudRow({ kind, client, repository, facts, project, target, apexes, onChanged }: {
  kind: CloudKind
  client: CloudAccessClient
  repository: string
  /** Undefined while the project is read. */
  facts: SetupFacts | undefined
  project: CloudAccessProject | undefined
  target: CloudTarget | undefined
  apexes: readonly string[]
  onChanged: (project: CloudAccessProject) => void
}) {
  const [mode, setMode] = useState<"idle" | "setting-up" | "confirming">("idle")
  const [test, setTest] = useState<TestPhase | undefined>(undefined)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const runTest = () => {
    setTest({ kind: "testing" })
    void client.test(repository, kind).then(
      (result) => setTest({ kind: "done", result }),
      (failure: Error) => setTest({ kind: "failed", message: said(failure) }),
    )
  }
  const disconnect = () => {
    setRemoving(true)
    setError(undefined)
    void client.remove(repository, kind).then(
      () => {
        setMode("idle")
        setTest(undefined)
        if (project) onChanged({ ...project, targets: project.targets.filter((each) => each.kind !== kind) })
      },
      (failure: Error) => setError(said(failure)),
    ).finally(() => setRemoving(false))
  }
  const name = CLOUD_NAMES[kind]
  return (
    <>
      <ListCardRow data-cloud={kind} data-cloud-connected={target ? "" : undefined} className="flex flex-col gap-2">
        <div className="flex min-h-8 items-center gap-4">
          <span className="w-28 shrink-0 text-ui font-medium text-foreground">{name}</span>
          <span className="min-w-0 flex-1">
            {target ? (
              <>
                <span className="block truncate font-mono text-label text-foreground" title={targetIdentity(target)}>{targetIdentity(target)}</span>
                <span className="mt-0.5 block truncate text-label text-muted-foreground">{scopeWords(target.scope, facts?.project.project ?? ownerRepo(repository))}</span>
              </>
            ) : (
              <span className="block truncate text-label text-faint">{OFFERS[kind]}</span>
            )}
          </span>
          {target ? (
            <span className="flex shrink-0 items-center gap-0.5">
              <TestChip test={test} />
              <Action size="xs" className="text-muted-foreground" disabled={test?.kind === "testing" || mode === "setting-up"} onClick={runTest}>Test</Action>
              <Action size="xs" className="text-muted-foreground" disabled={mode === "setting-up"} onClick={() => setMode("setting-up")}>Edit</Action>
              <Action size="xs" className="text-muted-foreground" disabled={mode !== "idle"} onClick={() => setMode("confirming")}>Disconnect</Action>
            </span>
          ) : mode === "setting-up" ? null : (
            <Action size="xs" tone="outline" disabled={!facts} data-cloud-connect={kind} onClick={() => setMode("setting-up")}>Connect</Action>
          )}
        </div>
        {target && test ? <TestOutcome test={test} target={target} /> : null}
        {mode === "confirming" ? (
          <div className="flex items-center gap-3 bg-raised/60 px-3 py-2">
            <p className="min-w-0 flex-1 text-label leading-relaxed text-muted-foreground">
              Disconnect {name}? New credentials stop within minutes, and Threads lose what they hold within the hour.
            </p>
            <Action size="xs" disabled={removing} onClick={() => setMode("idle")}>Cancel</Action>
            <Action size="xs" tone="danger" disabled={removing} onClick={disconnect}>{removing ? "Disconnecting…" : "Disconnect"}</Action>
          </div>
        ) : null}
        {error && mode !== "setting-up" ? <p role="alert" className="text-label text-negative">{error}</p> : null}
      </ListCardRow>
      {mode === "setting-up" && facts ? (
        <ListCardRow>
          <CloudSetup
            kind={kind}
            facts={facts}
            target={target}
            apexes={apexes}
            save={(input) => client.save(repository, input)}
            onCancel={() => setMode("idle")}
            onSaved={(project) => {
              setMode("idle")
              onChanged(project)
              // Saved, it's tested at once: who it signed in as, or the cloud's refusal.
              runTest()
            }}
          />
        </ListCardRow>
      ) : null}
    </>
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
function TestOutcome({ test, target }: { test: TestPhase; target: CloudTarget }) {
  if (test.kind === "testing") return null
  if (test.kind === "failed") return <p className="pl-32 text-label leading-relaxed text-muted-foreground">{test.message}</p>
  const result = test.result
  if (result.ok)
    return (
      <p className="pl-32 text-label leading-relaxed text-muted-foreground" data-cloud-test="ok">
        Signed in as <span className="font-mono text-foreground wrap-anywhere">{result.identity}</span>
      </p>
    )
  if (result.reason === "untestable")
    return (
      <p className="pl-32 text-label leading-relaxed text-muted-foreground" data-cloud-test="untestable">
        Only the service itself can check its tokens. Each carries the audience <span className="font-mono text-foreground">{target.audience}</span> and a subject matching <span className="font-mono text-foreground wrap-anywhere">{target.subject}</span>.
      </p>
    )
  return (
    <p className={cn("pl-32 text-label leading-relaxed", result.reason === "not-issuing" ? "text-muted-foreground" : "text-negative")} data-cloud-test={result.reason}>
      {result.said}
    </p>
  )
}

/** What a token says, for writing a trust policy by hand: the issuer, its keys, and each claim. */
function TokenClaims({ facts }: { facts: SetupFacts }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Eyebrow>What your cloud sees</Eyebrow>
        <Action size="xs" className="text-faint" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "Hide" : "Show the token’s claims"}</Action>
      </div>
      {open ? (
        <ListCard>
          <ListCardRow>
            <p className="text-label leading-relaxed text-muted-foreground">
              Each Thread signs in with a token from <span className="font-mono text-foreground">{facts.issuer}</span>. It lives {CLOUD_TOKEN_MINUTES} minutes and is renewed before it lapses.
            </p>
            <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-label">
              {TOKEN_CLAIMS.map((each) => (
                <div key={each.claim} className="contents">
                  <dt className="font-mono text-foreground/90">{each.claim}</dt>
                  <dd className="text-muted-foreground">{each.says}</dd>
                </div>
              ))}
            </dl>
          </ListCardRow>
        </ListCard>
      ) : null}
    </section>
  )
}
