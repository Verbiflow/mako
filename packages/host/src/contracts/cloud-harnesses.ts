import { z } from "zod"
import type { TreeCut } from "@mako/protocol/moves"

/**
 * The harness versions Mako Cloud's machines run, as the cloud says (`GET /v1/cloud/harnesses`). Every account's
 * machines start from one image, built from one Mako revision, which installs exactly the versions that revision
 * tested. The cloud serves the record of the image it makes machines from now: which harnesses a cloud Fin can run on,
 * and, as a Mac moves a Thread, the builds its log names beside its own (`HarnessSkewLog`), since this Mako's `tested`
 * can be older or newer than the image's. Only `foreignFolder` decides a move.
 */
export const CloudHarnessesSchema = z.lazy(() => z.object({
  /** The image new machines start from. */
  image: z.string(),
  /** The Mako revision it was built from. */
  revision: z.string(),
  /** Each harness's version there: the version its sessions are written with, and the one a restore there weighs. */
  harnesses: z.record(z.string(), z.string()),
  /**
   * The harnesses that go on there with a session recorded in a folder of another path, or a Windows one, as the image's
   * machines answer a move themselves (`mako:move-ready`). None from an image older than saying it: a Thread whose folder
   * has another path in the cloud stays where it is, told before anything of it is changed.
   */
  foreignFolder: z.array(z.string()).optional(),
  /**
   * The harnesses whose device's own build an older image's machines installed for a Thread: accepted from an older
   * cloud, read by nothing. A machine runs Mako's own pinned builds (`PinnedBuilds`), the versions in `harnesses`.
   */
  follows: z.array(z.string()).optional(),
}))
export type CloudHarnesses = z.infer<typeof CloudHarnessesSchema>

/**
 * What keeps a Thread on this Mac before it moves to the cloud (`mako:thread-harness-check`), read as its Local chip's
 * popover opens so the popover says it in place of the offer, never after a press. Never its harnesses' versions: a
 * Session the destination's build can't read moves all the same and goes on there from Mako's transcript, and one
 * that comes back does the same here (docs/pinned-harness-builds.md). `moves`: nothing keeps it; the move weighs
 * everything again as it goes.
 */
export type ThreadHarnessCheck =
  | { kind: "moves"; fins?: number; cloudFins?: { centsPerHour: number; available: number }; local?: Array<{ child: string; name: string }> }
  /**
   * Its tree of agents keeps the Thread where it is (`treeCut`). The popover says `refusal` in place of the offer.
   */
  | { kind: "kept"; tree: TreeCut; refusal: string }
  /**
   * A Session of it is on a harness a cloud machine doesn't run (`HarnessDefinition.cloud`): it stays here, `refusal`
   * saying why, and `instead` names the nearest harness that runs there, which the popover offers to switch to.
   */
  | { kind: "harness"; harness: string; refusal: string; instead?: string }
