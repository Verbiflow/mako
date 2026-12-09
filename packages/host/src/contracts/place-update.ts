import { z } from "zod"

/**
 * `mako:place-update`: Mako's update on one of the person's devices, asked from another of them (docs/device-network.md,
 * "Update build-box"): the device looks for its update, and installs it once its turns end, as its own Install once
 * agents finish does. Asked again, it answers how that stands, so a row that asked can say "Updating…" until the
 * device's version is current. A Linux machine answers the same, from the release it follows or the build the Mac that
 * set it up staged there (`application/linux-host-updates.ts`). A device whose Mako doesn't update itself (a build
 * from a checkout, a Linux host no launcher runs) says so, and the row says what updates it instead.
 */
export const PlaceUpdateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  /** Looking for its update. */
  z.object({ kind: z.literal("checking") }),
  /** Downloading it, `progress` percent there. */
  z.object({ kind: z.literal("downloading"), version: z.string().optional(), progress: z.number().optional() }),
  /** Downloaded: it installs once the device's turns end, then Mako restarts there. */
  z.object({ kind: z.literal("installing"), version: z.string().optional() }),
  /** It has no newer Mako to install. */
  z.object({ kind: z.literal("current"), version: z.string() }),
  /** Its Mako doesn't update itself. */
  z.object({ kind: z.literal("unsupported"), why: z.string() }),
  z.object({ kind: z.literal("failed"), why: z.string() }),
]))
export type PlaceUpdate = z.infer<typeof PlaceUpdateSchema>

/**
 * `mako:place-version`: the Mako a device runs now, as its own host says it, and how its own update stands, read
 * without starting anything. The account keeps the version a device joined with and never moves it, so a row or a
 * follower that wants today's word asks the device. `build` is what tells two builds of one version apart: a packaged
 * build's ID, or the build a machine set up over SSH runs (its folder under `~/.mako-host/builds`); absent from a
 * checkout. `update` is its updater's state where it has one under way or done: absent where it doesn't update itself.
 */
export const PlaceVersionSchema = z.lazy(() => z.object({
  version: z.string(),
  build: z.string().optional(),
  revision: z.string().optional(),
  builtAt: z.string().optional(),
  update: PlaceUpdateSchema.optional(),
}))
export type PlaceVersion = z.infer<typeof PlaceVersionSchema>

/**
 * How this Mac's host brings one of the person's other devices along (`DeviceFollow`, docs/device-network.md § 4):
 * - `ssh`: a machine this Mac set up over SSH, set up again from this Mac's build when its build differs;
 * - `asked`: any other device, asked over the account (`mako:place-update`) once per build of this Mac.
 *
 * `state`:
 * - `current`: it runs this Mac's build, or a Mako as new; or it was asked and has nothing newer to install;
 * - `updating`: its setup runs, or it's downloading its update or waiting for its turns to end to install it;
 * - `retrying`: the last try didn't land; it's tried again at `retryAt` by itself, `why` in the logs and here;
 * - `waiting`: it's asleep or off; it's brought along once the account says it's back;
 * - `unsupported`: its Mako doesn't update itself (a build from a checkout), and nothing here can;
 * - `unknown`: not looked at yet.
 */
export const DeviceFollowedSchema = z.lazy(() => z.object({
  how: z.enum(["ssh", "asked"]),
  state: z.enum(["current", "updating", "retrying", "waiting", "unsupported", "unknown"]),
  /** The version the device said it runs, or the account's record of it where it didn't say. */
  version: z.string().optional(),
  build: z.string().optional(),
  /** The build of this Mac it was brought to or asked for: one ask per device per build. */
  target: z.string().optional(),
  /** A machine's setup this Mac runs now (`MachineSetups`), which its row follows. */
  setup: z.string().optional(),
  /** The device's own word on its update, as it last answered. */
  update: PlaceUpdateSchema.optional(),
  retryAt: z.number().optional(),
  why: z.string().optional(),
  /** Since when it's said updating, so one that says so for hours is asked again. */
  since: z.number().optional(),
  at: z.number(),
}))
export type DeviceFollowed = z.infer<typeof DeviceFollowedSchema>

/** `mako:device-follow`: what this Mac's host knows of bringing each other device along, by device. */
export const DeviceFollowStateSchema = z.lazy(() => z.object({ devices: z.record(z.string(), DeviceFollowedSchema) }))
export type DeviceFollowState = z.infer<typeof DeviceFollowStateSchema>
