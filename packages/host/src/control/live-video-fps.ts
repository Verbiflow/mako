import { availableParallelism, loadavg } from "node:os"

/** A box at least this large is a viewer looking closely (an enlarged preview, a panel), not a card. */
const CLOSE_PIXELS = 640 * 400
/** Above this a 60 fps encode saturated a two-vCPU cloud machine (43 fps at 1920×1080, 2026-12-03); 30 fps stays. */
const SIXTY_PIXELS = 1280 * 800

/**
 * The rate a live preview's video runs at for its viewers' largest box: 60 frames a second while one looks closely
 * and the machine has room, else 30. Room is the one-minute load under half the cores, and 60 holds until it passes
 * three quarters, so the rate doesn't flap; at 1280×800 on two vCPUs 60 fps cost 0.37 cores and twice the bitrate
 * of 30 (`docs/local-control-streaming.md`). `load` and `cores` are the machine's unless a test gives its own.
 */
export function liveVideoFps(load: () => number = () => loadavg()[0] ?? 0, cores = availableParallelism()) {
  let sixty = false
  return (demand: { width: number; height: number } | undefined): number => {
    const pixels = demand ? demand.width * demand.height : 0
    if (pixels < CLOSE_PIXELS || pixels > SIXTY_PIXELS) {
      sixty = false
      return 30
    }
    const busy = load() / Math.max(1, cores)
    sixty = sixty ? busy <= 0.75 : busy < 0.5
    return sixty ? 60 : 30
  }
}
