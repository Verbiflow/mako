import { placed, text, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"
import { cursorSdkChildEntry } from "./sdk/client.js"

/**
 * Cursor's model, as Mako runs it: the Cursor SDK in a child of its own, which sends a turn to Cursor's agent service
 * (`CURSOR_BACKEND_URL`, api2.cursor.sh by default). `CURSOR_SDK_CHILD` naming another child is a test's stand-in
 * for the whole SDK, which sends nothing.
 */
export const cursorModelEndpoint: ModelEndpoint = {
  via: "`CURSOR_BACKEND_URL`, the agent service the SDK's child sends a turn to, unless `CURSOR_SDK_CHILD` names a stand-in for the child.",
  read(launch: SealedLaunch): ModelPlace {
    const child = text(launch.env.CURSOR_SDK_CHILD)
    if (child && child !== cursorSdkChildEntry()) return { at: `a stand-in for the SDK's child (${child})`, here: true }
    return placed(text(launch.env.CURSOR_BACKEND_URL) ?? "https://api2.cursor.sh")
  },
}
