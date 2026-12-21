import { z } from "zod"
import { DIRECT_ROUTE_KINDS } from "@mako/protocol/direct-routes"

/**
 * How this device reached each of its account's other devices, by UTC day (`docs/direct-routes.md`, "Counting"):
 * how long on each route, and what went over it. Numbers, the account's random device IDs and Mako's own operation
 * names; never a device's name, an address or anything a call said. Kept in this device's data folder and sent nowhere.
 */
export const COUNTED_ROUTES = [...DIRECT_ROUTE_KINDS, "gateway"] as const
const CountedRouteSchema = z.enum(COUNTED_ROUTES)
export type CountedRoute = z.infer<typeof CountedRouteSchema>

const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const CountSchema = z.number().nonnegative()

const RouteTimeSchema = z.lazy(() => z.object({
  day: DaySchema,
  device: z.string(),
  route: CountedRouteSchema,
  /** On the gateway, why not directly (`DirectRouteState`): `unreachable` is a device that has a route none of which opened. */
  why: z.string().optional(),
  ms: CountSchema,
}))
export type RouteTime = z.infer<typeof RouteTimeSchema>

const RouteCarriedSchema = z.lazy(() => z.object({
  day: DaySchema,
  device: z.string(),
  route: CountedRouteSchema,
  /** The operation asked for, or `live` for conversations' streams. */
  kind: z.string(),
  /** Read in the background, for no one waiting. */
  passive: z.boolean(),
  frames: CountSchema,
  /** Bytes of the messages themselves, before compression and without the connection's own framing. */
  sent: CountSchema,
  received: CountSchema,
}))
export type RouteCarried = z.infer<typeof RouteCarriedSchema>

export const RouteCountsSchema = z.lazy(() => z.object({
  /** When these were written. */
  at: z.string(),
  times: z.array(RouteTimeSchema),
  carried: z.array(RouteCarriedSchema),
}))
export type RouteCountsReading = z.infer<typeof RouteCountsSchema>
