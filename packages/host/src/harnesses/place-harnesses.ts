import type { JsonValue } from "../contracts/json.js"
import type { MethodTable } from "../base/methods.js"
import { accountIdentity, type AccountCatalog } from "../contracts/accounts.js"
import type { HarnessUpdates } from "../contracts/harness-updates.js"
import { PlaceHarnessesSchema, PlaceInstallAnswerSchema, type PlaceHarness, type PlaceHarnesses, type PlaceInstall } from "../contracts/place-harnesses.js"
import { PlaceSignInStartedSchema, PlaceSignInWaitedSchema, PLACE_SIGN_IN_WAIT_MS, type PlaceSignInInput, type PlaceSignInStarted, type PlaceSignInWaited } from "../contracts/place-sign-in.js"
import type { HarnessProfile } from "../contracts/providers-acp.js"
import type { HarnessActInput } from "../contracts/thread-tools.js"

interface PlaceHarnessReadings {
  /** The harnesses this host knows, in its own order. */
  harnesses: readonly string[]
  updates: HarnessUpdates
  /** Each harness's profile as held: read without starting a discovery, so an answer never waits on a CLI. */
  profiles: readonly HarnessProfile[]
  accounts: AccountCatalog
  /** Another device may ask this one to run a harness's own sign-in (`mako:place-sign-in`): never on a cloud machine. */
  signsIn: boolean
  /** Whether a harness resumes a session in a folder other than its own (`live.resume.elsewhere`). */
  resumesElsewhere?(harness: string): boolean
}

/**
 * This device's harnesses, as another of the person's devices offers them for a Thread it starts here
 * (`mako:place-harnesses`): installed or not, signed in (its profile refuses for want of a login, or its active
 * account is read signed out), each one's models and accounts. An account's label is what every surface names it by
 * (`accountIdentity`): never the id Mako made for it (`key.<uuid>`), nor the folder it lives in.
 */
export function placeHarnesses({ harnesses, updates, profiles, accounts, signsIn, resumesElsewhere }: PlaceHarnessReadings): PlaceHarnesses {
  return {
    harnesses: harnesses.map((harness): PlaceHarness => {
      const update = updates[harness]
      const profile = profiles.find((each) => each.id === harness)
      const installed = Boolean(update?.binary) || profile?.available === true
      // Signed out where its profile can't say so: a harness that lists its models whatever its login (Codex), its
      // active account read without one.
      const signedOut = installed && accounts.accounts.some((account) => account.harness === harness && account.active && account.signedOut === true)
      const refusedByProfile = installed && profile !== undefined && !profile.pending && (!profile.available || profile.signInRequired === true)
      const refused = refusedByProfile || signedOut
      const why = refusedByProfile ? profile.error ?? profile.configurationError : undefined
      const model = profile?.configuredModel ?? profile?.defaultModel
      return {
        harness,
        installed,
        installable: !installed && update?.install !== undefined,
        installing: update?.phase === "installing",
        ready: installed && !refused,
        ...(why && { why }),
        signIn: signsIn && installed && accounts.providers.some((each) => each.provider === harness && each.nativeLogin === true),
        ...(resumesElsewhere && { elsewhere: resumesElsewhere(harness) }),
        models: (profile?.models ?? []).filter((each) => !each.unavailable).map((each) => ({ id: each.id, label: each.label })),
        ...(model && { defaultModel: model }),
        accounts: accounts.accounts.filter((account) => account.harness === harness && !account.missing && !account.removing).map((account) => ({ name: account.name, ...(account.portableIdentity && accounts.providers.some((info) => info.provider === harness && info.mode === "selectable") && { portableIdentity: account.portableIdentity }), label: accountIdentity(account), active: account.active, ...account.signedOut && { signedOut: true as const } })),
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
 * runs one there. `mako:device-sign-in` and `mako:device-sign-in-wait`: a harness installed there and not signed in,
 * signed in there by its own sign-in (`mako:place-sign-in`), its page and code relayed to the window here.
 */
export function declareDeviceHarnessMethods(methods: MethodTable, call: DeviceCall): void {
  methods.handle("mako:device-harnesses", async (device: string): Promise<PlaceHarnesses> => PlaceHarnessesSchema.parse(await call(device, "mako:place-harnesses", [])))
  methods.handle("mako:device-harness-install", async (device: string, harness: string): Promise<PlaceInstall> => {
    const input: HarnessActInput = { action: "install", harness, clientKey: `device-install:${harness}:${Date.now()}` }
    const answer = PlaceInstallAnswerSchema.parse(await call(device, "mako:harnesses-act", [{ kind: "person" }, { ...input }]))
    if (answer.refused !== undefined) return { kind: "failed", why: answer.why ?? `It couldn't be installed there (${answer.refused}).` }
    return answer.outcome === "finished" ? { kind: "installed" } : { kind: "installing" }
  })
  methods.handle("mako:device-sign-in", async (device: string, input: PlaceSignInInput): Promise<PlaceSignInStarted | null> => {
    const answer = await call(device, "mako:place-sign-in", [{ ...input }])
    return input.action === "start" ? PlaceSignInStartedSchema.parse(answer) : null
  })
  methods.handle("mako:device-sign-in-wait", async (device: string, id: string): Promise<PlaceSignInWaited> =>
    PlaceSignInWaitedSchema.parse(await call(device, "mako:place-sign-in-wait", [{ id, waitMs: PLACE_SIGN_IN_WAIT_MS }])))
}
