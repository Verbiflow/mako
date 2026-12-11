import { useUpdates } from "@/state/updates"
import { application, useApplication } from "@/state/application"
import { shortRevision } from "@mako/host/contracts/update-source-text"
import { ArrowUpCircleIcon } from "lucide-react"
import { openSettings } from "@/lib/open-settings"

/**
 * Restart to update, while an update is ready: a release the desktop downloaded, or a build of the checkout's, the
 * person's or Mako's own (`installation.local`). Silent until then: "checking" and "up to date" answer a question
 * nobody asked. It never expires: a ready build stays ready across a host restart (`LocalUpdates` keeps it), and
 * pressing it asks the same as Install in Settings, so with agents working the sheet offers to wait for them. Mako's own
 * build installs by itself once agents are quiet or at a safe point (`local-auto-updates.ts`); this is for now.
 */
export function UpdatePill() {
  const status = useUpdates((state) => state.status)
  const version = useUpdates((state) => state.available)
  const local = useApplication((state) => state.installation?.local)
  const ready = local?.kind === "ready" ? local : null
  if (status !== "ready" && !ready) return null
  const into = ready ? (ready.build.revision ? shortRevision(ready.build.revision) : "the new build") : version ?? "the new version"
  // A build the Mac was too busy to measure installs from Updates, where what was measured is shown.
  const unsure = Boolean(ready?.performance)
  return (
    <button
      type="button"
      data-testid="restart-to-update"
      onClick={() => (unsure ? openSettings("updates") : void application.request("install"))}
      title={unsure ? `${into} is built; its performance wasn't measured. Open Updates to install it.` : `Restart into ${into}. With agents working, you choose whether to wait for them.`}
      className="no-drag flex items-center gap-1 px-1.5 text-foreground/80 transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
    >
      <ArrowUpCircleIcon className="size-3" />
      <span>Restart to update</span>
    </button>
  )
}
