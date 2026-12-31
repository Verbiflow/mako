import { CloudFinLocationSchema, machineCloudFinsPath } from "@mako/protocol/cloud-fins"
import { AccountApexesAnswerSchema, ApexCloudFinCallSchema, ApexFinCallAnswerSchema, ApexFinCallSchema, apexFinCallDigest, machineApexesPath, machineCloudFinCallPath, machineFinCallPath, machineTreeEdgesPath, type ApexFinCallAnswer } from "@mako/protocol/apex-cloud"
import { LandLeaseAnswerSchema, machineLandLeasePath } from "@mako/protocol/land-lease"
import type { LandAccount } from "../git/index.js"
import { TreeEdgeAnswerSchema, type TreeEdgeAnswer } from "@mako/protocol/tree-notices"
import type { Json } from "@mako/protocol"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"
import { hostStopping, untilStopped } from "../base/host-stopping.js"
import { OwnerUnavailableError, RuntimeDisconnectedError, ThreadFencedError } from "../contracts/host-connection.js"
import type { PlaceLink, TreeAccount } from "./agent-places.js"
import type { AccountApex } from "./apex-mail.js"
import { accountNotices, type NoticeLink } from "./notice-post.js"
import type { CarriedAuth } from "@mako/protocol/device-trust"

/** What signs a cloud machine's calls to the person's devices (control's `MachineRunner`), as this domain needs it. */
export type RunnerSigner = { authorize(device: string, call: { action: string; digest: string }): Promise<CarriedAuth | undefined> }

/**
 * A cloud machine's host as an Apex's place (`@mako/protocol/apex-cloud`, link version 37): a machine has no device's
 * sign-in, so on its own credential it reads the account's Apexes (`MachinePeers`), has the account relay its Apex's
 * operations on the Fins it placed on devices (`machinePlaceLink`), ends and keeps their records (`machineTree`), and
 * takes its turn at a base (`machineLand`). An account with no path for one (404) is one from before: the machine does
 * what it did before, and nothing more is asked of it.
 */

/** How long one call waits for the account, which answers at once, a relayed call once the Fin's host has. */
const CALL_MS = 60_000

/** What a call to the account came to: its answer's status and text, or why there was none. */
type Called = { status: number; text: string } | { failed: string }

export async function callAccount(link: () => NoticeLink | null, path: (machine: string) => string, method: "GET" | "POST", body: string | undefined, fetching: typeof fetch): Promise<Called> {
  const linked = link()
  if (!linked) return { failed: "this machine isn't linked to Mako's cloud yet" }
  const lifetime = hostStopping()?.signal
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(CALL_MS), ...(lifetime ? [lifetime] : [])])
  try {
    const url = new URL(path(linked.machine), linked.gatewayUrl)
    const headers = { authorization: `Bearer ${linked.credential}`, ...(body !== undefined && { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }) }
    const response = await untilStopped(fetching(url, { method, headers, ...(body !== undefined && { body }), signal }), signal)
    return { status: response.status, text: await untilStopped(response.text(), signal) }
  } catch (error) {
    // The failure's own words, which name the network or the deadline and never what was sent.
    return { failed: errorMessage({ error }) }
  } finally {
    controller.abort()
  }
}

/** The account's answer read by `schema`; undefined when it isn't JSON or isn't that. */
export function readAnswer<Answer>(schema: z.ZodType<Answer>, text: string): Answer | undefined {
  try {
    return schema.safeParse(JSON.parse(text)).data
  } catch {
    // Not JSON: nothing this host reads.
    return undefined
  }
}

/** How old the account's list of Apexes may be before a read of it asks again. */
const PEERS_FRESH_MS = 30_000

/**
 * The account's deliberate Apexes as a cloud machine reads them (`machineApexesPath`): kept from the last read, and
 * read again when it's older than `PEERS_FRESH_MS`, as the machine links and before a send or a list that needs them
 * (`read`). What a briefing reads between is the last read; one that fails keeps it.
 */
export class MachinePeers {
  readonly #link: () => NoticeLink | null
  readonly #fetch: typeof fetch
  readonly #now: () => number
  #held: AccountApex[] = []
  #at = -Infinity
  #reading: Promise<void> | undefined
  /** The account has no path for it: asked again only once the machine links anew. */
  #unserved = false

  constructor(link: () => NoticeLink | null, fetching: typeof fetch = fetch, now: () => number = Date.now) {
    this.#link = link
    this.#fetch = fetching
    this.#now = now
  }

  /** The Apexes as last read; a read is asked for when they're stale. */
  list(): AccountApex[] {
    if (this.#now() - this.#at >= PEERS_FRESH_MS) void this.read()
    return this.#held
  }

  /** The list read again unless it's fresh; settles once the account answered or didn't. */
  read(): Promise<void> {
    if (this.#unserved || this.#now() - this.#at < PEERS_FRESH_MS) return Promise.resolve()
    this.#reading ??= this.#read().finally(() => (this.#reading = undefined))
    return this.#reading
  }

  /** The machine linked, or its credential was renewed: read at once. */
  linked(): void {
    this.#unserved = false
    this.#at = -Infinity
    void this.read()
  }

  async #read(): Promise<void> {
    const called = await callAccount(this.#link, machineApexesPath, "GET", undefined, this.#fetch)
    if ("failed" in called) return hostLog("apex-cloud", "the account's Apexes weren't read", { why: called.failed })
    if (called.status === 404) {
      this.#unserved = true
      return hostLog("apex-cloud", "the account's Apexes weren't read", { why: "the account has no path for a machine's read of them" })
    }
    const answer = called.status === 200 ? readAnswer(AccountApexesAnswerSchema, called.text) : undefined
    if (!answer) return hostLog("apex-cloud", "the account's Apexes weren't read", { why: `Mako's cloud answered ${called.status}` })
    this.#held = answer.apexes.map((apex) => ({ ...apex, place: apex.place.kind === "cloud" ? { kind: "cloud" as const } : { kind: "device" as const, device: apex.place.device, ...(apex.place.name && { name: apex.place.name }) } }))
    this.#at = this.#now()
  }
}

/**
 * A cloud machine's `PlaceLink`: it has no device and starts no Fin on one (no device is listed, and it isn't one),
 * and each operation of its Apex on a Fin it placed on a device goes to the account, which relays it to that device's
 * host (`machineFinCallPath`). A Fin it starts in the cloud (reserved and made through `MachineCloudFins`) is placed on
 * its own cloud machine the same way, and asked of there (`machineCloudFinCallPath`): what it offers, the start, a start
 * called off, and then the same operations. The answer is the Fin's host's own; why one didn't come is thrown as a call
 * to another place throws (`awayRefusal` reads it): not connected, its Mako too old, or lost.
 */
export function machinePlaceLink(link: () => NoticeLink | null, fetching: typeof fetch = fetch, runner?: RunnerSigner): PlaceLink {
  return {
    relays: true,
    self: async () => undefined,
    devices: async () => [],
    call: async (target, channel, args, how) => {
      if (channel === "mako:agents-move")
        throw new Error("From the cloud, you can’t change a Fin’s harness or account on another host. Ask the person to choose it in the Fin’s own Thread. Its work stays there.")
      if (target.kind === "cloud") return cloudCall(link, fetching, target.thread, channel, args, how?.child)
      const [caller, input] = args
      // From the cloud the account relays a list, a read, a message, an answer or a stop of a Fin on a device; anything
      // else is said as what to do instead.
      const relayed = "From the cloud, a Fin elsewhere can be listed, read, messaged, answered or stopped: to run it somewhere else, stop it and start it again there."
      if (target.kind !== "device") throw new Error(relayed)
      const call = ApexFinCallSchema.safeParse({ device: target.device, child: how?.child, channel, caller, input }).data
      if (!call) throw new Error(relayed)
      // Signed by this machine's runner, under the grant the device gave its Apex (`@mako/protocol/device-trust`).
      const auth = await runner?.authorize(call.device, { action: call.channel, digest: await apexFinCallDigest(call) }).catch(() => undefined)
      // `auth` and `hybrid`: a device reads the one its build knows (`CarriedAuth`).
      if (auth) call.caller = { ...call.caller, ...auth }
      const called = await callAccount(link, machineFinCallPath, "POST", JSON.stringify(call), fetching)
      if ("failed" in called) throw new RuntimeDisconnectedError(true, undefined, `Mako's cloud didn't answer (${called.failed}).`)
      if (called.status === 404) throw new Error(`Mako's cloud doesn't relay an Apex's calls from the cloud to its Fins on devices yet, so this can't reach ${target.name}. Its reports still reach you here.`)
      return relayedValue(called, `The account relays an Apex's calls only for the Fins on record under it, and has no record of this one on ${target.name}.`)
    },
  }
}

/** The relayed call's answer, as a call to another place answers or throws (`awayRefusal` reads it). */
function relayedValue(called: { status: number; text: string }, forbidden: string): Json | undefined {
  const answer: ApexFinCallAnswer | undefined = called.status === 200 ? readAnswer(ApexFinCallAnswerSchema, called.text) : undefined
  if (!answer) throw new RuntimeDisconnectedError(true, undefined, `Mako's cloud answered ${called.status}.`)
  if (answer.ok) return answer.value
  switch (answer.reason) {
    case "offline": throw new OwnerUnavailableError(false)
    case "lost": throw new RuntimeDisconnectedError(true)
    case "unsupported": throw new Error("This host has no such call")
    case "forbidden": return { refused: "access", why: forbidden }
    // As the gateway refuses a call straight to that Thread: `AgentPlaces.ask` reads a final one as its Fin's end there.
    case "fenced": throw new ThreadFencedError(answer.why ?? "")
    default: throw new Error(answer.why ?? `the account refused it (${answer.reason})`)
  }
}

/** A start's or a cancel's lead, as its input names it. */
const ParentNamedSchema = z.lazy(() => z.object({ parent: z.object({ thread: z.string(), session: z.string(), conversation: z.string().optional(), access: z.string() }) }))

/**
 * A call of this machine's Apex on a Fin it started in the cloud, to that Fin's machine through the account. What it
 * offers names no caller; a start and a cancel name their lead (`parent`) as theirs; the rest name the Apex and the Fin.
 */
async function cloudCall(link: () => NoticeLink | null, fetching: typeof fetch, cloud: string, channel: string, args: readonly unknown[], child: string | undefined): Promise<Json | undefined> {
  const unrelayed = `From the cloud, a Fin in the cloud can be started, listed, read, messaged, answered or stopped (not ${channel}).`
  const [first, second] = args
  // A start's and a cancel's caller is its lead, as its `parent` names it; the account says where it runs.
  const lead = ParentNamedSchema.safeParse(first).data?.parent
  const caller = channel === "mako:agents-capabilities" ? undefined : channel === "mako:agents-place" || channel === "mako:agents-cancel" ? lead && { kind: "apex", device: "", thread: lead.thread, session: lead.session, ...(lead.conversation && { conversation: lead.conversation }), access: lead.access } : first
  const input = channel === "mako:agents-capabilities" ? {} : channel === "mako:agents-place" || channel === "mako:agents-cancel" ? first : second
  const call = ApexCloudFinCallSchema.safeParse({ cloud, ...(child !== undefined && { child }), channel, ...(caller !== undefined && { caller }), input }).data
  if (!call) throw new Error(unrelayed)
  const called = await callAccount(link, machineCloudFinCallPath, "POST", JSON.stringify(call), fetching)
  if ("failed" in called) throw new RuntimeDisconnectedError(true, undefined, `Mako's cloud didn't answer (${called.failed}).`)
  if (called.status === 404) throw new Error("Mako's cloud doesn't relay an Apex's calls from the cloud to its Fins in the cloud yet.")
  return relayedValue(called, "The account relays an Apex's calls only for the Fins its machine started in the cloud.")
}

/**
 * A cloud machine's `TreeAccount`: the account's records of its Apex's Fins, kept and ended on its credential
 * (`machineTreeEdgesPath`), as the device that owned the Apex's Session did. Its own Fin's notices go on the machine's
 * own path (`accountNotices`), as before.
 */
export function machineTree(link: () => NoticeLink | null, fetching: typeof fetch = fetch): TreeAccount {
  const notices = accountNotices(link, fetching)
  return {
    open: () => link() !== null,
    carries: () => link() !== null,
    post: (body) => notices.post(body),
    location: async (route) => {
      const result = await callAccount(link, machine => machineCloudFinsPath(machine) + "/location", "POST", JSON.stringify(route), fetching)
      return "status" in result && result.status === 200 ? readAnswer(CloudFinLocationSchema, result.text) ?? "pending" : "pending"
    },
    edge: async (ask): Promise<TreeEdgeAnswer | "unserved"> => {
      const called = await callAccount(link, machineTreeEdgesPath, "POST", JSON.stringify(ask), fetching)
      if ("failed" in called) throw new Error(called.failed)
      if (called.status === 404) return "unserved"
      const answer = called.status === 200 ? readAnswer(TreeEdgeAnswerSchema, called.text) : undefined
      if (!answer) throw new Error(`Mako's cloud answered ${called.status}`)
      return answer
    },
  }
}

/** A cloud machine's turn at a base, on its credential (`machineLandLeasePath`). */
export function machineLand(link: () => NoticeLink | null, fetching: typeof fetch = fetch): LandAccount {
  return {
    open: () => link() !== null,
    ask: async (ask) => {
      const called = await callAccount(link, machineLandLeasePath, "POST", JSON.stringify(ask), fetching)
      if ("failed" in called) throw new Error(called.failed)
      if (called.status === 404) return "unserved"
      const answer = called.status === 200 ? readAnswer(LandLeaseAnswerSchema, called.text) : undefined
      if (!answer) throw new Error(`Mako's cloud answered ${called.status}`)
      return answer
    },
  }
}
