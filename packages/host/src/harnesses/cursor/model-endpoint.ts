import { resolve } from "node:path"
import { placed, sameFolder, text, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"
import { cursorRunsAs } from "./runs-as.js"
import { cursorSdkChildEntry } from "./sdk/child-entry.js"

/**
 * Whether `child` is the Cursor SDK's own child, however it's named: through a link or a relative path, Mako's from
 * another build (`dist`, `dist-electron`), or one inside an `@cursor/sdk` package.
 */
function sdksOwnChild(child: string, cwd: string | undefined): boolean {
  const real = sameFolder(resolve(cwd ?? process.cwd(), child))
  return real === sameFolder(cursorSdkChildEntry()) || cursorRunsAs.scripts?.test(real) === true || /[\\/]@cursor[\\/]sdk[\\/]/i.test(real)
}

/**
 * Cursor's model, as Mako runs it: the Cursor SDK in a child of its own, which sends a turn to Cursor's agent service
 * (`CURSOR_BACKEND_URL`, api2.cursor.sh by default). `CURSOR_SDK_CHILD` naming another child is a test's stand-in
 * for the whole SDK, which sends nothing.
 */
export const cursorModelEndpoint: ModelEndpoint = {
  via: "`CURSOR_BACKEND_URL`, the agent service the SDK's child sends a turn to, unless `CURSOR_SDK_CHILD` names a stand-in for the child (one that isn't the SDK's own, however named).",
  read(launch: SealedLaunch): ModelPlace {
    const child = text(launch.env.CURSOR_SDK_CHILD)
    if (child && !sdksOwnChild(child, launch.cwd)) return { at: `a stand-in for the SDK's child (${child})`, here: true }
    return placed(text(launch.env.CURSOR_BACKEND_URL) ?? "https://api2.cursor.sh")
  },
}
