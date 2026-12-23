/**
 * When each step of this desktop's launch happened, in ms from its process's start (Node's `performance.timeOrigin`,
 * logged beside them so a launcher can line them up with its own clock). `client-main.ts` logs them as one line once
 * the first window has shown its first frame and has its desk (`booted`, the host's answer to its first boot in this
 * process), so a slow start in a person's log says which step it was, and
 * `npm run bench:desk-start` reads them back. It imports nothing: the entry notes its step before anything loads.
 */
type LaunchStep = "entry" | "main" | "ready" | "served" | "window" | "document" | "shown" | "host" | "booted"
const steps: Partial<Record<LaunchStep, number>> = {}

/** Notes a step's time the first time it's reached. */
export function launchStep(name: LaunchStep): void {
  steps[name] ??= Math.round(performance.now())
}

/** The steps so far, and the process's start as epoch ms. */
export function launchSteps() {
  return { origin: Math.round(performance.timeOrigin), ...steps }
}

/** Whether both of the first window's last steps were reached: what the launch's line waits for. */
export function launchDone(): boolean {
  return steps.shown !== undefined && steps.booted !== undefined
}
