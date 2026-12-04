// What `tls-groups-probe.ts` prints and `test-tls-groups.ts` reads: one line of JSON per runtime.
import { z } from "zod"

const Outcome = z.enum(["default", "set", "kept", "unsupported"])
const HandshakeSchema = z.object({
  /** The group the connection agreed. */
  group: z.string(),
  /** ClientHellos the client sent: 2 when the server asked for a retry (HelloRetryRequest), costing a round trip. */
  clientHellos: z.number(),
  /** The groups the first ClientHello sent key shares for. */
  keyShares: z.array(z.string()),
  /** Every group the first ClientHello offered, in order. */
  supportedGroups: z.array(z.string()),
})
export type Handshake = z.infer<typeof HandshakeSchema>
const PairSchema = z.object({
  /** With a server offering `X25519MLKEM768:X25519`. */
  hybrid: HandshakeSchema,
  /** With a server offering `X25519` alone. */
  classicalOnly: HandshakeSchema,
})
export const ProbeResultSchema = z.object({
  version: z.string(),
  /** What the runtime did on its own. */
  before: PairSchema,
  outcome: Outcome,
  againOutcome: Outcome,
  defaultAfter: z.string(),
  after: PairSchema,
  chosenElsewhere: Outcome,
})
export type ProbeResult = z.infer<typeof ProbeResultSchema>
