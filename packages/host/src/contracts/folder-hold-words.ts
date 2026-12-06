import { folderName, type FolderHold } from "./folder-hold.js"

/** The hold's one line: what's gone, then what brings it back. */
export interface FolderHoldWords {
  title: string
  detail: string
}

/** The hold's one line, said where it shows: above the composer, in the queue, on the phone's dock. */
export function folderHoldWords(hold: FolderHold): FolderHoldWords {
  const gone = hold.gone
  switch (gone.kind) {
    case "volume":
      return { title: `${folderName(gone.volume)} isn't connected`, detail: `This Thread's folder is on it. Connect it and Mako sends what waits.` }
    case "worktree":
      return { title: "Mako couldn't remake this Thread's worktree", detail: gone.why }
    case "moved":
      return gone.project
        ? { title: `${folderName(gone.project)} moved`, detail: `This Thread's worktree was made from ${gone.project}, which isn't there now. Choose where the project is, and Mako makes the worktree again from it.` }
        : { title: `${folderName(hold.path)} is gone`, detail: `${hold.path} was moved, renamed or deleted. Choose where it is now, and Mako sends what waits there.` }
  }
}
