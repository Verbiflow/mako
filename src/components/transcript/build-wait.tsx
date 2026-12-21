import type { BuildWait } from "@mako/host/contracts/build-gate"
import { localWords } from "@mako/protocol/computer-words"

/** What a waiting command's row says after it: a build's slot and how many builds it waits behind, or memory. */
export function BuildWaitWords({ wait }: { wait: BuildWait }) {
  const at = new Date(wait.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const why = wait.memory
    ? localWords(`This Mac is out of memory, and what agents run holds much of it. This starts when some frees. If none has by ${at}, it doesn't run, and the agent is told why.`)
    : localWords(`This Mac has no memory to spare for another build beside the ${wait.running} running. It starts when one ends, and by ${at} at the latest.`)
  return (
    <span
      className="shrink-0 whitespace-pre text-faint"
      data-build-wait
      title={why}
    >
      {wait.memory ? " · until memory frees" : ` · for a build slot · ${wait.running} running`}
    </span>
  )
}
