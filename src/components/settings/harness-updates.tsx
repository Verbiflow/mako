import { useHarnessIdentity } from "@/lib/harness-label"
import { useState, type ReactNode } from "react"
import { Action } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import { harnessLabel } from "@/lib/harness-label"
import { runtimeRowView, runtimeSpeaks, type RuntimeRowView } from "@/lib/runtime-updates"
import { installPlanText } from "@/lib/harness-install"
import { installHarness } from "@/state/harness-install"
import { providers, useProviders } from "@/state/providers"
import { cn } from "@/lib/utils"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { toast } from "sonner"
import type { HarnessUpdateInfo } from "@mako/host/contracts/harness-updates"

/** An installation's update and reading it again, as its rows run them: the toasts say how an update ended. */
function useRuntimeActions(runtimeId: string, provider: string, info: HarnessUpdateInfo) {
  useHarnessIdentity()
  const [pending, setPending] = useState(false)
  const updating = useProviders((state) =>
    Object.values(state.runtimeUpdates ?? {}).some(
      (runtime) => runtime.phase === "updating"
    )
  )
  const view = runtimeRowView(info)
  const label = info.label ?? harnessLabel(provider)
  const runUpdate = async () => {
    setPending(true)
    try {
      const next = await providers.runRuntimeUpdate(runtimeId)
      const result = next.result
      if (!result || result.outcome === "failed")
        toast.error(`${label} was not updated`, {
          description: result?.message ?? "The updater did not finish.",
          duration: ACTION_TOAST_MS,
          action: { label: "Try again", onClick: () => void runUpdate() },
        })
      else if (result.outcome === "updated")
        toast.success(`${label} is now ${result.to ?? "updated"}`, {
          description: "The installation was updated and its models refreshed.",
        })
      else
        toast(`${label} is already ${result.to ?? next.installed ?? "current"}`)
    } catch (error) {
      toast.error(`${label} was not updated`, {
        description: error instanceof Error ? error.message : String(error),
        duration: ACTION_TOAST_MS,
        action: { label: "Try again", onClick: () => void runUpdate() },
      })
    } finally {
      setPending(false)
    }
  }
  // Versions are read only for executables that changed, so reading every one again costs one spawn here.
  const check = async () => {
    setPending(true)
    try {
      await providers.loadRuntimeUpdates(true)
    } finally {
      setPending(false)
    }
  }
  const act = () => void (view.action?.kind === "check" ? check() : runUpdate())
  return { view, label, pending, updating, act }
}

/** The words on an installation's one button: its update (to the version it brings), Retry after a failure, or reading it again. */
function actionWords(view: RuntimeRowView, info: HarnessUpdateInfo, pending: boolean, short: boolean): string {
  if (!view.action) return ""
  if (view.action.kind === "check") return view.action.label
  if (pending) return "Updating…"
  if (info.result?.outcome === "failed") return "Retry"
  if (view.action.label === "Check and update") return "Check and update"
  return !short && info.latest ? `Update to ${info.latest}` : "Update"
}

/**
 * A harness's version in its Settings header, quiet, with its one button when it has one (an update, or reading it
 * again): what the installation says beyond that is `RuntimeStatus`'s, under the header, and only when it asks for
 * something.
 */
export function RuntimeVersion({ runtimeId, provider, info, note, children }: { runtimeId: string; provider: string; info: HarnessUpdateInfo; note?: string; children?: ReactNode }) {
  const { view, label, pending, updating, act } = useRuntimeActions(runtimeId, provider, info)
  return (
    <>
      {view.version === undefined ? (
        <Skeleton className="h-2.5 w-14" />
      ) : (
        <span className="tabular text-label text-faint" aria-label={`${label} version`}>
          {view.version}
        </span>
      )}
      {note ? <span className="truncate text-label text-faint">· {note}</span> : null}
      <span className="min-w-0 flex-1" />
      {view.action ? null : children}
      {view.action ? (
        <Action
          size="xs"
          tone="tonal"
          disabled={pending || updating}
          title={view.detail}
          aria-label={`${view.action.label} ${label}`}
          onClick={act}
        >
          {actionWords(view, info, pending, false)}
        </Action>
      ) : null}
    </>
  )
}

/**
 * What an installation's reading says under its harness's header, when it says something the person acts on or waits
 * for: a version that couldn't be read, one Mako can't run, an update working or failed. A current version says
 * nothing here: its version in the header is all of it.
 */
export function RuntimeStatus({ info }: { info: HarnessUpdateInfo }) {
  if (!runtimeSpeaks(info)) return null
  const view = runtimeRowView(info)
  return (
    <div className="flex flex-col gap-1">
      <span
        role="status"
        className={cn(
          "text-label text-muted-foreground",
          view.tone === "negative" && "text-negative",
          view.tone === "caution" && "text-caution"
        )}
      >
        {view.busy ? <Shimmer text={view.detail} /> : view.detail}
      </span>
      {view.note ? <p role="status" className="text-label text-muted-foreground">{view.note}</p> : null}
    </div>
  )
}

/** Another installation of a harness, under its Details: its version, how it stands, and its one button. */
export function RuntimeRow({
  runtimeId,
  provider,
  info,
}: {
  runtimeId: string
  provider: string
  info: HarnessUpdateInfo
}) {
  const { view, label, pending, updating, act } = useRuntimeActions(runtimeId, provider, info)
  return (
    <div
      aria-label={info.label ?? `${label} installation`}
      aria-busy={pending || info.phase === "updating"}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {view.version === undefined ? (
          <Skeleton className="h-2.5 w-20" />
        ) : (
          <span className="tabular text-label text-faint">
            {info.installed ? `Version ${view.version}` : view.version}
          </span>
        )}
        <span aria-hidden="true" className="text-label text-faint">
          ·
        </span>
        <span
          role="status"
          className={cn(
            "min-w-0 flex-1 text-label text-faint",
            view.tone === "negative" && "text-negative",
            view.tone === "caution" && "text-caution",
            view.tone === "muted" && "text-muted-foreground"
          )}
        >
          {view.busy ? <Shimmer text={view.detail} /> : view.detail}
        </span>
        {view.action ? (
          <Action
            size="xs"
            tone="tonal"
            disabled={pending || updating}
            aria-label={`${view.action.label} ${label}`}
            onClick={act}
          >
            {actionWords(view, info, pending, true)}
          </Action>
        ) : null}
      </div>
      {view.note ? (
        <p role="status" className="mt-1 text-label text-muted-foreground">
          {view.note}
        </p>
      ) : null}
    </div>
  )
}

export function RemoveDownload({ provider, name, version }: { provider: string; name: string; version: string }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const remove = async () => {
    setBusy(true)
    setFailure(undefined)
    try {
      await providers.removeDownload(provider, version)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  if (!confirming) return (
    <Action size="xs" tone="ghost" className="self-start" onClick={() => setConfirming(true)}>
      Remove download…
    </Action>
  )
  return (
    <div className="space-y-2 text-label" role="group" aria-label={`Remove ${name} download`}>
      <p className="font-medium">Remove Mako’s copy of {name} {version} from this device?</p>
      <p className="text-muted-foreground">
        All Mako profiles here will need to reinstall it before starting or resuming a session.
        Your accounts, settings, Threads, sessions, own installations and other devices stay as they are.
      </p>
      {failure ? <p role="alert" className="text-negative">{failure}</p> : null}
      <div className="flex gap-2">
        <Action size="xs" disabled={busy} onClick={() => { setFailure(undefined); setConfirming(false) }}>Cancel</Action>
        <Action size="xs" tone="danger" disabled={busy} onClick={() => void remove()}>
          {busy ? "Removing…" : "Remove download"}
        </Action>
      </div>
    </div>
  )
}

/**
 * A missing runtime: the installer the host found on this machine and the version it puts in place, shown before
 * it runs. Progress and a failure come from the host's reading, so an install started from the harness picker or
 * the composer shows here too; the row's harness opens once it's in, to sign in.
 */
export function InstallRow({
  runtimeId,
  name,
  info,
  onInstalled,
}: {
  runtimeId: string
  name: string
  info: HarnessUpdateInfo
  onInstalled(): void
}) {
  const installWord = info.download === "removed" ? "Reinstall" : "Install"
  const installing = info.phase === "installing"
  const failed =
    info.result?.outcome === "failed" ? info.result.message : undefined
  const runInstall = async () => {
    const next = await installHarness(runtimeId)
    if (next.result?.outcome === "installed") onInstalled()
  }
  return (
    <div aria-label={`${name} installation`} aria-busy={installing}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          role="status"
          className="min-w-0 flex-1 text-label text-muted-foreground"
        >
          {installing ? (
            <Shimmer text={info.progress === undefined ? `Installing ${name}…` : `Installing ${name}… ${info.progress}%`} />
          ) : !info.install ? (
            `Mako can’t install ${name} here. Install it from its website, then refresh.`
          ) : info.installs ? (
            <>
              Installs <span className="tabular">{info.installs}</span>, the version Mako is tested with
            </>
          ) : (
            `Installs ${name}’s current version`
          )}
        </span>
        {info.install ? (
          <Action
            size="xs"
            tone="solid"
            disabled={installing}
            aria-label={`${installWord} ${name}`}
            onClick={() => void runInstall()}
          >
            {installing ? "Installing…" : failed ? "Retry" : installWord}
          </Action>
        ) : null}
      </div>
      {info.install ? (
        <p className="mt-1 text-label text-faint">
          {info.install.summary ? (
            info.install.summary
          ) : (
            <>
              Runs{" "}
              <code className="font-mono text-code break-all">
                {installPlanText(info.install)}
              </code>
            </>
          )}
        </p>
      ) : null}
      {failed && !installing ? (
        <p role="status" className="mt-1 text-label text-muted-foreground [overflow-wrap:anywhere]">
          The install didn&apos;t finish: {failed}
        </p>
      ) : null}
    </div>
  )
}

/** Where the installation is and what updates it: diagnostics, under a harness row's Details. */
export function InstallationDetails({ info }: { info: HarnessUpdateInfo }) {
  return (
    <div className="space-y-1 text-label text-faint">
      {info.managedBy === "Mako" ? (
        <p>
          Mako runs its own copy, which moves with Mako’s updates. Installs of your own stay as they are.
        </p>
      ) : info.managedBy ? (
        <p>
          This copy is included with {info.managedBy.replace(/\.app$/, "")}.
          Update that app to update this copy.
        </p>
      ) : null}
      {info.binary ? (
        <p className="font-mono text-code break-all">{info.binary}</p>
      ) : null}
      {info.channel && info.channel !== "app" && info.channel !== "managed" ? (
        <p>
          {info.channel === "self"
            ? "Updated by the CLI’s own installer"
            : info.channel === "manual"
              ? "Installed manually"
              : `Installed with ${info.channel}`}
        </p>
      ) : null}
      {info.latestError ? (
        <p className="break-words">{info.latestError}</p>
      ) : null}
    </div>
  )
}
