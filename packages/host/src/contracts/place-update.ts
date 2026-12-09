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
