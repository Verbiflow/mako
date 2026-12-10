import type { JsonValue } from "../contracts/json.js"
import type { LifecycleCommand, LifecycleState } from "../contracts/app-lifecycle.js"
import type { UpdateState } from "../contracts/automations-usage-updates.js"
import { PlaceUpdateSchema, type DeviceFollowState, type PlaceUpdate, type PlaceVersion } from "../contracts/place-update.js"
import type { MethodTable } from "../base/methods.js"
import { hostLog } from "../base/host-log.js"

/** What `mako:place-update` needs of this host: its updater, and its lifecycle, which installs once turns end. */
export interface PlaceUpdateDeps {
  updates: { state(): UpdateState; check(): Promise<UpdateState> }
  lifecycle: { snapshot(): LifecycleState; command(command: LifecycleCommand): Promise<LifecycleState> }
}

/**
 * This device's Mako update, asked by another of the person's devices (`mako:place-update`): looked for, and once it's
 * downloaded, installed when this device's turns end, as its own Install once agents finish does. Asked again, it
 * answers how that stands; nothing installs mid-turn.
 */
export async function placeUpdate({ updates, lifecycle }: PlaceUpdateDeps): Promise<PlaceUpdate> {
  const operation = lifecycle.snapshot().operation
  if (operation.kind !== "idle" && operation.kind !== "error" && operation.action === "install") return { kind: "installing", ...said(updates.state().available) }
  let state = updates.state()
  if (state.status === "unsupported") return { kind: "unsupported", why: "Mako there doesn't update itself." }
  if (state.status === "idle" || state.status === "current" || state.status === "error") state = await updates.check()
  switch (state.status) {
    case "ready": {
      // Read again: the look may have asked for the install itself (a Linux machine's updater does).
      const now = lifecycle.snapshot().operation
      if (now.kind !== "idle" && now.kind !== "error" && now.action === "install") return { kind: "installing", ...said(state.available) }
      // A quit or a restart under way first: the install waits for it, then goes as asked again.
      if (now.kind !== "idle" && now.kind !== "error") return { kind: "downloading", ...said(state.available), progress: 100 }
      await lifecycle.command({ kind: "wait", action: "install" })
      hostLog("updates", "another device asked for this one's update: it installs once its turns end", { version: state.available ?? "" })
      return { kind: "installing", ...said(state.available) }
    }
    case "downloading":
      return { kind: "downloading", ...said(state.available), ...state.progress !== undefined && { progress: state.progress } }
    case "checking":
    case "idle":
      return { kind: "checking" }
    case "current":
      return { kind: "current", version: state.version }
    case "unsupported":
      return { kind: "unsupported", why: "Mako there doesn't update itself." }
    case "error":
      return { kind: "failed", why: state.error ?? "Its update couldn't be read." }
  }
}

/**
 * How this device's own update stands, read without starting anything (`mako:place-version`'s `update`): installing
 * once its turns end, downloading, looking, current, or not its own to do. Downloaded and not yet asked to install, it
 * says nothing: a device that asks then makes it install (`placeUpdate`).
 */
export function placeUpdateState({ updates, lifecycle }: PlaceUpdateDeps): PlaceUpdate | undefined {
  const operation = lifecycle.snapshot().operation
  const state = updates.state()
  if (operation.kind !== "idle" && operation.kind !== "error" && operation.action === "install") return { kind: "installing", ...said(state.available) }
  switch (state.status) {
    case "downloading":
      return { kind: "downloading", ...said(state.available), ...state.progress !== undefined && { progress: state.progress } }
    case "checking":
      return { kind: "checking" }
    case "current":
      return { kind: "current", version: state.version }
    case "unsupported":
      return { kind: "unsupported", why: "Mako there doesn't update itself." }
    case "error":
      return { kind: "failed", why: state.error ?? "Its update couldn't be read." }
    case "ready":
    case "idle":
      return undefined
  }
}

/** This host's Mako, as it says it to another device (`PlaceVersion`): its version, its build where it has one. */
export interface PlaceSelf {
  version: string
  build?: string | undefined
  revision?: string | null | undefined
  builtAt?: string | undefined
}

function said(version: string | undefined): { version?: string } {
  return version ? { version } : {}
}

/** A call to another of the person's devices' host, by the device's ID, over the account's link (`placeLink`). */
export type PlaceUpdateCall = (device: string, channel: string, args: JsonValue[]) => Promise<JsonValue | undefined>

/**
 * `mako:place-update` and `mako:place-version` on this device, and `mako:device-update`, a window's: another device's
 * update asked of it over the account (the place picker's Update <device>). `mako:device-follow`: what this host knows
 * of bringing the account's other devices along by itself (`DeviceFollow`), where it does.
 */
export function declarePlaceUpdateMethods(methods: MethodTable, deps: PlaceUpdateDeps & { self: PlaceSelf; follow?: () => DeviceFollowState }, call: PlaceUpdateCall): void {
  methods.handle("mako:place-update", (): Promise<PlaceUpdate> => placeUpdate(deps))
  methods.handle("mako:place-version", (): PlaceVersion => {
    const { version, build, revision, builtAt } = deps.self
    const update = placeUpdateState(deps)
    return { version, ...build && { build }, ...revision && { revision }, ...builtAt && { builtAt }, ...update && { update } }
  })
  methods.handle("mako:device-update", async (device: string): Promise<PlaceUpdate> => PlaceUpdateSchema.parse(await call(device, "mako:place-update", [])))
  methods.handle("mako:device-follow", (): DeviceFollowState => deps.follow?.() ?? { devices: {} })
}
