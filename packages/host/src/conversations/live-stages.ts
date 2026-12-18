import type { LiveBatch, LiveDriverEvent } from "../contracts/live-conversations.js"
import { topic } from "../base/topic.js"

/**
 * Where a message stands on its way from the call that sent it to its harness, said as it passes each point, so a
 * measurement (`npm run bench:vs-bare`) times every step between them without the host timing anything itself:
 * - `submit`: its model's settings are resolved and the sends ahead of it are in (`admitInOrder`);
 * - `admitted`: it is in the queue and the journal holds it;
 * - `dispatching`: it left the queue for its turn, so its checkpoint starts;
 * - `gate`: the workspace can be checkpointed and its "before" checkpoint began beside it (`CheckpointBoundary`), or
 *   `none` with no checkpoints; the message never waits for the capture;
 * - `assembled`: its prompt is put together, Mako's notes and context included, and goes to its driver;
 * - `delivery`: what its driver said of the send, `submitted` as it hands the prompt to its harness and the journal
 *   holds that, `accepted` once the harness says it took it.
 */
export type LiveStage = { conversation: string; request: string } & (
  | { stage: "submit" | "admitted" | "dispatching" }
  | { stage: "gate"; kind: CheckpointBoundary | "none" }
  | { stage: "assembled"; chars: number }
  | { stage: "delivery"; evidence: string }
)

/**
 * How a turn's "before" checkpoint is judged as its message goes (`LiveCheckpoints.begin`): `held`, the harness holds
 * the agent's writes until the capture holds the workspace; `watched`, nothing holds them and the harness's first report
 * of a tool decides; `skipped`, the folder's captures were too slow to take one.
 */
export type CheckpointBoundary = "held" | "watched" | "skipped"

export const liveStages = topic<LiveStage>("mako:live-stage")

/** Each event a driver gives its conversation, as it arrives and before anything is made of it: what was decoded, and when. */
export const observedDriverEvents = topic<LiveDriverEvent>("mako:live-driver-event")

/** Each batch a flush made, as it is handed to whoever sends it on. */
export const emittedBatches = topic<LiveBatch>("mako:live-batch-emitted")

// What has no request to be a stage of (a steer, a Stop, an access change, an approval's answer, a wake) is said as a
// step, on `mako:live-step` (`base/live-steps.ts`, which a harness's driver says its own round trips on too).
