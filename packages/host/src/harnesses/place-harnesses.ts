import type { JsonValue } from "../contracts/json.js"
import type { MethodTable } from "../base/methods.js"
import type { AccountCatalog } from "../contracts/accounts.js"
import type { HarnessUpdates } from "../contracts/harness-updates.js"
import { PlaceHarnessesSchema, PlaceInstallAnswerSchema, type PlaceHarness, type PlaceHarnesses, type PlaceInstall } from "../contracts/place-harnesses.js"
import type { HarnessProfile } from "../contracts/providers-acp.js"
import type { HarnessActInput } from "../contracts/thread-tools.js"

export interface PlaceHarnessReadings {
  /** The harnesses this host knows, in its own order. */
  harnesses: readonly string[]
  updates: HarnessUpdates
  /** Each harness's profile as held: read without starting a discovery, so an answer never waits on a CLI. */
  profiles: readonly HarnessProfile[]
  accounts: AccountCatalog
}

/**
 * This device's harnesses, as another of the person's devices offers them for a Thread it starts here
 * (`mako:place-harnesses`): installed or not, signed in, each one's models and accounts. An account's label is its
 * email, else its name; never the folder it lives in.
 */
export function placeHarnesses({ harnesses, updates, profiles, accounts }: PlaceHarnessReadings): PlaceHarnesses {
  return {
    harnesses: harnesses.map((harness): PlaceHarness => {
      const update = updates[harness]
      const profile = profiles.find((each) => each.id === harness)
      const installed = Boolean(update?.binary) || profile?.available === true
      const refused = installed && profile !== undefined && !profile.pending && (!profile.available || profile.signInRequired === true)
      const why = refused ? profile.error ?? profile.configurationError : undefined
      const model = profile?.configuredModel ?? profile?.defaultModel
      return {
        harness,
        installed,
        installable: !installed && update?.install !== undefined,
        installing: update?.phase === "installing",
        ready: installed && !refused,
        ...(why && { why }),
        models: (profile?.models ?? []).filter((each) => !each.unavailable).map((each) => ({ id: each.id, label: each.label })),
        ...(model && { defaultModel: model }),
        accounts: accounts.accounts.filter((account) => account.harness === harness).map((account) => ({ name: account.name, label: account.email ?? account.label ?? account.name, active: account.active })),
      }
    }),
  }
}

/** A call to another of the person's devices' host, by the device's ID, over the account's link (`placeLink`). */
export type DeviceCall = (device: string, channel: string, args: JsonValue[]) => Promise<JsonValue | undefined>

/**
 * `mako:device-harnesses` and `mako:device-harness-install`, a window's: another of the person's devices' harnesses
 * as the composer offers them for a new Thread started there (docs/device-network.md), read from that device's host
 * (`mako:place-harnesses`), and the install the composer offers for one it hasn't, run there as Settings › Harnesses
 * runs one there.
 */
export function declareDeviceHarnessMethods(methods: MethodTable, call: DeviceCall): void {
  methods.handle("mako:device-harnesses", async (device: string): Promise<PlaceHarnesses> => PlaceHarnessesSchema.parse(await call(device, "mako:place-harnesses", [])))
  methods.handle("mako:device-harness-install", async (device: string, harness: string): Promise<PlaceInstall> => {
    const input: HarnessActInput = { action: "install", harness, clientKey: `device-install:${harness}:${Date.now()}` }
    const answer = PlaceInstallAnswerSchema.parse(await call(device, "mako:harnesses-act", [{ kind: "person" }, { ...input }]))
    if (answer.refused !== undefined) return { kind: "failed", why: answer.why ?? `It couldn't be installed there (${answer.refused}).` }
    return answer.outcome === "finished" ? { kind: "installed" } : { kind: "installing" }
  })
}
