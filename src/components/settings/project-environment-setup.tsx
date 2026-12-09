import { useEffect, useState, type ReactNode } from "react"
import type { EnvironmentSetupView } from "@mako/host/contracts/environment-setup"
import type { SetupBuild } from "@mako/protocol/setup-builds"
import { Action, Chip, Eyebrow, Field, ListCard, ListCardRow } from "@/components/ui/kit"
import { Collapse } from "@/components/ui/collapse"
import { Shimmer } from "@/components/ui/shimmer"
import { cn } from "@/lib/utils"
import { localWords } from "@mako/protocol/computer-words"
import {
  readEnvironmentSetup,
  readSetupLog,
  rebuildSetup,
  rollBackSetup,
  testSetup,
  unfollowEnvironmentSetup,
  useEnvironmentSetup,
} from "@/state/environment-setup"

/**
 * A project's setup, in Settings › Projects & Git › Environment: what the recipe runs once (setup, which the cloud snapshot
 * is built with) and at every start (refresh), what Threads can launch, and the snapshot itself: which version built
 * it, each build with its log, a rollback to the version before, and a test build from a branch or a commit.
 */
export function EnvironmentSetupPart({ root }: { root: string }) {
  const view = useEnvironmentSetup((state) => state.byFolder[root])
  const busy = useEnvironmentSetup((state) => state.busy[root])
  const failed = useEnvironmentSetup((state) => state.failed[root])
  useEffect(() => {
    void readEnvironmentSetup(root)
    const again = () => { if (document.visibilityState === "visible") void readEnvironmentSetup(root) }
    window.addEventListener("focus", again)
    return () => {
      window.removeEventListener("focus", again)
      unfollowEnvironmentSetup(root)
    }
  }, [root])
  return (
    <section className="flex flex-col gap-2" data-environment-part="setup">
      <div className="flex items-baseline gap-3">
        <Eyebrow>Setup</Eyebrow>
        <span className="min-w-0 truncate text-label text-faint">From the recipe: run once, then at every start.</span>
      </div>
      {!view ? (
        <ListCard>
          <ListCardRow>
            {failed ? (
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1 text-label text-muted-foreground">The setup couldn’t be read: {failed}</p>
                <Action size="xs" className="text-muted-foreground" onClick={() => void readEnvironmentSetup(root)}>Read again</Action>
              </div>
            ) : (
              <p className="text-ui text-faint"><Shimmer text="Reading the setup…" /></p>
            )}
          </ListCardRow>
        </ListCard>
      ) : (
        <Setup view={view} busy={busy} failed={failed} />
      )}
    </section>
  )
}

function Setup({ view, busy, failed }: { view: EnvironmentSetupView; busy: string | undefined; failed: string | undefined }) {
  const recipe = view.app.recipe.kind === "ready" ? view.app.recipe.recipe : undefined
  const setup = recipe?.prepare ?? []
  const refresh = recipe?.refresh ?? []
  return (
    <ListCard>
      <Steps title="Setup" empty="Nothing to install." hint="In a new copy, and again when its inputs change.">
        {setup.map((step) => (
          <StepLine key={step.command} command={step.command} aside={step.phase === "thread" ? "Per Thread" : "In the snapshot"} />
        ))}
      </Steps>
      <Steps title="Refresh" empty="Nothing runs at each start." hint={refreshHint(view)}>
        {refresh.map((step) => <StepLine key={step.name} name={step.name} command={step.command} />)}
      </Steps>
      {recipe ? <Launch processes={recipe.processes.map((process) => process.name)} checks={Object.keys(recipe.checks)} /> : null}
      <Cloud view={view} busy={busy} />
      {failed ? (
        <ListCardRow>
          <p className="text-label text-caution [overflow-wrap:anywhere]">{failed}</p>
        </ListCardRow>
      ) : null}
    </ListCard>
  )
}

function refreshHint(view: EnvironmentSetupView): string {
  const last = view.refresh
  if (!last) return "Before the app starts, and as a cloud machine wakes."
  return last.ok ? localWords(`Last ran on this Mac ${ago(last.at)}, ${seconds(last.ms)}.`) : localWords(`Last run on this Mac stopped: ${last.failed ?? "a step failed"}.`)
}

function Steps({ title, hint, empty, children }: { title: string; hint: string; empty: string; children: ReactNode[] }) {
  return (
    <ListCardRow>
      <div className="flex items-baseline gap-3">
        <span className="shrink-0 text-ui font-medium text-foreground">{title}</span>
        <span className="min-w-0 flex-1 truncate text-label text-faint">{hint}</span>
      </div>
      <div className="mt-1.5 flex flex-col gap-1">
        {children.length ? children : <span className="text-label text-faint">{empty}</span>}
      </div>
    </ListCardRow>
  )
}

function StepLine({ name, command, aside }: { name?: string; command: string; aside?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      {name ? <span className="shrink-0 text-label text-foreground">{name}</span> : null}
      <code className="min-w-0 flex-1 truncate font-mono text-label text-muted-foreground" title={command}>{command}</code>
      {aside ? <span className="shrink-0 text-label text-faint">{aside}</span> : null}
    </div>
  )
}

/** What a Thread can start from the recipe: its processes, such as the dev server, and its checks, such as the tests. */
function Launch({ processes, checks }: { processes: string[]; checks: string[] }) {
  if (!processes.length && !checks.length) return null
  return (
    <ListCardRow>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="shrink-0 text-ui font-medium text-foreground">Launch</span>
        {processes.map((name) => <Chip key={`process-${name}`}>{name}</Chip>)}
        {checks.map((tier) => <Chip key={`check-${tier}`}>{tier === "quick" ? "Quick check" : "Full check"}</Chip>)}
        <span className="min-w-0 flex-1 truncate text-label text-faint">Started from a Thread’s app controls.</span>
      </div>
    </ListCardRow>
  )
}

/** The cloud snapshot: what built it, its builds and logs, the rollback and a test build. */
function Cloud({ view, busy }: { view: EnvironmentSetupView; busy: string | undefined }) {
  const cloud = view.cloud
  if ("off" in cloud) {
    if (cloud.off === "signed-out" || cloud.off === "no-cloud") return null
    return (
      <ListCardRow>
        <div className="flex items-baseline gap-3">
          <span className="shrink-0 text-ui font-medium text-muted-foreground">Cloud snapshot</span>
          <span className="min-w-0 flex-1 text-label text-faint">This project has no GitHub repository, so cloud Threads can’t run it.</span>
        </div>
      </ListCardRow>
    )
  }
  if ("problem" in cloud) {
    return (
      <ListCardRow>
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-ui font-medium text-muted-foreground">Cloud snapshot</span>
          <span className="min-w-0 flex-1 truncate text-label text-faint">Couldn’t be read just now.</span>
          <Action size="xs" className="text-muted-foreground" onClick={() => void readEnvironmentSetup(view.root)}>Read again</Action>
        </div>
      </ListCardRow>
    )
  }
  const { status } = cloud
  const published = view.app.recipe.kind === "ready" && view.app.recipe.source === "mako" ? view.app.recipe.version : undefined
  const built = status.current?.setup?.version
  const behind = published !== undefined && status.current !== undefined && built !== published && !status.building
  return (
    <>
      <ListCardRow>
        <div className="flex items-center gap-3" data-setup-status={status.state}>
          <span className="shrink-0 text-ui font-medium text-foreground">Cloud snapshot</span>
          <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{statusWords(status)}</span>
          {behind ? (
            <Action size="xs" className="shrink-0 text-muted-foreground" data-setup-action="rebuild" disabled={busy !== undefined} onClick={() => void rebuildSetup(view.root)}>
              {busy === "rebuild" ? "Asking…" : `Build with version ${published}`}
            </Action>
          ) : null}
        </div>
      </ListCardRow>
      {status.builds.length ? <Builds root={view.root} builds={status.builds} /> : null}
      <ListCardRow>
        <div className="flex flex-wrap items-center gap-2">
          <TestSetup root={view.root} busy={busy} building={status.building?.kind === "test"} />
          {view.rollback ? (
            <Action size="xs" tone="ghost" className="ml-auto shrink-0 text-muted-foreground" data-setup-action="rollback" disabled={busy !== undefined} onClick={() => void rollBackSetup(view.root)}>
              {busy === "rollback" ? "Rolling back…" : `Roll back to version ${view.rollback.to}`}
            </Action>
          ) : null}
        </div>
      </ListCardRow>
    </>
  )
}

function statusWords(status: Extract<EnvironmentSetupView["cloud"], { status: unknown }>["status"]): string {
  const current = status.current
  const setup = current?.setup
  const what = setup ? (setup.version ? `version ${setup.version}` : setup.source === "committed" ? "the committed recipe" : "no setup") : undefined
  if (status.building) {
    const since = `for ${seconds(Date.now() - status.building.since)}`
    return status.building.kind === "test" ? `Testing the setup at ${status.building.ref ?? "a ref"}, ${since}` : `Building ${since}`
  }
  if (current) return `Built ${ago(current.madeAt)}${what ? ` with ${what}` : ""}${current.commit ? ` at ${current.commit.slice(0, 7)}` : ""}`
  if (status.state === "waiting") return "Waits for room to build; cloud Threads clone meanwhile"
  return "Not built yet; the first cloud Thread asks for it"
}

/** The builds, newest first; each opens to its log, read when it's opened. */
function Builds({ root, builds }: { root: string; builds: SetupBuild[] }) {
  const [open, setOpen] = useState<string | undefined>()
  return (
    <ListCardRow className="py-1.5">
      {builds.map((build) => (
        <BuildRow key={build.id} root={root} build={build} open={open === build.id} onToggle={() => setOpen(open === build.id ? undefined : build.id)} />
      ))}
    </ListCardRow>
  )
}

function BuildRow({ root, build, open, onToggle }: { root: string; build: SetupBuild; open: boolean; onToggle: () => void }) {
  const log = useEnvironmentSetup((state) => state.logs[root]?.[build.id])
  useEffect(() => {
    if (open && log === undefined) void readSetupLog(root, build.id)
  }, [open, log, root, build.id])
  const failedStep = build.steps.find((step) => !step.ok)
  return (
    <div className="flex flex-col" data-setup-build={build.kind}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-center gap-2 py-1.5 text-left">
        <span className={cn("size-1.5 shrink-0 rounded-full", build.ok ? "bg-positive" : "bg-negative")} aria-hidden />
        <span className="shrink-0 text-label text-foreground">{build.kind === "test" ? `Test at ${build.ref ?? "a ref"}` : "Snapshot"}</span>
        <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">
          {[
            build.setup?.version ? `version ${build.setup.version}` : build.setup?.source === "committed" ? "committed recipe" : undefined,
            build.commit?.slice(0, 7),
            build.ok ? "passed" : failedStep ? `${failedStep.name} ${failedStep.timedOut ? "ran out of time" : `exited ${failedStep.code ?? ""}`.trim()}` : build.failed ?? "failed",
          ].filter(Boolean).join(" · ")}
        </span>
        <span className="shrink-0 text-label text-faint tabular-nums">{seconds(build.ms)} · {ago(build.finishedAt)}</span>
      </button>
      <Collapse open={open}>
        <div className="mb-2 max-h-72 overflow-auto bg-raised px-3 py-2">
          {log === undefined ? (
            <span className="text-label text-faint"><Shimmer text="Reading the log…" /></span>
          ) : log.kind === "read" ? (
            <pre className="whitespace-pre-wrap font-mono text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{log.text || "No output."}</pre>
          ) : (
            <span className="text-label text-faint">The log couldn’t be read: {log.why}</span>
          )}
        </div>
      </Collapse>
    </div>
  )
}

/** A branch or commit to build the setup at; its result is the newest build when it's done. */
function TestSetup({ root, busy, building }: { root: string; busy: string | undefined; building: boolean }) {
  const [ref, setRef] = useState("")
  const asked = ref.trim()
  return (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (asked) void testSetup(root, asked)
      }}
    >
      <Field value={ref} onChange={(event) => setRef(event.target.value)} placeholder="Branch or commit" aria-label="Branch or commit to test the setup at" className="w-48 font-mono text-label" data-setup-test-ref />
      <Action size="xs" tone="outline" type="submit" data-setup-action="test" disabled={!asked || busy !== undefined || building}>
        {busy === "test" || building ? "Testing…" : "Test setup"}
      </Action>
    </form>
  )
}

function seconds(ms: number): string {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1_000)} s`
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`
  const days = Math.round(hours / 24)
  return `${days} ${days === 1 ? "day" : "days"} ago`
}
