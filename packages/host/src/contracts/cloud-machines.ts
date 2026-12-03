import type { MachineTime, ThreadMachine } from "@mako/protocol/machine-time"

/**
 * A cloud Thread's machine as its controls show it (`mako:cloud-thread-machine`, `mako:cloud-keep-awake`): the cloud's
 * word on it, and its machine time over the week and the size it runs at, when the cloud keeps them.
 */
export type CloudThreadMachineView = ThreadMachine & { week?: { ms: number; since: string }; size?: MachineTime["size"] }

/**
 * The account's machine time as Settings › Usage shows it (`mako:cloud-machine-time`): the cloud's answer, each Thread
 * named as the account's list names it, and the conversation that opens it here when there's one.
 */
export type CloudMachineTimeView = Omit<MachineTime, "threads"> & {
  threads: Array<MachineTime["threads"][number] & { title?: string; conversationId?: string }>
}
