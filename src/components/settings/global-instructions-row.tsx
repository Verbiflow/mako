import { useEffect } from "react"
import type { GlobalInstructionStays } from "@mako/host/contracts/cloud-global-instructions"
import { SettingRow, Toggle } from "@/components/ui/kit"
import { decideGlobalInstructions, readGlobalInstructions, useGlobalInstructions } from "@/state/global-instructions"

const STAYS = {
  secret: "looks like it holds a secret",
  "too-large": "too large",
  link: "a link",
  unreadable: "couldn't be read",
  "too-many": "past the most that go",
} as const satisfies Record<GlobalInstructionStays, string>

/**
 * Settings › Rules & skills: whether the person's own instruction files (each agent's for every project, `~/.claude/CLAUDE.md`
 * and the like) go to cloud machines. Off until they turn it on; the row names what would go and what stays.
 */
export function GlobalInstructionsRow() {
  const view = useGlobalInstructions((state) => state.view)
  const busy = useGlobalInstructions((state) => state.busy)
  const failed = useGlobalInstructions((state) => state.failed)
  useEffect(() => void readGlobalInstructions(), [])
  if (!view) return null
  const on = view.decision === "allowed"
  const files = view.files.map((file) => `~/${file.path}`)
  const going = files.length ? `${on ? "Goes" : "Would go"}: ${files.join(", ")}.` : "You have none now."
  const staying = view.staying.length ? ` Stays here: ${view.staying.map((file) => `~/${file.path} (${STAYS[file.why]})`).join(", ")}.` : ""
  const kept = view.account?.kept
  const account = view.account?.removing
    ? " Removing them from your account."
    : kept
      ? ` Your account keeps ${kept.files === 1 ? "1 file" : `${kept.files} files`} for Threads started in the cloud.`
      : ""
  return (
    <div data-global-instructions={view.decision}>
      <SettingRow
        title="Your instruction files in the cloud"
        warning={failed}
        description={`Each agent's own files for every project, like ~/.claude/CLAUDE.md, on every cloud machine of yours: kept in your account, sealed, while this is on, and removed from it when it's off. ${going}${staying}${account}`}
      >
        <Toggle label="Copy your instruction files to cloud machines" on={on} disabled={busy} onChange={() => void decideGlobalInstructions(!on)} />
      </SettingRow>
    </div>
  )
}
