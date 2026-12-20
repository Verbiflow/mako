import type { BuildWait } from "@mako/host/contracts/build-gate"
import { localWords } from "@mako/protocol/computer-words"

/** What a waiting build's row says after its command: what it waits for, and how many builds it waits behind. */
export function BuildWaitWords({ wait }: { wait: BuildWait }) {
  const at = new Date(wait.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return (
    <span
      className="shrink-0 whitespace-pre text-faint"
      data-build-wait
      title={localWords(`This Mac has no memory to spare for another build beside the ${wait.running} running. It starts when one ends, and by ${at} at the latest.`)}
    >
      {` · for a build slot · ${wait.running} running`}
    </span>
  )
}
