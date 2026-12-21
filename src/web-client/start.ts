import type { ListedSession } from "@mako/protocol/thread-listing"
import { accountListStore } from "./account-list"
import type { ClientSession } from "@mako/protocol"
import { bootFolder, type CloudRepository } from "@mako/host/contracts/cloud-threads"
import { harnessOrder as savedOrder } from "@mako/host/contracts/harness-defaults"
import { webPreference } from "./account-preferences"
import type { LiveSnapshot, LiveStartOptions, WebStartSource } from "@mako/host/contracts/live-conversations"
import type { HarnessProfile, PromptAttachment } from "@mako/host/contracts/providers-acp"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import type { ThreadWorktrees } from "@mako/host/contracts/thread-worktrees"
import type { WebClient } from "./client"
import { sameSource } from "./device-projects"
import { places, startable } from "./places"
import { modelByIdentity, resolveSessionSettings, type SessionModel, type SessionSettings, type SettingsPreference } from "@mako/sessions/settings"
import { z } from "zod"
import { errorMessage } from "@mako/host/contracts/error-message"
import { cloneableMembers, PlaceCheckoutSchema, unclonableLine, type FolderSource } from "@mako/host/contracts/place-checkout"
import { PlaceHarnessesSchema } from "@mako/host/contracts/place-harnesses"
import { whileBusy } from "./busy"
import { CONSOLE_LOG, type Gateway } from "./gateway"
import { WEB_HARNESSES, webHarnessLabel } from "./labels"
import { webHarnessCloud } from "./harness-cloud"
import { cloudUnavailableLine, nearestCloudHarness } from "@mako/host/contracts/cloud-placement"
import { answered, macPlace, reachLog, threadPlace } from "./reach"

/**
 * The host-call machinery, with every operation's input schema: read on the first call, not with the list, which paints
 * from the account's own list and needs none of it. The list's first calls (its devices' projects) start it loading.
 * Once read, a call goes out in the same turn it's made, as it did when this was a static import: a call made just
 * before a close or an unmount still goes before it.
 */
type HostCallsModule = typeof import("@mako/host/contracts/gateway-host-calls")
let hostCallsRead: HostCallsModule | undefined
const readHostCalls = async (): Promise<HostCallsModule> => (hostCallsRead = await import("@mako/host/contracts/gateway-host-calls"))

/** What a host call needs of the gateway: its client session, which every call goes through. */
export type HostCalling = { readonly session: ClientSession }

/**
 * One host call to one of the account's Macs, through its runtime link: the same call its own window makes, answered
 * by its host as it answers that window (`serveHostThroughGateway`). Said at once, as itself, when the Mac is off.
 */
export async function macCall<Result>(gateway: HostCalling, webDeviceId: string, deviceId: string, channel: string, args: readonly unknown[], how: { history?: boolean; passive?: boolean } = {}): Promise<Result> {
  const { gatewayHostCalls, sendWithRepeats } = hostCallsRead ?? (await readHostCalls())
  const runtimeId = `d-${deviceId}`
  const place = macPlace(deviceId)
  const log = reachLog(place)
  const send = gatewayHostCalls(gateway.session, { runtimeId, actor: { kind: "client", client: "web", deviceId: webDeviceId }, history: how.history ?? false, passive: how.passive === true, log }).call(channel, args)
  const value = await sendWithRepeats(channel, send, { runtime: runtimeId, passive: how.passive === true, log })
  answered(place)
  // SAFETY: the Mac's host answers each channel with the value its bridge method declares, as to its own window.
  return decodeRuntimeValue(value) as Result
}

/** One harness as a place offers it: signed in or not, its models and the one it starts on. */
export interface OfferedHarness {
  harness: string
  available: boolean
  /** Still being asked there: listed, not yet known. */
  pending: boolean
  models: readonly SessionModel[]
  /** The model it starts on when none is chosen: the person's configured one there, else the harness's own. */
  defaultModel?: string
  settings?: SessionSettings
  error?: string
  /**
   * The nearest harness that starts there, which the sheet offers in its place: on a cloud machine one that doesn't run
   * it (`HarnessDefinition.cloud`), on a device one that isn't installed or signed in there, so a start is never sent
   * there to be refused.
   */
  instead?: string
  /**
   * Installed on that device and not signed in, and the device runs its sign-in at this client's ask
   * (`PlaceHarness.signIn`): the sheet offers Sign in on <device> ahead of the nearest harness.
   */
  signIn?: true
}

/** What a place offers a new Thread: its harnesses, in the person's order there. */
export interface Catalog {
  harnesses: OfferedHarness[]
  /** The person's harness order as that Mac keeps it, Mako's own when they never changed it. */
  order: string[]
}

function offered(profile: HarnessProfile): OfferedHarness {
  const harness: OfferedHarness = { harness: profile.id, available: profile.available, pending: profile.pending === true, models: profile.models.filter((model) => !model.unavailable) }
  const model = profile.settings?.model ?? profile.configuredModel ?? profile.defaultModel
  if (model) harness.defaultModel = model
  if (profile.settings) harness.settings = profile.settings
  if (profile.error) harness.error = profile.error
  return harness
}

/**
 * A device's harnesses, each one it can't start (not installed there, or not signed in) with the nearest in `order`
 * that it can (`OfferedHarness.instead`); one still being asked is left as it is.
 */
export function withInstead(listed: readonly OfferedHarness[], order: readonly string[]): OfferedHarness[] {
  const ready = new Set(listed.filter((each) => each.available).map((each) => each.harness))
  return listed.map((each) => {
    if (each.available || each.pending) return each
    const instead = order.find((other) => other !== each.harness && ready.has(other))
    return instead ? { ...each, instead } : each
  })
}

/**
 * A Mac's harnesses as its own composer lists them, each as the Mac knows it (`mako:harness-tuning` in the folder, the
 * call its composer makes for the harness it shows), told one by one as each is known: a harness still being asked is
 * listed as pending, and the slowest never holds the rest. With the person's harness order, which follows their account:
 * the account's at once, then the Mac's word on it (the same, once it has heard the account).
 */
export function macCatalog(gateway: Gateway, webDeviceId: string, deviceId: string, folder: string | undefined, told: (catalog: Catalog) => void): Promise<void> {
  const harnesses = new Map<string, OfferedHarness>(WEB_HARNESSES.map((harness) => [harness, { harness, available: false, pending: true, models: [] }]))
  let order: string[] = savedOrder(webPreference("harnessOrder") ?? [], WEB_HARNESSES)
  // The harnesses the device signs in at this client's ask: what an older one doesn't say, it isn't asked to.
  let signsIn = new Set<string>()
  const tell = () => told({ harnesses: withInstead([...harnesses.values()], [...order, ...WEB_HARNESSES]).map((each) => (!each.available && !each.pending && signsIn.has(each.harness) ? { ...each, signIn: true as const } : each)), order })
  tell()
  const asked = [
    macCall<unknown>(gateway, webDeviceId, deviceId, "mako:place-harnesses", []).then((said) => {
      const there = PlaceHarnessesSchema.safeParse(said).data
      signsIn = new Set(there?.harnesses.filter((each) => each.installed && !each.ready && each.signIn === true).map((each) => each.harness))
      tell()
    }, () => undefined),
    macCall<string[]>(gateway, webDeviceId, deviceId, "mako:harness-order-saved", []).then((saved) => {
      order = savedOrder(saved, WEB_HARNESSES)
      tell()
    }, () => undefined),
    ...WEB_HARNESSES.map((harness) =>
      macCall<HarnessProfile>(gateway, webDeviceId, deviceId, "mako:harness-tuning", [harness, folder, false]).then(
        (profile) => {
          harnesses.set(harness, offered(profile))
          tell()
        },
        (error) => {
          harnesses.set(harness, { harness, available: false, pending: false, models: [], error: errorMessage({ error }) })
          tell()
        }
      )
    ),
  ]
  return Promise.all(asked).then(() => undefined)
}

/**
 * The cloud's harnesses: the ones its machines run, each with its models as the person's own Mac lists them (the cloud
 * signs in with that Mac's sign-ins, so it offers the same models); without a Mac to ask, each starts on its default.
 */
export function cloudCatalog(harnesses: readonly string[], mac: Catalog | undefined): Catalog {
  const known = new Map(mac?.harnesses.map((each) => [each.harness, each]))
  const order = mac?.order ?? savedOrder(webPreference("harnessOrder") ?? [], WEB_HARNESSES)
  return {
    // A harness the image carries that a machine doesn't run (its declaration) is listed with why, never started there.
    harnesses: harnesses.map((harness): OfferedHarness => {
      const standing = webHarnessCloud(harness)
      if (standing.kind === "unavailable") {
        const instead = nearestCloudHarness([...order, ...harnesses], webHarnessCloud, harness, (each) => harnesses.includes(each))
        return { harness, available: false, pending: false, models: [], error: `${cloudUnavailableLine(webHarnessLabel(harness))}: ${standing.reason}`, ...(instead && { instead }) }
      }
      const listed = known.get(harness)
      return listed ? { ...listed, available: true, pending: false } : { harness, available: true, pending: false, models: [] }
    }),
    order,
  }
}

/** A Mac's worktrees, so its Sessions in them count for their projects. */
export function macWorktrees(gateway: Gateway, webDeviceId: string, deviceId: string): Promise<ThreadWorktrees> {
  return macCall<ThreadWorktrees>(gateway, webDeviceId, deviceId, "mako:worktrees", [])
}

/** A first message, as every start carries it. */
interface FirstMessage {
  text: string
  attachments: PromptAttachment[]
  title?: string
  /** `title` is only the message cut short (`LiveStartOptions.placeholderTitle`): it names the row until the harness or Mako names the Thread. */
  placeholderTitle?: boolean
}

/** Use the desk's precedence and option validation for both the chip and the launch. */
export function startTuning(harness: OfferedHarness, preference: SettingsPreference | undefined, picked: string | undefined, remembered: string | undefined) {
  const recent = !preference?.settings.model && modelByIdentity(harness.models, remembered) ? remembered : undefined
  const model = picked ?? recent
  return resolveSessionSettings({
    context: "new",
    phase: "launch",
    models: harness.models,
    overrides: model ? { model } : undefined,
    preference,
    defaults: { model: harness.defaultModel, ...harness.settings },
  })
}

/** What a start runs with besides its message. */
interface Loadout {
  harness: string
  tuning?: SessionSettings
  /** `accessInEffect(…).mode`: named, so the start runs in what the sheet showed, wherever it runs. */
  mode: string | undefined
}

function startOptions(conversationId: string, message: FirstMessage, loadout: Loadout, extra: Partial<LiveStartOptions> = {}): LiveStartOptions {
  const options: LiveStartOptions = { conversationId, initialRequest: { id: crypto.randomUUID(), text: message.text, attachments: message.attachments }, ...extra }
  if (message.title) options.title = message.title
  if (message.title && message.placeholderTitle) options.placeholderTitle = true
  if (loadout.tuning) options.tuning = loadout.tuning
  if (loadout.mode) options.modeId = loadout.mode
  return options
}

/** What a start made: the conversation its first message went to, and its Thread, as the list will name it. */
export interface Started {
  conversationId: string
  /** Mako's Thread ID on a Mac; the cloud Thread's ID for the cloud (the list matches either). */
  threadId: string
}

/**
 * Starts a Thread on one of the account's devices (a Mac, or a machine of the person's own), as its own window does:
 * `mako:live-start` in the folder, with the harness, its model, the person's access mode and the first message. Its
 * host lists it to the account as it starts, so every device sees it.
 */
export async function startOnDevice(gateway: Gateway, webDeviceId: string, deviceId: string, start: Loadout & { folder: string; message: FirstMessage; webSource?: WebStartSource }): Promise<Started> {
  const conversationId = crypto.randomUUID()
  const snapshot = await whileBusy(macCall<LiveSnapshot>(gateway, webDeviceId, deviceId, "mako:live-start", [start.harness, start.folder, startOptions(conversationId, start.message, start, { webSource: start.webSource })], { history: true }))
  return { conversationId, threadId: snapshot.threadId ?? conversationId }
}

/**
 * A device's checkout of a repository it has no Thread in yet, found among its folders or cloned there
 * (`mako:place-checkout`): the folder a start there then names. Refused with why (a clone that failed).
 */
export async function deviceCheckout(gateway: Gateway, webDeviceId: string, deviceId: string, remote: string): Promise<string> {
  const checkout = PlaceCheckoutSchema.parse(await whileBusy(macCall<unknown>(gateway, webDeviceId, deviceId, "mako:place-checkout", [{ remote }])))
  if ("refused" in checkout) throw new Error(checkout.refused)
  return checkout.folder
}

/**
 * A project another of the person's devices has (`owner`, in `folder` there), set up on `deviceId` (`name`): what the
 * owner would have cloned of it (`mako:folder-source`), then the device's own folder of the project, by its identity,
 * or its checkout of each repository, found or cloned there (`mako:place-checkout`), as a desk's start there asks.
 * Refused with exactly why when a repository has no remote the device can clone.
 */
export async function deviceProjectCheckout(gateway: Gateway, webDeviceId: string, owner: string, folder: string, deviceId: string, name: string, identity?: string): Promise<string> {
  const source = await whileBusy(macCall<FolderSource>(gateway, webDeviceId, owner, "mako:folder-source", [folder]))
  const unclonable = unclonableLine(name, source)
  if (unclonable) throw new Error(unclonable)
  const members = cloneableMembers(source)
  const input = source.kind === "repository" ? { remote: source.remote } : source.kind === "project" && members ? { project: { name: source.name, members, ...identity && { identity } } } : undefined
  if (!input) throw new Error(`${name} can't clone this project.`)
  const checkout = PlaceCheckoutSchema.parse(await whileBusy(macCall<unknown>(gateway, webDeviceId, deviceId, "mako:place-checkout", [input])))
  if ("refused" in checkout) throw new Error(checkout.refused)
  return checkout.folder
}

/** The steps of a cloud start, as the sheet says them: the Thread made, its machine up and its folder read, the harness started. */
export type CloudStep = "making" | "preparing" | "starting"

type CloudStart = Loadout & {
  repository: CloudRepository
  message: FirstMessage
  /** Sends the message's large files to the machine, once there is one: until then they wait in this browser. */
  files?: (owner: Owner) => Promise<PromptAttachment[]>
}

/**
 * Starts a Thread in the cloud, as a Mac's cloud start does (`CloudConversations.#start`): the Thread made with its
 * repository, its machine's folder read from its boot, then the harness started there with the first message. A
 * machine that couldn't clone the repository fails its boot with why (`folderUnmade`), so nothing starts.
 */
export function startInCloud(gateway: Gateway, webDeviceId: string, start: CloudStart, step: (step: CloudStep) => void): Promise<Started> {
  return whileBusy(cloudStart(gateway, webDeviceId, start, step))
}

/**
 * A cloud Thread made and booted whose start stopped at its files (cancelled, or one failed), by the account's gateway:
 * empty, and only this page knows of it, so the next start in the same repository takes it rather than make another.
 * Only with the same harness: the Thread was made with it as its hint, which its machine may have readied a sign-in for.
 */
const unstarted = new WeakMap<Gateway, { asked: string; threadId: string }>()

async function cloudStart(gateway: Gateway, webDeviceId: string, start: CloudStart, step: (step: CloudStep) => void): Promise<Started> {
  step("making")
  const { gatewayHostCalls, sendWithRepeats } = hostCallsRead ?? (await readHostCalls())
  const asked = JSON.stringify([start.repository, start.harness])
  const spare = unstarted.get(gateway)
  unstarted.delete(gateway)
  const threadId = spare?.asked === asked ? spare.threadId : `t-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
  if (threadId !== spare?.threadId) await gateway.rest("POST", "/v1/threads", { threadId, home: "cloud", repository: start.repository, harness: start.harness })
  const calls = gatewayHostCalls(gateway.session, { threadId, actor: { kind: "client", client: "web", deviceId: webDeviceId }, history: true, log: CONSOLE_LOG })
  step("preparing")
  const cwd = bootFolder(await sendWithRepeats("mako:boot", calls.call("mako:boot", []), { threadId, log: CONSOLE_LOG }))
  let message = start.message
  if (start.files) {
    try {
      message = { ...message, attachments: await start.files({ kind: "cloud", threadId }) }
    } catch (error) {
      unstarted.set(gateway, { asked, threadId })
      throw error
    }
  }
  step("starting")
  const conversationId = crypto.randomUUID()
  await sendWithRepeats("mako:live-start", calls.call("mako:live-start", [start.harness, cwd, startOptions(conversationId, message, start)]), { threadId, conversationId, log: CONSOLE_LOG })
  return { threadId, conversationId }
}

/** Who answers a Thread's calls: one of the account's Macs, or a cloud Thread's machine. */
export type Owner = { kind: "mac"; deviceId: string } | { kind: "cloud"; threadId: string }

/**
 * One host call to a Thread's owner, whichever it is. `passive`: a look this browser keeps taking on its own (an app's
 * status), never the person acting (`OperationEnvelope.passive`): a cloud Thread's machine asleep isn't woken by it and
 * answers at once that it sleeps (a disconnect, not applied), nor is it kept running by it. A Mac is neither
 * woken nor kept awake by a call, so it's asked as any call.
 */
export async function ownerCall<Result>(gateway: HostCalling, webDeviceId: string, owner: Owner, channel: string, args: readonly unknown[], how: { history?: boolean; passive?: boolean } = {}): Promise<Result> {
  if (owner.kind === "mac") return macCall<Result>(gateway, webDeviceId, owner.deviceId, channel, args, how)
  const { gatewayHostCalls, sendWithRepeats } = hostCallsRead ?? (await readHostCalls())
  const place = threadPlace(owner.threadId)
  const log = reachLog(place)
  const passive = how.passive === true
  const send = gatewayHostCalls(gateway.session, { threadId: owner.threadId, actor: { kind: "client", client: "web", deviceId: webDeviceId }, history: how.history ?? false, passive, log }).call(channel, args)
  const value = await sendWithRepeats(channel, send, { threadId: owner.threadId, passive, log })
  answered(place)
  // SAFETY: the machine's host answers each channel with the value its bridge method declares.
  return decodeRuntimeValue(value) as Result
}

/** Check the same account, destination and listing after every asynchronous step before dispatch. */
export function checkStart(account: string, device: string | undefined, source: ListedSession): WebStartSource
export function checkStart(account: string, device?: string, source?: ListedSession): WebStartSource | undefined
export function checkStart(account: string, device?: string, source?: ListedSession): WebStartSource | undefined {
  const list = accountListStore.get()
  if (list.accountId !== account || list.phase !== "live" ||
      (device && (list.quiet.has(device) || !places(list, false).some((place) => place.key === device && startable(place)))))
    throw new Error("Reconnect to the Thread’s computer before starting a new conversation.")
  if (!source) return
  const row = list.rows.find((each) => each.session === source.session)
  if (!row?.folder || !sameSource(source, row) || (row.runsOn.kind === "device" ? row.runsOn.deviceId : undefined) !== device ||
      list.archived.some((entry) => entry.thread === source.thread))
    throw new Error("The Thread’s checkout changed. Reopen the Thread or choose the project again.")
  return { account, device, session: row.session, thread: row.thread, conversation: row.conversation, generation: row.generation,
    folder: row.folder, branch: row.worktree?.branch }
}

/** The owner creates the Session with its journal. A failed start leaves no sibling and no change of Fin ownership. */
export async function addSession(client: Pick<WebClient, "gateway" | "deviceId" | "account">, source: ListedSession, start: Loadout & { message: FirstMessage }): Promise<Started> {
  const device = source.runsOn.kind === "device" ? source.runsOn.deviceId : undefined
  const owner: Owner = source.runsOn.kind === "cloud" ? source.runsOn : { kind: "mac", deviceId: source.runsOn.deviceId }
  const webSource = checkStart(client.account.id, device, source)
  const conversationId = crypto.randomUUID()
  const options = startOptions(conversationId, start.message, start, { session: crypto.randomUUID(), webSource })
  const snapshot = await whileBusy(ownerCall<LiveSnapshot>(client.gateway, client.deviceId, owner, "mako:live-start", [start.harness, webSource.folder, options], { history: true }))
  return { conversationId, threadId: snapshot.threadId ?? conversationId }
}

/** What the gateway answers for a preview: the address that opens it, on an origin of its own, and until when. */
const PreviewSchema = z.object({ url: z.string().url(), expiresAt: z.number() })

/**
 * A Thread's app, on the phone: its website, served by the gateway on an origin of its own (an agent's page never runs
 * where the API does) and reached through its owner, a cloud machine or the person's Mac by its own link. The address
 * names an unguessable grant the gateway keeps for this person, Thread and port, so it needs no cookie (an iPhone
 * keeps none for a page inside another), opens in a browser just as well, and ends when it's unused for an hour.
 */
export async function previewAddress(gateway: Gateway, owner: Owner, port: number): Promise<{ url: string; expiresAt: number }> {
  const target = owner.kind === "cloud" ? { threadId: owner.threadId } : { deviceId: owner.deviceId }
  return PreviewSchema.parse(await gateway.rest("POST", "/v1/previews", { ...target, port }))
}

