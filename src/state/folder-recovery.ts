import { folderName } from "@mako/host/contracts/folder-hold"
import { errorMessage } from "@mako/host/contracts/error-message"
import type { FolderRecovery } from "@mako/host/contracts/live-conversations"
import { getMako } from "@/lib/bridge"
import type { FolderWait } from "@/state/folder-hold"
import { store as sessionStore } from "@/state/session"

/*
 * The ways back from a Thread's missing folder, as its line above the composer and the phone's dock offer them. Read
 * with that line (`folderNotice`), once a Thread on screen has a message waiting for its folder.
 */

/** "1 message waits for it". */
export function waitWords(waiting: number): string {
  return `${waiting === 1 ? "1 message waits" : `${waiting} messages wait`} for it`
}

/** The one way back the host found for it: none for a disk, which brings it back by itself. */
export function folderPrimary(wait: FolderWait): "remake" | "choose" | undefined {
  return wait.hold.gone.kind === "worktree" ? "remake" : wait.hold.gone.kind === "moved" ? "choose" : undefined
}

/** Remake worktree: the host makes it again where it was, and sends what waited. */
export function remakeFolder(wait: FolderWait): void {
  run(wait, "remake", () => getMako().liveFolderRemake(wait.conversation))
}

/**
 * Choose folder: the folder chooser where this client has one, else its path asked for (a browser refuses the
 * chooser), then the host goes on there and sends what waited. For a worktree whose project moved, it's the project.
 */
export function chooseFolder(wait: FolderWait): void {
  run(wait, "choose", async () => {
    const gone = wait.hold.gone
    const missing = gone.kind === "moved" && gone.project ? gone.project : wait.hold.path
    // Null when the person closed the chooser. Undefined where there's none: a browser has no chooser for the folders
    // of the computer its Thread runs on.
    const picked = sessionStore.get().machine.chooseFolder ? await getMako().pickFolder(parentOf(missing)).then((folder) => folder ?? null, () => undefined) : undefined
    const folder = picked === undefined ? window.prompt(`Where is ${folderName(missing)} now? Its whole path on the computer this Thread runs on:`, parentOf(missing))?.trim() : picked
    return folder ? getMako().liveFolderChoose(wait.conversation, folder) : undefined
  })
}

function run(wait: FolderWait, kind: "remake" | "choose", work: () => Promise<FolderRecovery | undefined>): void {
  if (wait.busy) return
  wait.set({ busy: kind })
  void work().then(
    (outcome) => wait.set(outcome?.kind === "failed" ? { said: outcome.why } : {}),
    (error) => wait.set({ said: errorMessage({ error }) }),
  )
}

/** Where the chooser opens: the folder above the one that's gone, which is likely where it moved within. */
function parentOf(path: string): string {
  const cut = path.replace(/[\\/]+$/, "").search(/[\\/][^\\/]*$/)
  return cut > 0 ? path.slice(0, cut) : path
}
