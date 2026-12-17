import { PROJECT_PATH_TOO_LONG, PROJECT_SPACE_NEEDED } from "../contracts/synced-project.js"
import { onWindows } from "./platform.js"

// clone's own --config takes effect before checkout and stays in this repository for later worktrees.
export const projectClone = ["clone", "--quiet", ...onWindows() ? ["--config=core.longpaths=true"] : []]

/** These local failures cannot be helped by another credential. Never forward Git's stderr. */
export function checkoutFailure(message: string): string | undefined {
  if (message === PROJECT_PATH_TOO_LONG || /ENAMETOOLONG|file ?name too long|file name or extension is too long/i.test(message))
    return PROJECT_PATH_TOO_LONG
  if (message === PROJECT_SPACE_NEEDED || /ENOSPC|EDQUOT|no space left|disk quota exceeded|not enough space on the disk/i.test(message))
    return PROJECT_SPACE_NEEDED
}
