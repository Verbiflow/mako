# Mac window screenshots and coordinate input

Driver `0.28.2+mako.33` keeps the RGBA buffer from ScreenCaptureKit until the
caller knows what it needs. A screenshot reduces the pixels before its one PNG
encode. A pointer action takes a fresh picture to prove the backing scale, reads
its dimensions and drops it. Previously both encoded a full Retina PNG, and a
smaller screenshot decoded it again.

The driver still checks the owning process, window layer and frame after capture.
It can reuse a capture plan for two seconds. Every request gets fresh pixels.
The single native worker limit, three-second timeout, shell fallback, coordinate
registry and scale checks stay in place. A shell PNG stays intact at full size.
If it needs reduction, RGBA8 takes the same path as a native frame and other
formats keep the shared PNG resize path.

The resize keeps the two rounds of aspect fitting and the order of Lanczos3
operations in `image` 0.25.10. Each output row needs one row of floating-point
values. At 2560 × 1600 reduced to 1568 × 980 that is 40 KiB instead of a
38.3 MiB intermediate image. The vertical pass adds contiguous rows into that
buffer, then the horizontal pass reads it while it is still hot. This is CPU
work. It requires no GPU or new framework.

In the SDK, `window.screenshot()` and `window.appshot()` now read the window's
place once when they issue their view token. Previously the internal read made
another token that neither method returned. A raw `get_window_state` still
issues its own token. Coordinate input still checks the current place before
dispatch. The picture, access checks, pointer glide and action receipt have the
same contracts with older drivers.

## Capture measurements

On 2026-12-11 an M3 Max on macOS 26.6.2 captured a nonactivating, click-through
1280 × 800 point AppKit window on a 2× display. It drew a moving bar, a color
grid and a binary millisecond timestamp. The harness alternated which build went
first in each of 24 pairs, calling the two release-mode capture modules from
one process. The second run injected an error at the native backend entry on
both sides to exercise the real shell capture. Both runs decoded 48 distinct
timestamps from 48 delivered 1568 × 980 PNGs with no errors.

The table shows milliseconds at p50 / p95, including the first pair. Elapsed
time runs from capture request through PNG, and frame age runs from the fixture's
paint timestamp to PNG completion. CPU time is user plus system time for the
caller, excluding the shell child and system services. Other builds were
running on the Mac. The comparison is useful within each pair of columns.
The absolute latency is sensitive to load.

| Backend and measure | +32 | +33 |
| --- | ---: | ---: |
| ScreenCaptureKit elapsed | 1149 / 3632 | 439 / 1196 |
| ScreenCaptureKit CPU | 201 / 272 | 77 / 119 |
| ScreenCaptureKit frame age | 910 / 2521 | 313 / 594 |
| Shell elapsed | 835 / 1830 | 662 / 1432 |
| Shell caller CPU | 101 / 121 | 65 / 78 |
| Shell frame age | 673 / 1505 | 492 / 1175 |

The installed +24 daemon was measured separately in a scratch home. Its first
native worker was still waiting in `SCScreenshotManager::capture_image` for
all 1570 samples of a nine-second profile. Subsequent screenshots reached the
shell path. The patch keeps the fallback available when that happens.

## Pointer cost

The host pointer test held watched actions for a median 553 ms for the glide,
plus 5.7 ms for the request. Unwatched requests took 4.5 ms. The overlay page
ran in an isolated hidden Electron window with GPU compositing enabled. In two
four-second trials per phase the renderer used 5.3–5.4% of one CPU core while
gliding, 3.6% while drifting and 2.2–2.3% while hidden. The GPU process used
5.2–6.2%, 2.4–2.5% and 1.7–1.9% of one core respectively. The probe sampled
animation frames even while hidden. These numbers measure process CPU and
exclude on-screen composition by WindowServer. They do not measure GPU cycles.

## Reproduction

Apply each release patch to the corresponding clean upstream revision in
`vendor/cua-driver/release.json`. In `libs/cua-driver/rust` run
`cargo test --release --locked -p platform-macos --lib -- capture:: tools::px_frame:: tools::get_window_state::`.
The capture tests compare every output byte with the old filter on seeded
RGBA images, including odd sizes and 2× Retina, and check both native and shell
PNG delivery. Run `scripts/test-native-capture.ts`, `scripts/test-window-place.ts`
and `scripts/test-native-pointer.ts` with `tsx` for SDK scaling, window changes
and the live input gate.
