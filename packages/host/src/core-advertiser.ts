import { hostLog } from "./base/host-log.js"
import { Advertiser, ADVERTISE_EVERY_MS, linkAdvertisement } from "./base/advertiser.js"
import { deviceProbe, probeCapabilities, type SimulatorFacts } from "./base/capabilities.js"
import { setupStep } from "./contracts/simulator-setup.js"
import { CliReadings } from "./harnesses/index.js"
import { onMac } from "./base/platform.js"
import type { Control } from "./control/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { Conversations, FinCapacity } from "./conversations/index.js"
import type { Domain } from "./base/host-domains.js"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostJobs, JobDemand } from "./base/host-jobs.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { LateParts } from "./core-parts.js"
import type { Workspaces } from "./workspaces/index.js"

/** What saying this Mac's capabilities and room to the account's brokers reads of the core. */
interface AdvertiserParts {
  config: HostConfig
  fixtureDesk: boolean
  control: Domain<Control>
  secrets: HostSecretStore
  workspaces: Workspaces
  harnesses: Harnesses
  providerHost: ProviderHost
  late: LateParts
  finCapacity: FinCapacity
  opened: Conversations
  ownCapabilities: () => { capability: string; version?: string; attributes?: Record<string, string> }[]
  jobs: HostJobs
  atWork: JobDemand
}

/**
 * What this Mac can serve another place and its room, said to the account's brokers (`Advertiser`): only on a person's
 * own Mac, and only what they lend.
 */
export function advertiseThisMac({ config, fixtureDesk, control, secrets, workspaces, harnesses, providerHost, late, finCapacity, opened, ownCapabilities, jobs, atWork }: AdvertiserParts) {
  // What this Mac can serve another place (its OS, Xcode, simulators, emulators, GPU, CLIs) and its room, said to the
  // account's broker on its runtime link and to its own: on a change, as the link enrols, and hourly. Only what the
  // person lends is said, by the grants that stand here and at the account. A cloud machine and a fixture desk lend nothing.
  if (config.machineAgentFd === undefined && !fixtureDesk) {
    const simulatorFacts = async (): Promise<SimulatorFacts | undefined> => {
      // Only a Mac has Xcode and iOS simulators to say: elsewhere there are none, as control's own reading would find.
      if (!onMac()) return undefined
      const { simulators, simulatorSetup } = await control.load(localWords("what this Mac can serve"))
      const [listed, setup] = await Promise.all([simulators.list({ kind: "person" }), simulatorSetup.read()])
      if ("refused" in listed) return undefined
      const here = listed.hosts.find((host) => host.kind === "local")
      if (!here) return undefined
      const xcode = setupStep(setup, "xcode")?.xcode?.version
      return { ios: here.platforms.ios, simulators: listed.simulators.filter((simulator) => simulator.hostId === here.id), ...(xcode && { xcode }) }
    }
    const brokers = async () => {
      const saved = await secrets.borrowing()
      return [workspaces.worktrees?.borrowing.borrowing, saved].filter((broker) => broker !== undefined)
    }
    const clis = new CliReadings({ installed: () => harnesses.updates.snapshot(), processes: providerHost.discovery })
    const advertiser = new Advertiser({
      probe: () => probeCapabilities(deviceProbe(simulatorFacts, () => clis.read())),
      lending: async () => {
        const [here, account] = await Promise.all([
          brokers().then((found) => Promise.all(found.map((broker) => broker.grants()))),
          late.cloud?.borrow?.grants().catch(() => null),
        ])
        return [...here.flat(), ...(account ?? [])]
      },
      devices: async () => {
        const [found, account] = await Promise.all([brokers(), late.cloud?.deviceId().catch(() => undefined)])
        return [...found.map((broker) => broker.device), ...(account ? [account] : [])]
      },
      room: () => {
        const capacity = finCapacity.reading()
        return { slots: { used: opened.agents?.workingHere() ?? 0, of: capacity.atOnce }, load: capacity.why }
      },
      sinks: [
        (advertisement) => late.cloud?.advertise?.(linkAdvertisement(advertisement, ownCapabilities())) ?? false,
        async ({ capabilities, slots }) => {
          await Promise.all((await brokers()).map((broker) => broker.advertise(capabilities, slots)))
        },
      ],
      log: (message, fields) => hostLog("borrowing", message, fields),
    })
    late.advertiser = advertiser
    jobs.every(localWords("advertise what this Mac can serve"), ADVERTISE_EVERY_MS / 12, () => advertiser.probe(), { firstAfterMs: 10_000 })
    // Its room moves only while agents work here (its Fins' places, and the capacity the room watch reads then): looked
    // at every 15 s then, and once as work starts or ends. An idle Mac's room stands still and says nothing.
    jobs.every(localWords("advertise this Mac's room"), 15_000, () => advertiser.roomChanged(), { needs: [atWork] })
    atWork.onChange(() => advertiser.roomChanged())
    jobs.every(localWords("advertise what this Mac can serve, hourly"), ADVERTISE_EVERY_MS / 4, () => advertiser.due())
  }
}
