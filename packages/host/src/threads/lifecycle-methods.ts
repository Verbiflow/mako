import { personalDevice } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { ThreadArchives } from "./archives.js"
import type { ThreadLifecycle } from "./lifecycle.js"
import type { ArchiveCommand, StopTarget, ThreadTarget } from "../contracts/thread-lifecycle.js"
import type { HostEvent } from "../contracts/host-events-boot.js"

export function declareThreadLifecycleMethods(methods: MethodTable, lifecycle: ThreadLifecycle, archives: ThreadArchives, emit: (event: HostEvent) => void, proof: (conversation: string) => string | undefined) {
  methods.handle("mako:thread-archives", () => archives.snapshot())
  methods.handle("mako:thread-controls", (target: ThreadTarget) => {
    const controls = lifecycle.controls(target)
    if (target.kind !== "live" || !personalDevice() || controls.archived || controls.archiveBlocked || controls.external || controls.stop) return controls
    const doneProof = proof(target.id)
    return doneProof ? { ...controls, doneProof } : controls
  })
  methods.handle("mako:thread-archive", (command: ArchiveCommand) => {
    const snapshot = lifecycle.archive(command)
    emit({ type: "thread-archives", snapshot })
    return snapshot
  })
  methods.handle("mako:thread-stop", (target: StopTarget) => lifecycle.stop(target))
}
