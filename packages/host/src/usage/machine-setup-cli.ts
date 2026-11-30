import { parseArgs } from "node:util"
import { cloudUrl } from "../base/build-identity.js"
import { errorMessage } from "../base/error-message.js"
import { processHostEnvironment } from "../base/host-environment.js"
import { hostBuildCheckout, machineSetupCache, MachineSetups, type MachineSetup } from "./machine-setup.js"

/**
 * `mako-host machine add <ssh>` and `remove <ssh>`: the setup Settings › Devices and the agents' `machine` tool run
 * (`machine-setup.ts`), from a terminal, with this checkout's own build. It says each step, and the page and code the
 * person approves on.
 */
const USAGE = `Usage:
  mako-host machine add <user@host> [--name <name>] [--harness <harness>]... [--cloud <url>] [--json]
  mako-host machine remove <user@host>

add installs Mako's host on a Linux machine you can ssh to with a key, as this checkout builds it, and joins it to
your account: approve the code it shows on the page it names. Running it again updates the machine's host. remove
signs the machine out, removes it from your account and takes Mako off it; its data (~/.mako) stays.`

export async function machineCommand(args: string[]): Promise<number> {
  let parsed: { values: { name?: string; harness?: string[]; cloud?: string; json?: boolean; help?: boolean }; positionals: string[] }
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { name: { type: "string" }, harness: { type: "string", multiple: true }, cloud: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean" } },
    })
  } catch (error) {
    console.error(`mako-host machine: ${errorMessage({ error })}\n${USAGE}`)
    return 64
  }
  const { values, positionals } = parsed
  const [verb, ssh, ...rest] = positionals
  if (values.help || !ssh || rest.length || (verb !== "add" && verb !== "remove")) {
    ;(values.help ? console.log : console.error)(USAGE)
    return values.help ? 0 : 64
  }
  const environment = processHostEnvironment()
  const cloud = values.cloud ?? (process.env.MAKO_CLOUD_URL || cloudUrl(environment))
  const json = values.json === true
  let last = ""
  const say = (setup: MachineSetup) => {
    const line = json ? JSON.stringify(setup) : words(setup)
    if (line && line !== last) console.log(line)
    last = line
  }
  const setups = new MachineSetups({ buildRoot: () => hostBuildCheckout(environment.dataRoot), cloud: () => cloud, cacheRoot: machineSetupCache(environment.dataRoot), changed: say })
  if (verb === "remove") {
    const removed = await setups.remove(ssh)
    if ("left" in removed) {
      console.log(removed.left ? `Removed: ${ssh} left your account, and Mako is off it.` : `Mako is off ${ssh}; it wasn't joined to an account.`)
      return 0
    }
    console.error(`${removed.message}${removed.fix.kind === "run" ? `\n${removed.fix.why}\n  ${removed.fix.line}` : ""}`)
    return 1
  }
  const started = setups.start({ ssh, ...(values.name && { name: values.name }), harnesses: values.harness ?? [] })
  say(started)
  for (;;) {
    const setup = await setups.settled(started.id)
    if (!setup) return 1
    if (setup.state.step === "ready") return 0
    if (setup.state.step === "failed") return 1
    // Approving: wait on, until it's ready or stops.
    await new Promise((done) => setTimeout(done, 500))
  }
}

function words(setup: MachineSetup): string {
  const { state } = setup
  switch (state.step) {
    case "reach":
      return `Reaching ${setup.ssh}…`
    case "send":
      return `Sending Mako's host to ${setup.machine?.host ?? setup.ssh} (${setup.machine?.arch ?? "Linux"})…`
    case "install":
      return "Installing it there…"
    case "approve":
      return `\nApprove this machine on your account's page, signed in:\n\n  ${state.page}\n\nThe code there should be ${state.code}.\n`
    case "start":
      return "Starting its host…"
    case "agents":
      return `Installing ${state.harness} there…`
    case "ready":
      return `Ready: ${state.device.name} ${state.already ? "is in" : "joined"} your account, its host running as ${state.service === "systemd" ? "a systemd user service" : "a process"}${state.linger ? "" : " until the machine restarts or its user logs out"}.${state.agents.length ? ` Agents: ${state.agents.map((each) => `${each.harness} ${each.outcome}`).join(", ")}.` : ""}`
    case "failed":
      return `${state.message}${state.fix.kind === "run" ? `\n${state.fix.why}\n  ${state.fix.line}` : "\nRun it again to go on from where it stopped."}`
  }
}
