import { PreferencesAnswerSchema } from "@mako/protocol/preferences"
import { hostStopping, untilStopped } from "../base/host-stopping.js"
import type { AccountPreferences, PreferencesAccount } from "./preferences.js"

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

async function read(link: MachineLink, path: string): Promise<{ status: number; text: string }> {
  const lifetime = hostStopping()?.signal
  const within = AbortSignal.any([AbortSignal.timeout(READ_MS), ...(lifetime ? [lifetime] : [])])
  const response = await untilStopped(fetch(new URL(path, link.gatewayUrl), { method: "GET", headers: { authorization: `Bearer ${link.credential}` }, signal: within }), within)
  return { status: response.status, text: await untilStopped(response.text(), within) }
}

/**
 * The account's preferences as a machine reads them (`PreferenceStore`'s account end): read, never written. What's
 * changed on the machine stays the machine's, and a "write" reads the account again, so an edit made there never holds
 * the account's newer ones back. A cloud from before that has no such route reads as none, as a Mac signed out does.
 */
export function machinePreferences(link: () => MachineLink | null): PreferencesAccount | undefined {
  const linked = link()
  if (!linked) return undefined
  const answer = async (): Promise<AccountPreferences | undefined> => {
    const now = link()
    if (!now) return undefined
    const { status, text } = await read(now, machinePreferencesPath(now.machine))
    if (status === 404) return undefined
    if (status !== 200) throw new Error(`Mako's cloud answered ${status} for the account's preferences`)
    return { account: `machine:${now.machine}`, ...PreferencesAnswerSchema.parse(JSON.parse(text)) }
  }
  return { read: answer, write: answer }
}
