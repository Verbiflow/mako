import type { spendWatch } from "./usage/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { recountsWork } from "./conversations/index.js"
import type { CoreShell, LateParts, WebHost } from "./core-parts.js"

/** What every event the core raises reaches, besides the windows. */
interface EventFanOutParts {
  shell: CoreShell
  web: () => WebHost | undefined
  spent: ReturnType<typeof spendWatch>
  late: LateParts
}

/**
 * The core's event fan-out (`emit`): each event the host raises goes to the windows, and to every part that follows
 * one kind of it (usage spent, live batches, Git heads, the account), in one place so none is missed.
 */
export function eventFanOut({ shell, web, spent, late }: EventFanOutParts): (event: HostEvent, client?: string) => void {
  const emit = (event: HostEvent, client?: string): void => {
    if (shell.closing()) return
    // What waits for a conversation's next batch is this machine's windows' alone: no other device, no outlet, no
    // reader of the batches hears it, and the batch that follows says the same to all of them.
    if (event.type === "live-ahead") {
      web()?.windowEvent(event)
      return
    }
    const limits = spent(event)
    if (limits) emit(limits)
    if (event.type === "account-usage-spent") late.usageDigest?.spent()
    if (event.type === "workspace-moves") {
      late.conversations?.live.workspaceSettled()
      late.conversations?.agents?.moveSettled()
    }
    // A row's change can move only its own session's file: only conversations bound to it look again.
    if (event.type === "threads") late.conversations?.live.discoverNativePaths()
    else if (event.type === "thread-ref") late.conversations?.live.discoverNativePaths({ harness: event.ref.harness, nativeId: event.ref.nativeId })
    if (event.type === "thread-run" && event.run.status !== "running") late.conversations?.native.ready(event.run.path)
    // Git status is recomputed after every turn and on focus, which is exactly
    // when HEAD could have moved — so the commit trigger rides on it rather than
    // running a watcher of its own.
    // Selecting a child repository is not a commit in the parent workspace.
    if (event.type === "git" && !event.git.repositories?.length && event.git.head) void late.automations?.noticeHead(event.git.cwd, event.git.head)
    // Turns, tool calls and background work starting and ending: who was running when a file changed.
    if (event.type === "live-batch") {
      late.attribution?.live(event.batch)
      // On a cloud machine, the same reading says when to save the Thread.
      late.machineTracker?.observe(event.batch)
    }
    // A conversation another device watches goes to it as it changes (`SessionPublisher`), and its row, a Session
    // archived here or a Thread renamed here changes what every device lists.
    if (event.type === "thread-marks") void late.done?.heard(event.marks)
    late.sessions?.own(event)
    late.threadIndex?.heard(event)
    // A batch of a public API run's tree here goes into the run's log in the account, as a cloud run's machine's does.
    late.runLogs?.own(event)
    // The account and the agents' sign-ins say each change here; turning the cloud on reads them again then.
    if (event.type === "cloud-account") late.projectSync?.refresh()
    if (event.type === "cloud-account" || event.type === "cloud-sign-ins") {
      void late.turnOn?.changed()
      late.uploadsLook?.()
    }
    if (recountsWork(event)) {
      late.keepAwake?.changed()
      // A batch says its own conversation's work, which its flush has counted; a sign-out can change any of them.
      late.recountWork?.(event.type !== "live-batch")
    }
    web()?.event(event, client)
  }
  return emit
}
