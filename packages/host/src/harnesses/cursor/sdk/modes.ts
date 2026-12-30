import type { LiveSessionMode } from "../../../contracts/providers-acp.js"

/**
 * The one mode a Cursor SDK session runs under: Agent, on the full tier.
 *
 * SDK 1.7.0 offers onToolApproval for selected operations. Installing it changes the runtime's
 * approval mode and it cannot see every call. Mako keeps the existing Agent permissions and
 * the workspace's hooks. Task exclusion applies at open, and the shell guard routes commands.
 * Plan remains the SDK's per-send conversation mode.
 *
 * The id is not `agent` on purpose: Cursor's old ACP transport advertised a
 * mode with that id, and an id this ladder does not know falls back to the
 * one mode there is, so nothing saved under the old ids is refused.
 */
const CURSOR_SDK_MODE_IDS = ["full-access"] as const
type CursorSdkModeId = (typeof CURSOR_SDK_MODE_IDS)[number]

export const CURSOR_SDK_DEFAULT_MODE: CursorSdkModeId = "full-access"

export const CURSOR_SDK_MODES: readonly LiveSessionMode[] = [
  {
    id: "full-access",
    name: "Agent",
    access: "full",
    enforcement: "provider",
    description: "Every tool runs without approval; the SDK has no prompt to ask through.",
  },
]

export function isCursorSdkModeId(value: string): value is CursorSdkModeId {
  return CURSOR_SDK_MODE_IDS.some((id) => id === value)
}
