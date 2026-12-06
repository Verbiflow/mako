import { localWords } from "@mako/protocol/computer-words"
import { machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { AccessTier } from "../contracts/access.js"
import type { AgentCaller } from "../contracts/agents.js"
import { AFTER_MACHINE, type MachineActInput, type MachineActResult, type MachineSetup } from "../contracts/machine-setups.js"
import type { DeviceWake, MachineSetups } from "../usage/index.js"
import { OnceByKey } from "./once-by-key.js"

export interface MachineToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  tier(conversationId: string): AccessTier | undefined
  /** This Mac's setups; undefined where machines aren't set up from (a cloud machine). */
  setups(): MachineSetups | undefined
  /** How long an add waits for its setup to reach the person's approval, be ready or stop, before saying it's under way. */
  settleMs?: number
  /** Waking the account's devices from here (`DeviceWake`); undefined where this host can't. */
  wake?: () => Pick<DeviceWake, "wakeAndWait"> | undefined
}

/**
 * An agent's or a shell's Add a machine and Remove, through the setup Settings › Devices runs (`MachineSetups`). On
 * full access it starts now; below it, a machine is the person's to add or take out, and the tool says where they do
 * it, in one field. Either way the machine joins only once the person approves its code on their account's page,
 * which neither this tool nor the agent can do.
 */
export class MachineTool {
  readonly #deps: MachineToolDeps
  readonly #once = new OnceByKey<MachineActResult>()

  constructor(deps: MachineToolDeps) {
    this.#deps = deps
  }

  async act(caller: AgentCaller, input: MachineActInput): Promise<MachineActResult> {
    // Waking a device asleep on any access, an Apex's on another device too, from any of the person's own hosts: it
    // turns a computer of the person's on and nothing more, which they'd do themselves to have the work go on.
    if (input.action === "wake") return this.#wake(input)
    const setups = this.#deps.setups()
    if (!setups) return { refused: "unavailable", why: "Machines are set up from the person's Mac, signed in to Mako; this host doesn't." }
    if (input.action === "read") return { outcome: "read", setups: setups.list().filter((each) => !input.ssh || each.ssh === input.ssh.trim()) }
    // Another device's Apex doesn't reach a machine through this Mac's SSH.
    if (caller.kind === "apex") return { refused: "no-thread", why: "Set a machine up from a Thread on the Mac that reaches it over SSH." }
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) return { refused: "no-thread", why: "No conversation here has that Session. Call it from a Thread's mako tools, or its shell, where MAKO_SESSION_ID names it." }
    const ssh = input.ssh?.trim()
    if (!ssh) return { refused: "no-ssh", why: localWords("Name the machine as this Mac reaches it over SSH: user@host, host, or a name from ~/.ssh/config.") }
    if (own && this.#deps.tier(own) !== "full") return { refused: "the-persons", why: AFTER_MACHINE.persons(ssh, input.action) }
    const key = `${caller.kind === "agent" ? caller.session : "person"}\0${input.clientKey}\0${input.action}\0${ssh}`
    return this.#once.run(key, () => this.run({ ...input, ssh }))
  }

  async #wake(input: MachineActInput): Promise<MachineActResult> {
    const device = input.device?.trim()
    if (!device) return { refused: "no-device", why: "Name the device to wake, as the account lists the person's devices." }
    const wake = this.#deps.wake?.()
    if (!wake) return { refused: "unavailable", why: "This host can't wake devices: it isn't a person's own Mac or machine signed in to Mako." }
    return this.#once.run(`wake\0${input.clientKey}\0${device}`, async () => {
      try {
        const waited = await wake.wakeAndWait(device)
        return waited.answered ? { outcome: "awake", device, by: waited.by } : { outcome: "not-awake", device, by: waited.by, why: waited.why, fix: waited.fix }
      } catch (error) {
        return { refused: "failed", why: error instanceof Error ? error.message : String(error) }
      }
    })
  }

  async run(input: MachineActInput & { ssh: string }): Promise<MachineActResult> {
    const setups = this.#deps.setups()
    if (!setups) return { refused: "unavailable", why: "Machines are set up from the person's Mac, signed in to Mako; this host doesn't." }
    if (input.action === "remove") {
      const removed = await setups.remove(input.ssh)
      if ("left" in removed) return { outcome: "removed", left: removed.left }
      return { refused: "failed", why: removed.fix.kind === "run" ? localWords(`${removed.message} ${removed.fix.why} On this Mac: ${removed.fix.line}`) : removed.message }
    }
    const started = setups.start({ ssh: input.ssh, ...(input.name && { name: input.name }), ...(input.harnesses && { harnesses: input.harnesses }) })
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), this.#deps.settleMs ?? 60_000)
    timer.unref?.()
    const settled = await setups.settled(started.id, stop.signal).finally(() => clearTimeout(timer))
    return answerOf(settled ?? started)
  }
}

/** A setup as the tool answers it. */
export function answerOf(setup: MachineSetup): MachineActResult {
  const { state } = setup
  if (state.step === "approve") return { outcome: "approve", setup, page: state.page, code: state.code, next: AFTER_MACHINE.approve }
  if (state.step === "ready") return { outcome: "ready", setup, place: `device:${state.device.name}` }
  if (state.step === "failed") return { outcome: "failed", setup, next: AFTER_MACHINE.failed }
  return { outcome: "under-way", setup, next: AFTER_MACHINE.underWay }
}

/** `mako:machines-act`. */
export function declareMachineToolMethods(methods: MethodTable, tool: () => Pick<MachineTool, "act"> | undefined): void {
  methods.handle("mako:machines-act", (caller: AgentCaller, input: MachineActInput) =>
    caller.kind === "person" && machineCall() ? { refused: "no-thread" as const, why: NOT_THE_PERSON } : (tool()?.act(caller, input) ?? { refused: "unavailable" as const, why: "This host can't set machines up." }))
}
