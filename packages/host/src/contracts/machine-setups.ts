import { localWords } from "@mako/protocol/computer-words"

/**
 * Setting up a Linux machine of the person's own as a device of their account, from this Mac over SSH
 * (`usage/machine-setup.ts`): what Settings › Devices shows and the agents' `machine` tool answers, one fact for both
 * (`mako:machine-setups`, and the `machine-setup` event as one changes).
 */

/** Where a setup is: each step in order, `approve` while the machine's code waits for the person. */
export type MachineSetupStep = "reach" | "send" | "install" | "approve" | "start" | "agents"

/** Why a setup stopped, each with the one thing that fixes it (`MachineSetupFix`). */
export type MachineSetupProblem =
  | "target"
  | "ssh-key"
  | "ssh-host-key"
  | "unreachable"
  | "unsupported"
  | "no-build"
  | "no-cloud"
  | "install"
  | "join"
  | "start"
  | "stopped"

/**
 * What fixes a stopped setup: `retry`, the same setup again (what was installed stays, so it goes on where it stopped);
 * `run`, a line for the person to run in this Mac's Terminal first (adding this Mac's key there), then retry.
 */
export type MachineSetupFix = { kind: "retry" } | { kind: "run"; line: string; why: string }

/** How a setup's build reached the machine's running host (`MachineSetupState`'s `ready`). */
export type MachineSetupUpdate = "restarted" | "once-idle" | "current"

export type MachineSetupState =
  | { step: "reach" | "send" | "install" | "start" }
  | { step: "approve"; code: string; page: string; expiresAt: string }
  | { step: "agents"; harness: string }
  | {
      step: "ready"
      device: { id: string; name: string }
      /** It was a device of the account before this setup. */
      already: boolean
      service: "systemd" | "process"
      /** The host starts again by itself when the machine restarts, and runs while nobody is logged in there. */
      linger: boolean
      agents: { harness: string; outcome: string }[]
      /**
       * What became of this Mac's build there: `restarted`, its host started on it (none was running); `once-idle`, laid
       * out beside the running host, which moves to it once no turn runs there; `current`, it was already running it.
       * Absent from a machine whose script said nothing of it.
       */
      update?: MachineSetupUpdate
    }
  | { step: "failed"; at: MachineSetupStep; problem: MachineSetupProblem; message: string; fix: MachineSetupFix }

export interface MachineSetup {
  id: string
  /** How this Mac reaches it, as the person wrote it: `user@host`, `host`, `user@host:port` or an SSH config name. */
  ssh: string
  name?: string
  /** What the machine said of itself once reached. */
  machine?: { os: string; arch: string; host: string; user: string }
  startedAt: number
  state: MachineSetupState
  /** Set up again by itself as this Mac's build changed (`DeviceFollow`): its approval page isn't opened unasked. */
  auto?: true
}

export interface MachineSetupInput {
  ssh: string
  /** The device's name in the account; the machine's hostname when left out. */
  name?: string
  /** Harnesses to install there; the ones installed on this Mac when left out. */
  harnesses?: readonly string[]
}

/** Settings' calls on this Mac's setups, through the bridge's one member. */
export interface MachineSetupCall {
  (call: "setups"): Promise<MachineSetup[]>
  (call: "setup-start", input: MachineSetupInput): Promise<MachineSetup>
  (call: "setup-stop", id: string): Promise<MachineSetup | null>
  /** The devices this Mac set up over SSH. */
  (call: "setup-known"): Promise<string[]>
  /** One of them set up again from this Mac's build; null for a device this Mac didn't set up. */
  (call: "setup-again", device: string, name?: string): Promise<MachineSetup | null>
}

/** A setup still going by itself: not waiting on the person, not ready, not stopped. */
export function machineSetupWorking(setup: MachineSetup): boolean {
  return setup.state.step !== "approve" && setup.state.step !== "ready" && setup.state.step !== "failed"
}

/** The steps as the person reads them, in order, `approve` theirs. */
export const MACHINE_SETUP_STEPS: readonly { step: Exclude<MachineSetupStep, "agents">; words: string }[] = [
  { step: "reach", words: "Reach it over SSH" },
  { step: "send", words: "Send Mako's host" },
  { step: "install", words: "Install it there" },
  { step: "approve", words: "Approve it on your account" },
  { step: "start", words: "Start it" },
]

/** What a setup's line says now, in a few words. */
export function machineSetupLine(setup: MachineSetup): string {
  const { state } = setup
  const where = setup.name ?? setup.machine?.host ?? setup.ssh
  switch (state.step) {
    case "reach":
      return `Reaching ${setup.ssh}`
    case "send":
      return `Sending Mako's host to ${where}`
    case "install":
      return `Installing Mako's host on ${where}`
    case "approve":
      return `Approve ${where} with the code ${state.code}`
    case "start":
      return `Starting Mako's host on ${where}`
    case "agents":
      return `Installing ${state.harness} on ${where}`
    case "ready":
      return `${state.device.name} is ready`
    case "failed":
      return state.message
  }
}

/** The agents' `machine` tool (`mako:machines-act`). */
export interface MachineActInput {
  action: "read" | "add" | "remove" | "wake"
  /** wake: the device, by its name as the account lists it. */
  device?: string
  ssh?: string
  name?: string
  harnesses?: string[]
  /** The person's own call only (a shell outside any Thread). An agent acts as its Thread. */
  conversation?: string
  clientKey: string
}

export type MachineActResult =
  | { outcome: "read"; setups: MachineSetup[] }
  /** It's waiting for the person to approve the code on the page; say both to them. */
  | { outcome: "approve"; setup: MachineSetup; page: string; code: string; next: string }
  | { outcome: "ready"; setup: MachineSetup; place: string }
  | { outcome: "under-way"; setup: MachineSetup; next: string }
  | { outcome: "failed"; setup: MachineSetup; next: string }
  | { outcome: "removed"; left: boolean }
  /** wake: the device answered, from `by`'s packet; or it didn't, with why and the one fix, done on it next time it's awake. */
  | { outcome: "awake"; device: string; by: string }
  | { outcome: "not-awake"; device: string; by: string; why: string; fix: string }
  | { refused: "unavailable" | "no-thread" | "no-ssh" | "no-device" | "failed" | "cloud-machine" | "the-persons"; why: string }

/** What an agent does after each answer. */
export const AFTER_MACHINE = {
  approve: "Tell the person the page and the code: they approve it there, signed in to their account. Then call read with the same ssh until it's ready; don't approve it yourself.",
  underWay: "It goes on by itself (an install takes a few minutes). Call read with the same ssh to see it.",
  failed: localWords("Say what stopped it and its fix: a line for the person to run on this Mac, or add again, which goes on from where it stopped."),
  /** Below full access a machine is the person's to add or take out, in one field: said to them as they'll find it. */
  persons: (ssh: string, action: "add" | "remove") =>
    action === "add"
      ? `On this access, setting up a machine is the person's: ask them to open Settings › Devices › Add a machine and press Set up with ${ssh} (Over SSH). Their approval of its code is still asked after.`
      : `On this access, removing a machine is the person's: ask them to press Remove beside it in Settings › Devices.`,
} as const
