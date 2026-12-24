import { MACHINE_PREFERENCES, PreferencesAnswerSchema, type Preferences } from "@mako/protocol/preferences"
import { hostStopping, untilStopped } from "../base/host-stopping.js"
import type { AccountPreferences, PreferencesAccount } from "../contracts/preferences.js"
import type { PreferenceStore } from "./preferences.js"

/** The gateway a machine works through: where, as which machine, with which credential (`MachineLink`). */
type MachineLink = { gatewayUrl: string; machine: string; credential: string }

/**
 * What a cloud machine reads of its person's account through its own gateway link, read-only: it has no account token,
 * only its machine credential, which the gateway scopes to the machine's own account. The preferences carry the
 * person's rules for every Fin and every Apex (Settings › Models, `fins.forFins` and `fins.forApexes`), which a machine's
 * Fins and Apexes read as a Mac's do.
 */

/** Where a machine reads its account's preferences: the same answer as `GET /v1/preferences`. */
export const machinePreferencesPath = (machine: string) => `/v1/machines/${encodeURIComponent(machine)}/preferences`

const READ_MS = 20_000

async function ask(link: MachineLink, path: string, writes?: Preferences): Promise<{ status: number; text: string }> {
  const lifetime = hostStopping()?.signal
  const within = AbortSignal.any([AbortSignal.timeout(READ_MS), ...(lifetime ? [lifetime] : [])])
  const authorization = `Bearer ${link.credential}`
  const init: RequestInit = writes
    ? { method: "PATCH", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ preferences: writes }) }
    : { method: "GET", headers: { authorization } }
  const response = await untilStopped(fetch(new URL(path, link.gatewayUrl), { ...init, signal: within }), within)
  return { status: response.status, text: await untilStopped(response.text(), within) }
}

/**
 * The account's preferences as a machine reads and writes them (`PreferenceStore`'s account end). It writes only the
 * look (`MACHINE_PREFERENCES`), so an agent in a cloud Thread changes the person's palette as one on a Mac does, and
 * every window of theirs hears it from the account. Any other edit made on the machine stays the machine's: a write of
 * none of the look reads the account again, so it never holds the account's newer ones back. A cloud from before that
 * has no such route reads as none, as a Mac signed out does, and one that keeps no machine writes is read instead.
 *
 * Each request goes on the link's credential as it is then: a renewed credential is the same machine of the same
 * account, so what's in flight as it renews still answers. A link that names another machine or gateway is another
 * enrollment, and this one answers nothing more.
 */
export function machinePreferences(link: () => MachineLink | null): PreferencesAccount | undefined {
  const linked = link()
  if (!linked) return undefined
  const origin = new URL(linked.gatewayUrl).origin
  const answer = async (writes?: Preferences): Promise<AccountPreferences | undefined> => {
    const now = link()
    if (!now || !sameMachine(now, linked)) return undefined
    const path = machinePreferencesPath(now.machine)
    let { status, text } = await ask(now, path, writes)
    // A gateway from before machine writes has no PATCH here: the look stays the machine's, as every edit did.
    if (writes && status === 405) ({ status, text } = await ask(now, path))
    if (status === 404) return undefined
    if (status !== 200) throw Object.assign(new Error(`Mako's cloud answered ${status} for the account's preferences`), { status })
    return { account: `machine:${now.machine}`, ...PreferencesAnswerSchema.parse(JSON.parse(text)) }
  }
  return {
    account: `machine:${linked.machine}`, origin,
    read: () => answer(),
    write: (edits) => {
      const look = Object.fromEntries(Object.entries(edits).filter(([name]) => MACHINE_PREFERENCES.includes(name)))
      return answer(Object.keys(look).length ? look : undefined)
    },
  }
}

const sameMachine = (one: MachineLink, other: MachineLink) =>
  one.machine === other.machine && new URL(one.gatewayUrl).origin === new URL(other.gatewayUrl).origin

/**
 * What a machine's preferences do each time its link changes (`machineLinked`): linked, or its credential renewed, for
 * the same machine at the same gateway, the store keeps its account and is told it's linked again, so a check under way
 * (a move's `syncForMove`) goes on; a link to another machine or gateway, or none, binds the store anew. Binding anew on
 * every renewal reset the store mid-check, and a continue arriving on a standby as its credential renewed was refused
 * ("The account changed during the move's preferences check", 2026-12-24).
 */
export function followMachineLink(store: Pick<PreferenceStore, "bind" | "linked" | "sync">, link: () => MachineLink | null): () => void {
  let bound: { account: PreferencesAccount; link: MachineLink } | undefined
  return () => {
    const now = link()
    if (now && bound && sameMachine(now, bound.link)) store.linked()
    else {
      const account = machinePreferences(link)
      bound = now && account ? { account, link: now } : undefined
      store.bind(account)
    }
    if (now) void store.sync()
  }
}
