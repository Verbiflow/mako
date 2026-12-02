import { useHostConnection, useReconnectStage } from "@/state/host-connection"
import { Slot } from "@/extend/slot"
import { useSession } from "@/state/session"
import { HotIndicator } from "@/components/shell/hot-indicator"
import { updates, useUpdates } from "@/state/updates"
import { agentsWorking, keepAwake, keepAwakeWarning, useKeepAwake } from "@/state/keep-awake"
import { cn } from "@/lib/utils"
import { Spinner } from "@/components/ui/spinner"
import { IconAction } from "@/components/ui/kit"
import { useEffect } from "react"
import { ArrowUpCircleIcon, BatteryLowIcon, CoffeeIcon, PlugZapIcon, TriangleAlertIcon } from "lucide-react"
import { localWords } from "@mako/protocol/computer-words"

/**
 * What is wrong, in the titlebar's right cluster — and nothing else.
 *
 * It carried the project, the branch and the changed-file count too, which
 * repeated the workspace name already centred two inches away and put a
 * permanently-lit `70 changed` beside it. Git's own surface is Changes, which
 * shows the same count with the files under it; a second readout in the
 * chrome was clutter that never earned its width. What is left only appears
 * when it has something to say: a lost host, a downloaded update. Every piece
 * is a narrow-selector leaf, so a token stream never repaints this.
 */
export function TitleBarStatus() {
  return (
    <div className="mr-1 flex min-w-0 items-center gap-0.5 text-label text-faint empty:hidden">
      <ConnectionPill />
      <HotIndicator />
      <KeepAwakePill />
      <UpdatePill />
      <Slot name="titlebar.status" meta={undefined} />
    </div>
  )
}

function ConnectionPill() {
  const phase = useSession((state) => state.phase)
  const connected = useHostConnection((state) => state.kind === "connected")
  const stage = useReconnectStage()
  if (phase === "ready" && connected) return null
  // A window that's starting opens before its host answers (a cold host takes a second or two): that's
  // not something wrong, so it says so quietly, not as the lost host below.
  if (phase === "booting" && connected) return <span className="px-1.5">Connecting…</span>
  // The host's link lost: Mako reconnects and replays by itself, so the title bar says so quietly, with nothing to
  // press. Past `RECONNECT_QUIET_MS` the notice under the title bar says it instead, never both.
  if (!connected)
    return stage !== "quiet" ? null : (
      <span role="status" data-reconnecting="" className="flex items-center gap-1 px-1.5">
        <Spinner aria-hidden className="size-3" />
        Reconnecting…
      </span>
    )
  return (
    <button
      type="button"
      onClick={() => location.reload()}
      title="Reconnect the agent host"
      className="no-drag flex items-center gap-1 px-1.5 text-negative transition-colors duration-100 hover:bg-negative/10"
    >
      <PlugZapIcon className="size-3" />
      {phase === "booting" ? "Connecting" : "Agent disconnected"}
    </button>
  )
}

/**
 * A new version, once there is one. Silent until a download has finished —
 * "checking" and "up to date" are answers to a question nobody asked. The
 * install is a click, never automatic: a turn can be minutes long and hold
 * real edits, and relaunching underneath that is not an improvement.
 */
function UpdatePill() {
  const status = useUpdates((state) => state.status)
  const version = useUpdates((state) => state.available)
  if (status !== "ready") return null
  return (
    <button
      type="button"
      onClick={() => updates.install()}
      title={`Restart into ${version ?? "the new version"}`}
      className="no-drag flex items-center gap-1 px-1.5 text-foreground/80 transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
    >
      <ArrowUpCircleIcon className="size-3" />
      <span>Update ready</span>
    </button>
  )
}

/**
 * This Mac kept awake while its agents work, as one icon: a coffee cup with a dot in the positive hue while macOS
 * holds it, the count and what a closed lid does in its tooltip, since the rail already shows who works. Agents working
 * on a Mac that may sleep (a low battery, a hold that failed) is news: the icon says which in the caution hue, with a
 * caution dot, and its tooltip says it in words. Nothing while nothing works. Opens the setting.
 */
function KeepAwakePill() {
  const hold = useKeepAwake((store) => store.state?.hold)
  useEffect(() => {
    void keepAwake.load()
  }, [])
  // A first failure Mako tries again within the minute is no news yet: only one the retry didn't fix is said.
  if (!hold || hold.kind === "rest" || (hold.kind === "failed" && !hold.again)) return null
  const held = hold.kind === "idle" || hold.kind === "lid"
  const title = keepAwakeWarning(hold) ?? localWords(`Keeping this Mac awake: ${agentsWorking(hold.agents)}. ${hold.kind === "lid" ? "Mako asked macOS to stay awake with the lid closed, on power." : "Closing the lid still puts it to sleep."}`)
  const Icon = hold.kind === "low-battery" ? BatteryLowIcon : held ? CoffeeIcon : TriangleAlertIcon
  const name = hold.kind === "low-battery" ? `Battery ${hold.percent}%: may sleep` : held ? "Kept awake" : "Can't keep awake"
  return (
    <IconAction
      label={name}
      tip={title}
      dot={held ? "positive" : "caution"}
      data-keep-awake={hold.kind}
      className={cn(!held && "text-caution hover:not-disabled:bg-caution/10 hover:not-disabled:text-caution")}
      onClick={() => window.dispatchEvent(new CustomEvent("mako:settings", { detail: "transcript#keep-awake" }))}
    >
      <Icon />
    </IconAction>
  )
}
