import { AboutMako } from "./about-section"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react"
import type { BuildFailure, CheckoutUpdate, RevisionChanges, UncommittedChanges, UnsurePerformance, UpdateInstallation } from "@mako/host/contracts/app-lifecycle"
import {
  autoUpdateText,
  builtWith,
  missingDependenciesText,
  shortRevision,
  uncommittedChangeText,
  uncommittedCount,
  updateSourceText,
  type UpdateSourceText,
} from "@mako/host/contracts/update-source-text"
import { Action, Chip, SettingRow, Toggle } from "@/components/ui/kit"
import { IfCanChooseFolder, IfCanReveal } from "@/components/ui/machine-gate"
import { MakoTile } from "@/components/ui/mako-mark"
import { Spinner } from "@/components/ui/spinner"
import { desktop } from "@/state/desktop"
import { useSession } from "@/state/session"
import { updates, useUpdates } from "@/state/updates"
import { application, useApplication } from "@/state/application"
import { runCommand } from "@/extend/commands"
import { cn } from "@/lib/utils"
import { localWords } from "@mako/protocol/computer-words"

type BuildPhase = Extract<UpdateInstallation["local"], { kind: "building" }>["phase"]
/** Each phase's step in the progress row; installing dependencies is part of preparing. */
const phaseSteps = {
  installing: 0,
  copying: 0,
  compiling: 1,
  checking: 1, // Older hosts still run checks after compiling.
  packaging: 2,
  verifying: 3,
} satisfies Record<BuildPhase, number>
const phaseLabels = ["Prepare", "Build", "Package", "Verify"]

/** The commit subjects a change count stands for, newest first, and how many more there are. */
function ChangeList({ changes, label }: { changes: RevisionChanges; label: string }) {
  if (!changes.count) return null
  const more = changes.count - changes.titles.length
  return (
    <ul aria-label={label} className="flex flex-col gap-1 text-label leading-relaxed text-muted-foreground" data-testid="update-changes">
      {changes.titles.map((title, index) => (
        <li key={`${index}-${title}`} className="truncate" title={title}>
          {title}
        </li>
      ))}
      {more > 0 && <li className="text-faint">and {more} more</li>}
    </ul>
  )
}

/**
 * The uncommitted files a build takes from its checkout, or took: how many
 * on one line, and behind it each file with what happened to it. Shown
 * before a build, on the build that's ready, and on the installed app.
 */
function UncommittedFiles({ uncommitted, label, className, left }: { uncommitted: UncommittedChanges | undefined; label: string; className?: string; left?: boolean }) {
  if (!uncommitted?.count) return null
  const more = uncommitted.count - uncommitted.files.length
  return (
    <details className={cn("group/uncommitted", className)} data-testid="uncommitted">
      <summary className="pressable -mx-1 flex w-fit cursor-pointer list-none items-center gap-1 px-1 py-0.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden className="size-3 shrink-0 transition-transform duration-150 ease-(--ease-out) group-open/uncommitted:rotate-90" />
        {left ? `Leaves out ${uncommittedCount(uncommitted.count)}` : `Includes ${uncommittedCount(uncommitted.count)}`}
      </summary>
      <ul aria-label={label} className="mt-1 flex max-h-60 flex-col gap-1 overflow-y-auto pl-4 text-label">
        {uncommitted.files.map((file) => (
          <li key={file.path} className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={file.path}>
              {file.path}
            </span>
            <span className="max-w-[45%] shrink-0 truncate text-faint" title={uncommittedChangeText(file)}>
              {uncommittedChangeText(file)}
              {file.by?.length ? ` · ${file.by.join(", ")}` : ""}
            </span>
          </li>
        ))}
        {more > 0 && <li className="text-faint">and {more} more</li>}
      </ul>
    </details>
  )
}

/** What a performance check the Mac was too busy for measured: when, how busy, and the rows it couldn't settle. */
function MeasuredPerformance({ performance }: { performance: UnsurePerformance }) {
  const at = new Date(performance.measuredAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  return (
    <div className="mx-4 mb-4 flex flex-col gap-2 bg-background/40 p-3 text-label" data-testid="update-performance">
      <p className="leading-relaxed text-muted-foreground">
        Measured {at}
        {performance.busy.length ? `: ${performance.busy.join("; ")}.` : "."}
      </p>
      {performance.machine && <p className="font-mono text-faint">{performance.machine}</p>}
      <p className="text-faint">
        {performance.rows.length === 1 ? "A timing it couldn't tell" : `${performance.rows.length} timings it couldn't tell`} from the code {performance.rows.length === 1 ? "its baseline" : "their baselines"} measured:
      </p>
      <ul aria-label="Timings it couldn't tell" className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {performance.rows.map((row) => (
          <li key={row} className="truncate font-mono text-muted-foreground" title={row}>
            {row}
          </li>
        ))}
      </ul>
    </div>
  )
}

const BLAME = { code: "The code", machine: localWords("This Mac"), checkout: "The checkout" } satisfies Record<BuildFailure["blame"], string>

/** A failed build: what failed, whose it reads as, what to do next, and what the failing command printed. */
function FailureDetails({ failure }: { failure: BuildFailure }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="update-failure">
      <p>
        <span className="font-medium">{BLAME[failure.blame]}:</span> {failure.what}
      </p>
      <p className="text-foreground">{failure.next}</p>
      {failure.details && (
        <details className="group/details">
          <summary className="pressable w-fit cursor-pointer list-none text-label text-negative/80 hover:text-negative [&::-webkit-details-marker]:hidden">
            What it printed
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto bg-background/60 p-2 font-mono text-label whitespace-pre-wrap text-muted-foreground">{failure.details}</pre>
        </details>
      )}
    </div>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleString(undefined, { hour: "numeric", minute: "2-digit" })

/** The switch for building and installing by itself, and what it's doing now. */
function AutomaticUpdates({ installation, upstream, disabled }: { installation: UpdateInstallation; upstream: string | null; disabled: boolean }) {
  const auto = installation.auto
  if (!auto || !installation.source) return null
  const unavailable = auto.step.kind === "unavailable"
  return (
    <div className="mx-4 mb-4 bg-background/40 px-3" data-testid="update-automatic">
      <SettingRow title="Builds and installs itself when agents are quiet" description={autoUpdateText(auto, upstream, clock)}>
        <Toggle label="Build and install updates by itself" on={auto.on && !unavailable} disabled={disabled || unavailable} onChange={() => void application.setAutomatic(!auto.on)} />
      </SettingRow>
    </div>
  )
}

const minutes = (ms: number) => ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`

/** The card's headline and the sentence under it. */
interface CardCopy {
  title: string
  detail: string
}

/**
 * What the card says for a locally signed install: the build under way, the
 * build ready, or what Build would take from the checkout right now.
 */
function localCopy(installation: UpdateInstallation, text: UpdateSourceText | null): CardCopy {
  const { local, checkout } = installation
  if (local.kind === "ready" && local.performance)
    return {
      title: localWords("Your Mac was too busy to measure performance"),
      detail: localWords("The update is built and verified. Mako will check its performance again when the Mac is quieter, or you can install it without that check."),
    }
  if (local.kind === "ready" && local.automatic)
    return { title: "Your update is ready", detail: "Mako built it by itself and installs it once agents are quiet or at a safe point. Install it now, after agents finish, if you'd rather not wait." }
  if (local.kind === "ready") return { title: "Your update is ready", detail: "Verified and ready. Install after agents finish, or choose when to stop them." }
  if (local.kind === "building" && local.remeasuring)
    return {
      title: "Measuring performance again",
      detail: "The update is built. Mako is timing it again beside the code its performance baselines measured. Your installed app and agents stay running.",
    }
  if (local.kind === "building" && local.phase === "installing")
    return {
      title: "Installing dependencies…",
      detail: `${local.dependencies ? `${missingDependenciesText(local.dependencies)} ` : ""}Mako is running npm install in its own copy before it builds. Your checkout, installed app and agents stay as they are.`,
    }
  if (local.kind === "building") {
    const upstream = checkout?.kind === "checkout" ? checkout.upstream?.name : undefined
    const what = local.from === "upstream" ? `${upstream ?? "the upstream"} ` : local.from === "checkout" ? "your checkout at " : ""
    return {
      title: local.revision ? `Building ${what}${shortRevision(local.revision)}` : "Preparing your next build",
      detail: local.from === "upstream"
        ? "Building in a clean copy of Mako's own; your checkout isn't touched. Your installed app and agents stay running."
        : "Building separately. Your installed app and agents stay running.",
    }
  }
  if (checkout?.kind === "unreadable") return { title: "Mako can't read the checkout", detail: checkout.reason }
  if (text) return text
  if (installation.source && installation.reading) return { title: "Checking your checkout", detail: "Fetching what's new and comparing it with your app." }
  return { title: "Update from your checkout", detail: "Build and verify a new app without leaving Mako." }
}

/** Plain instructions survive quitting. Never put a checkout path or the contents of a Git remote in a command. */
function CheckoutUpdate({ installation, windows }: { installation: UpdateInstallation; windows: boolean }) {
  const lifecycle = useApplication((state) => state.lifecycle)
  const busy = useApplication((state) => state.busy)
  const error = useApplication((state) => state.error)
  const operation = lifecycle?.operation
  const quitting = operation?.kind === "waiting" && operation.action === "quit"
  const root = installation.source
  const supported = windows && installation.defaultCheckout
  const [candidate, setCandidate] = useState<CheckoutUpdate>({ kind: "idle" })
  const [working, setWorking] = useState(false)
  const waiting = operation?.kind === "waiting" && operation.action === "restart"
  const blocked = working || busy || !operation || (operation.kind !== "idle" && operation.kind !== "error")
  useEffect(() => {
    if (!supported) return
    let live = true
    void application.checkoutUpdate("state").then((state) => {
      if (live) setCandidate(state)
    }, () => {})
    return () => { live = false }
  }, [supported])
  const request = async (action: "build" | "switch") => {
    setWorking(true)
    try {
      setCandidate(await application.checkoutUpdate(action))
    } catch {
      setCandidate({ kind: "error", message: "Check the running checkout and any pending restart before trying again." })
    } finally {
      setWorking(false)
    }
  }
  const npm = windows ? "npm.cmd" : "npm"
  const steps = [
    ["Keep this checkout and launcher for rollback. Check for edits here and back them up.", "git status"],
    ["In a new empty folder outside this checkout, get the official source.", "git clone --branch main --single-branch https://github.com/Verbiflow/mako.git mako-next"],
    ["Open a terminal inside mako-next. Verify this commit on GitHub before running its code. Review and bring over any local edits you need.", "git rev-parse HEAD"],
    [
      "Use Node.js 24. Run each line separately and stop on any error. Confirm the last line prints an Electron path.",
      `${npm} ci --ignore-scripts`,
      `${npm} run build`,
      `node -p "require('electron')"`,
    ],
    [windows
      ? "Save terminal work and choose Quit when idle below. Wait for Mako to exit completely."
      : "Save terminal work, let agents finish and quit Mako completely."],
    windows && installation.defaultCheckout
      ? ["From mako-next, use your usual launch environment and the default profile.", String.raw`.\node_modules\.bin\electron.cmd . --mako-prod`]
      : ["Point your usual launcher at mako-next, keeping the same profile and environment."],
    ["Check your Threads before changing any shortcut. To go back, quit completely and reopen the original checkout with its launcher."],
  ]
  const copy = () => {
    const guide = steps.map(([step, ...commands], index) => [`${index + 1}. ${step}`, ...commands].join("\n")).join("\n\n")
    void navigator.clipboard.writeText(guide).then(
      () => toast("Rebuild steps copied"),
      () => toast.error("Select the steps and copy them manually."),
    )
  }
  return (
    <div className="flex flex-col gap-3 bg-raised p-4">
      <div>
        <h4 className="text-ui font-medium" data-testid="update-title">Update from source</h4>
        <p className="mt-1 text-ui leading-relaxed text-muted-foreground" data-testid="update-detail">
          {supported
            ? "Review the official main commit before building it in a new folder. Your edits and original launcher stay here."
            : "Build a separate checkout so this one stays usable. Reloading the interface only reads files already on disk."}
        </p>
        {root && <p className="mt-1 font-mono text-label break-all text-muted-foreground select-all">{root}</p>}
      </div>
      {candidate.kind === "error" && <p role="alert" className="text-ui text-negative">{candidate.message}</p>}
      {candidate.kind === "ready" && (
        <p className="select-text text-ui text-muted-foreground">
          Verified main at {candidate.revision.slice(0, 10)}. Local changes stay in the original checkout ({candidate.edits} paths).
          <span className="block break-all font-mono text-label">{candidate.root}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {supported && (waiting ? (
          <Action tone="tonal" size="md" disabled={busy} onClick={() => void application.cancel()}>Cancel restart</Action>
        ) : (
          <Action tone="solid" size="md" disabled={blocked} onClick={() => void request(candidate.kind === "ready" ? "switch" : "build")}>
            {working && <Spinner />}
            {candidate.kind === "ready" ? working ? "Verifying…" : "Switch when idle" : working ? "Preparing build…" : "Review and build"}
          </Action>
        ))}
        {candidate.kind === "ready" && (
          <IfCanReveal>
            <Action tone="tonal" size="md" onClick={() => void desktop.revealPath(candidate.root)}><FolderIcon />Open build</Action>
          </IfCanReveal>
        )}
        {root && (
          <IfCanReveal>
            <Action tone="tonal" size="md" onClick={() => void desktop.revealPath(root)}><FolderIcon />Open checkout</Action>
          </IfCanReveal>
        )}
        <Action tone="tonal" size="md" onClick={() => void desktop.openUrl("https://github.com/Verbiflow/mako/commits/main/")}>
          <ExternalLinkIcon />View commits
        </Action>
      </div>
      <details open={!supported} className="text-ui">
        <summary className="cursor-pointer">Manual rebuild and rollback</summary>
        <Action tone="tonal" size="md" onClick={copy}><CopyIcon />Copy rebuild steps</Action>
        <ol className="list-decimal space-y-2 pl-5 text-ui leading-relaxed text-muted-foreground select-text">
          {steps.map(([step, ...commands]) => (
            <li key={step}>
              {step}
              {commands.map((command) => (
                <code key={command} className="block font-mono text-label break-all text-foreground select-all">{command}</code>
              ))}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          {windows && (
            <Action
              tone="tonal"
              size="md"
              disabled={quitting ? busy : blocked}
              onClick={() => void (quitting ? application.cancel() : application.wait("quit"))}
            >
              {quitting ? "Cancel quit" : "Quit when idle"}
            </Action>
          )}
          {(!windows || !installation.defaultCheckout) && (
            <Action tone="tonal" size="md" onClick={() => runCommand("app.reload-interface")}>
              <RefreshCwIcon />Reload interface only
            </Action>
          )}
        </div>
      </details>
      {error && <p role="alert" className="text-ui text-negative">{error}</p>}
    </div>
  )
}

function UnsignedUpdate({ windows }: { windows: boolean }) {
  return (
    <div className="flex flex-col gap-3 bg-raised p-4">
      <div>
        <h4 className="text-ui font-medium" data-testid="update-title">Update with an installer</h4>
        <p className="mt-1 text-ui leading-relaxed text-muted-foreground" data-testid="update-detail">
          This build is unsigned. Get a newer installer from the same trusted source and run it after agents finish.
        </p>
      </div>
      {windows && (
        <>
          <p className="text-label leading-relaxed text-muted-foreground">
            For a GitHub build, sign in and choose a successful run on main. Extract its Windows x64 artifact.
            Check Mako-Setup-x64.exe against SHA256SUMS-windows.txt. A match checks the download only.
          </p>
          <Action tone="solid" className="self-start" size="md"
            onClick={() => void desktop.openUrl("https://github.com/Verbiflow/mako/actions/workflows/windows-release.yml?query=branch%3Amain")}>
            Windows builds<ExternalLinkIcon />
          </Action>
        </>
      )}
    </div>
  )
}

/** Which version is running, and whether there is a newer one. */
export function UpdatesSection() {
  const release = useUpdates((state) => state)
  const installation = useApplication((state) => state.installation)
  const lifecycle = useApplication((state) => state.lifecycle)
  const error = useApplication((state) => state.error)
  const busy = useApplication((state) => state.busy)
  const local = installation?.distribution === "local"
  const source = installation?.source ?? null
  // Opening Updates asks what's available; a fetch within the last minute answers.
  useEffect(() => {
    if (local && source) void application.checkSource()
  }, [local, source])
  const checkout = installation?.checkout ?? null
  const text = checkout?.kind === "checkout" ? updateSourceText(checkout) : null
  const reading = installation?.reading ?? false
  const published = installation?.distribution === "signed"
  const building = installation?.local.kind === "building"
  const ready =
    installation?.local.kind === "ready" || release.status === "ready"
  const windows = useSession((state) => state.platform === "win32")
  // A Linux host can have a verified update ready without a packaged desktop.
  const manual = installation?.distribution === "unsigned" || (installation?.distribution === "development" && (windows || !ready))
  const pending =
    lifecycle?.operation.kind === "waiting" ||
    lifecycle?.operation.kind === "applying" ||
    lifecycle?.operation.kind === "stopping"
  const phase =
    installation?.local.kind === "building"
      ? phaseSteps[installation.local.phase]
      : -1
  const build = installation?.build
  const nextBuild =
    installation?.local.kind === "ready" ? installation.local.build : null
  const failed =
    installation?.local.kind === "error"
      ? installation.local.message
      : error || release.error
  const failure = installation?.local.kind === "error" ? installation.local.failure : undefined
  // What to run by hand when Mako won't or couldn't, apart from the words so it copies whole.
  const fix = installation?.local.kind === "error" ? installation.local.command : undefined
  const copy = local && installation ? localCopy(installation, text) : null
  const prepared = installation?.local.kind === "ready" ? installation.local : null
  const unsure = prepared?.performance
  const remeasuring = installation?.local.kind === "building" && installation.local.remeasuring
  // What Build would bring, listed before it runs; nothing while it builds or once it's ready.
  const coming = !building && !prepared && checkout?.kind === "checkout" && text?.action ? checkout.changes : null
  // The uncommitted files Build would take as they are, until the build it makes names its own.
  const taking = !prepared && checkout?.kind === "checkout" && (building || text?.action || text?.alternative) ? checkout.uncommitted : undefined
  const buildingFrom = installation?.local.kind === "building" ? installation.local.from : undefined
  const leavesOut = (building ? buildingFrom : text?.from) === "upstream"
  const buildLabel = remeasuring ? "Measuring…" : building ? "Building…" : ready ? "Build again" : text?.action ?? "Build update"
  const nothingToBuild = Boolean(text && !text.action) || checkout?.kind === "unreadable"
  // The other build on offer, beside Build: the checkout as it is, or the upstream instead.
  const alternative = local && !building && !ready && !unsure ? text?.alternative ?? null : null
  const label = local
    ? "Local installation"
    : published
      ? "Release installation"
      : installation?.distribution === "development"
        ? "Development checkout"
        : "Unsigned installation"

  return (
    <div className="flex flex-col gap-6" data-testid="updates-section">
      <div className="flex items-start gap-4">
        <MakoTile className="size-14" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-title font-medium">Mako {release.version}</h3>
            <Chip>{installation ? label : "Reading installation"}</Chip>
          </div>
          <p className="mt-1.5 text-ui text-muted-foreground">
            {build
              ? `Built ${new Date(build.builtAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
              : "This build did not record a build date."}
          </p>
          {build && (
            <p
              className="mt-1 text-label text-faint"
              title={`Source revision: ${build.revision ?? "unavailable"}`}
              data-testid="installed-revision"
            >
              {build.revision ? (
                <>
                  Revision <span className="font-mono text-muted-foreground">{shortRevision(build.revision)}</span>
                  {builtWith(build) ? ` ${builtWith(build)}` : ""}
                  {build.automatic ? " built by itself" : ""} ·{" "}
                </>
              ) : null}
              Build <span className="font-mono">{build.id}</span>
            </p>
          )}
          {build && <UncommittedFiles uncommitted={build.uncommitted} label="Uncommitted changes in the installed app" className="mt-2" />}
          {installation?.installed && installation.installed.count > 0 && (
            <div className="mt-3 flex flex-col gap-1.5" data-testid="installed-changes">
              <p className="text-label text-faint">
                {installation.installed.from ? (
                  <>
                    Updated from <span className="font-mono">{shortRevision(installation.installed.from)}</span> ·{" "}
                  </>
                ) : null}
                {installation.installed.count} {installation.installed.count === 1 ? "change" : "changes"} in this build
              </p>
              <ChangeList changes={installation.installed} label="Changes in this build" />
            </div>
          )}
        </div>
      </div>

      {manual && (installation.distribution === "unsigned" ? <UnsignedUpdate windows={windows} /> : <CheckoutUpdate installation={installation} windows={windows} />)}
      {!manual && installation && <div className="overflow-hidden bg-raised">
        <div className="flex items-start justify-between gap-4 p-4">
          <div className="min-w-0">
            <h4 className="text-ui font-medium" data-testid="update-title">
              {copy
                ? copy.title
                : ready
                  ? "Your update is ready"
                  : "Keep Mako up to date"}
            </h4>
            <p className="mt-1 text-ui leading-relaxed text-muted-foreground" data-testid="update-detail">
              {copy
                ? copy.detail
                : ready
                  ? "Verified and ready. Install after agents finish, or choose when to stop them."
                  : "Updates download in the background. You decide when they install."}
            </p>
            {local && text?.offline && !building && (
              <p className="mt-1.5 text-label leading-relaxed text-faint" data-testid="update-offline">
                {text.offline}
              </p>
            )}
          </div>
          {ready && !unsure && (
            <ShieldCheckIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          )}
        </div>

        {local && (
          <div className="mx-4 mb-4 bg-background/40">
            <div className="flex items-center gap-3 p-3">
              <FolderIcon className="size-4 shrink-0 text-faint" />
              <div className="min-w-0 flex-1">
                <p className="text-label text-faint">Source checkout</p>
                <p
                  className="mt-0.5 truncate text-ui"
                  title={installation.source ?? undefined}
                >
                  {installation.source || "Choose your Mako source folder"}
                </p>
                {installation.source && (text || reading) && (
                  <p className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-label text-faint" data-testid="update-standing">
                    {reading && <Spinner aria-label="Checking" className="size-3 shrink-0" />}
                    {text?.standing ?? "Checking…"}
                  </p>
                )}
              </div>
              <IfCanChooseFolder>
                <Action
                  tone="tonal"
                  disabled={busy || building || pending}
                  onClick={() => void application.selectSource()}
                >
                  {installation.source ? "Change…" : "Choose…"}
                </Action>
              </IfCanChooseFolder>
            </div>
            <p className="px-3 py-2 text-label leading-relaxed text-faint">
              Only choose a checkout you trust. Building runs its scripts in a
              private copy, and Mako never moves or changes the checkout. A
              build of the checkout as it is takes every uncommitted change in
              it, whoever made it; a build of its upstream takes none.
            </p>
          </div>
        )}
        {local && <AutomaticUpdates installation={installation} upstream={checkout?.kind === "checkout" ? checkout.upstream?.name ?? null : null} disabled={busy} />}
        {coming && coming.count > 0 && (
          <div className="mx-4 mb-4">
            <ChangeList changes={coming} label="Changes Build brings" />
          </div>
        )}
        <UncommittedFiles uncommitted={taking} label={leavesOut ? "Uncommitted changes this build leaves out" : "Uncommitted changes Build takes"} left={leavesOut} className="mx-4 mb-4" />

        {building && !remeasuring && (
          <ol
            className="grid grid-cols-4 gap-2 px-4 pb-5"
            aria-label="Build progress"
          >
            {phaseLabels.map((name, index) => (
              <li
                key={name}
                aria-current={index === phase ? "step" : undefined}
                className={cn(
                  "flex flex-col gap-2 text-label",
                  index > phase ? "text-faint" : "text-foreground"
                )}
              >
                <div
                  className={cn(
                    "h-0.5 rounded-full",
                    index <= phase ? "bg-foreground/65" : "bg-fill-hover"
                  )}
                />
                <span className="flex items-center gap-1">
                  {index < phase && <CheckIcon className="size-3" />}
                  {name}
                </span>
              </li>
            ))}
          </ol>
        )}
        {nextBuild && (
          <div className="mx-4 mb-4 flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 bg-raised px-3 py-2 text-label" data-testid="update-transition">
              <span className="font-mono text-faint">
                {build?.revision ? shortRevision(build.revision) : `Build ${build?.id.slice(0, 8) ?? "unknown"}`}
              </span>
              <ChevronRightIcon className="size-3 text-faint" />
              <span className="font-mono font-medium">
                {nextBuild.revision ? shortRevision(nextBuild.revision) : nextBuild.id.slice(0, 8)}
              </span>
              {builtWith(nextBuild) && <span className="text-muted-foreground">{builtWith(nextBuild)}</span>}
              {prepared?.changes && prepared.changes.count > 0 && (
                <span className="text-faint">
                  · {prepared.changes.count} {prepared.changes.count === 1 ? "change" : "changes"}
                </span>
              )}
              <span className="ml-auto text-faint">Signature verified</span>
            </div>
            {(prepared?.from || prepared?.took) && (
              <p className="text-label text-faint" data-testid="update-built-from">
                {`Built${prepared.took ? ` in ${minutes(prepared.took.ms)}` : ""}`}
                {prepared.from === "upstream"
                  ? ` from ${checkout?.kind === "checkout" ? checkout.upstream?.name ?? "the upstream" : "the upstream"} in a clean copy; your checkout wasn't touched`
                  : prepared.from === "checkout" ? " from your checkout as it is" : ""}
                .
              </p>
            )}
            {prepared?.changes && <ChangeList changes={prepared.changes} label="Changes in this update" />}
            <UncommittedFiles uncommitted={nextBuild.uncommitted} label="Uncommitted changes in this update" />
          </div>
        )}
        {unsure && <MeasuredPerformance performance={unsure} />}
        {published && release.status === "downloading" && (
          <div className="px-4 pb-4">
            <progress
              className="update-progress h-1.5 w-full"
              max={100}
              value={release.progress ?? 0}
              aria-label="Downloading update"
            />
            <p className="mt-2 text-label text-faint">
              Downloading {release.available} · {release.progress ?? 0}%
            </p>
          </div>
        )}
        {failed && (
          <div
            role="alert"
            className="mx-4 mb-4 flex flex-col gap-2 bg-negative/10 p-3 text-ui leading-relaxed text-negative"
          >
            {failure ? <FailureDetails failure={failure} /> : <p>{failed}</p>}
            {fix && (
              <code
                className="block bg-background/60 px-2.5 py-1.5 font-mono text-label break-all text-foreground select-all"
                data-testid="update-command"
              >
                {fix}
              </code>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          {unsure && (
            <Action
              tone="solid"
              size="md"
              disabled={busy || pending}
              onClick={() => void application.measureAgain()}
            >
              <RefreshCwIcon />
              Retry
            </Action>
          )}
          {ready && (
            <Action
              tone={unsure ? "tonal" : "solid"}
              size="md"
              disabled={busy || pending}
              onClick={() => void application.request("install")}
            >
              <DownloadIcon />
              {unsure
                ? lifecycle?.work.length ? "Install anyway when agents finish" : "Install anyway"
                : lifecycle?.work.length
                  ? "Install when agents finish"
                  : "Install update"}
            </Action>
          )}
          {local && !unsure && (building || ready || !nothingToBuild) && (
            <Action
              tone={ready ? "tonal" : "solid"}
              size="md"
              disabled={!installation.source || busy || building || pending}
              onClick={() => void application.build(ready ? undefined : text?.from ?? undefined)}
            >
              <RefreshCwIcon />
              {buildLabel}
            </Action>
          )}
          {alternative && (
            <Action
              tone="tonal"
              size="md"
              disabled={!installation?.source || busy || pending}
              onClick={() => void application.build(alternative.from)}
              data-testid="update-alternative"
            >
              {alternative.label}
            </Action>
          )}
          {local && installation.source && !building && !ready && (
            <Action
              tone="tonal"
              size="md"
              disabled={reading || pending}
              onClick={() => void application.checkSource(true)}
            >
              {reading ? "Checking…" : "Check again"}
            </Action>
          )}

          {published && (
            <Action
              tone={ready ? "tonal" : "solid"}
              size="md"
              disabled={
                release.status === "checking" ||
                release.status === "downloading" ||
                pending
              }
              onClick={() => void updates.check()}
            >
              <RefreshCwIcon />
              {release.status === "checking"
                ? "Checking…"
                : "Check for updates"}
            </Action>
          )}
          {published && release.status === "current" && (
            <span className="text-label text-faint">You're up to date.</span>
          )}
        </div>
      </div>}
      {!manual && release.notes && (
        <div>
          <h4 className="text-ui font-medium">What's new</h4>
          <pre className="mt-2 max-h-40 overflow-auto font-sans text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {release.notes}
          </pre>
        </div>
      )}
      {installation && !manual && (
        <div className="flex items-start gap-2 text-label leading-relaxed text-faint">
          <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" />
          <p>
            Preparing an update never stops agents. Installing replaces the host
            after active work finishes. You can cancel a waiting update at any
            time.
          </p>
        </div>
      )}
      <AboutMako />
    </div>
  )
}
