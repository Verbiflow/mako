import { z } from "zod"

/**
 * What a device that didn't move a cloud Thread there needs to take it (`GET /v1/threads/<id>/taking`): where it works
 * (its GitHub repository, and the folder its machine keeps the clone at), and the last move into it the cloud claimed,
 * with the moving device's handoff as that device sent it (`MoveClaimRequest.handoff`), which names the Thread and its
 * Sessions as they left. A Thread that began in the cloud has no move. The device takes it by a return
 * (`ReturnStateSchema` in `moves.ts`) that names it to the machine, as the Mac it came from would; any device of the
 * account may. Apart from `moves.ts`, which the desk loads before its first paint, as only a host reads it.
 */
export const ThreadTakingSchema = z.lazy(() => z.object({
  home: z.enum(["cloud", "device"]).optional().catch(undefined),
  repository: z.object({ url: z.string().min(1).max(200), branch: z.string().min(1).max(250).optional() }).strip().optional(),
  folder: z.string().min(1).max(4_096).optional(),
  moved: z.object({ move: z.uuid(), at: z.number(), handoff: z.json().optional() }).strip().optional(),
}).strip())
export type ThreadTaking = z.infer<typeof ThreadTakingSchema>
