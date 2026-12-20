import type { AsyncLocalStorage } from "node:async_hooks"

/**
 * Work over a whole history (a merge, a journal read, a fold of a harness's
 * store) written once as `Steps`: it stops (`yield`) every few items, and its
 * caller either runs it to the end at once (`atOnce`) or a slice at a time
 * between other work (`inSlices`). A conversation of 150MB read or merged in
 * one stretch held the host's loop for 0.3 to 1.2 seconds, and a window that
 * hears nothing that long decides its host is gone; the sync daemon's loop
 * answers the host's reads the same way.
 */
export type Steps<Result> = Generator<void, Result, void>

/** How long `inSlices` runs work before it lets other work run. */
export const SLICE_MS = 8

/** What a slice of background work waits for after its turn of the loop; undefined: go on now. */
export type SliceGate = () => Promise<void> | undefined

/**
 * The gate of the work running now (`withSliceGate`), carried by its async context rather than held by this module, so
 * two hosts in one process each gate their own work. Node's alone: a window that reads this module has none.
 */
const sliceGates: AsyncLocalStorage<SliceGate> | undefined = "process" in globalThis
  ? new (globalThis.process.getBuiltinModule("node:async_hooks").AsyncLocalStorage)()
  : undefined

/** Runs `work` with `gate` asked between every two of its slices (`inSlices`, `sliceTurn`), and of what it starts. */
export function withSliceGate<Result>(gate: SliceGate, work: () => Result): Result {
  return sliceGates ? sliceGates.run(gate, work) : work()
}

/** A turn of the loop between two slices, and whatever the running work's gate (`withSliceGate`) asks to wait for. */
export async function sliceTurn(): Promise<void> {
  await loopTurn()
  const waiting = sliceGates?.getStore()?.()
  if (waiting) await waiting
}

/** `steps` run to their end in one stretch, for a caller that can't wait. */
export function atOnce<Result>(steps: Steps<Result>): Result {
  for (;;) {
    const next = steps.next()
    if (next.done) return next.value
  }
}

/**
 * `steps` run a slice of `sliceMs` at a time, other work running between
 * slices. Once `stopping` says so between two slices, `StepsStopped` is
 * thrown into the steps where they stopped, so what they hold (a read
 * transaction, say) is let go as on any error, and out of here: work cut
 * by its host's stop ends at its next step, never holding the stop open.
 */
export async function inSlices<Result>(steps: Steps<Result>, sliceMs = SLICE_MS, stopping?: () => boolean): Promise<Result> {
  let until = performance.now() + sliceMs
  for (;;) {
    const next = steps.next()
    if (next.done) return next.value
    if (performance.now() >= until) {
      await sliceTurn()
      if (stopping?.()) {
        steps.throw(new StepsStopped())
        // Steps that kept going past it stop all the same.
        throw new StepsStopped()
      }
      until = performance.now() + sliceMs
    }
  }
}

/**
 * A whole turn of the event loop: timers and ready I/O run before this resolves. One `setImmediate` isn't one: asked
 * for from an I/O callback (where a slice starts once what it awaited was read), it runs in the same iteration's check
 * phase, before any timer or socket, so a first slice and the one after it held the loop as one, 16 ms for 8
 * (2026-11-21, `loop-holds.mjs`: every step's longest hold was two slices). The second, asked for in the check phase,
 * runs in the next iteration's, after its timers and its poll.
 */
function loopTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)))
}

/** What `inSlices` throws, into the steps and out of itself, for work its `stopping` cut: not a failure. */
export class StepsStopped extends Error {
  constructor() {
    super("Stopped before it finished, as its host stopped")
    this.name = "StepsStopped"
  }
}
