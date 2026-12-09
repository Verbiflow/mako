import { CloudIcon } from "lucide-react"
import { localWords } from "@mako/protocol/computer-words"
import type { ComposerNotice } from "@/extend/notices"

/**
 * The words of the cloud checkpoints' notices (`checkpoints-notice.tsx`), a piece of their own: most windows never say
 * either, so they load when one is due.
 */

/** A Thread an unpushed commit's secret keeps out of cloud checkpoints, with the project's switch. */
export function heldNotice(path: string, turnOff: () => void): ComposerNotice {
  return {
    id: "checkpoints",
    tone: "caution",
    icon: <CloudIcon />,
    title: `No cloud checkpoint: an unpushed commit holds ${path}`,
    description: "remove it from the commit, or turn checkpoints off for this project",
    detail: <p>{`An unpushed commit holds ${path}, which looks like a secret, so this Thread keeps no cloud checkpoint: a commit goes whole or not at all. Remove the file from the commit, or turn cloud checkpoints off for this project.`}</p>,
    actions: [{ label: "Turn off for this project", onClick: turnOff }],
    data: { "data-checkpoints-notice": "held" },
  }
}

/** This Mac's first cloud checkpoint kept: what it is, said once, with Keep on and Turn off. */
export function firstNotice(keep: () => void, off: () => void): ComposerNotice {
  return {
    id: "checkpoints",
    tone: "info",
    icon: <CloudIcon />,
    title: "Mako keeps a sealed cloud copy of unpushed work",
    description: "secrets, ignored and large files stay here",
    detail: <p>{localWords("So a Thread can continue if this Mac is off, Mako keeps a sealed copy of each Thread's unpushed work in your account. Ignored files, secrets, dependency and build folders, and files over 8 MB stay here. Settings › Devices & sync › Handing off lists what's kept.")}</p>,
    actions: [
      { label: "Keep on", primary: true, onClick: keep },
      { label: "Turn off", onClick: off },
    ],
    data: { "data-checkpoints-notice": "first" },
  }
}
