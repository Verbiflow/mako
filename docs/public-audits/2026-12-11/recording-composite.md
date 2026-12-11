# Recordings composed in the video helper: proof and measurements

What changed and why is in [the streaming notes](../../local-control-streaming.md#december-11-recordings-composed-in-the-video-helper).
This page keeps the evidence: the frame-by-frame comparison with the host's drawing, the zoom change, and the
before/after measurements.

## The same pictures

`scripts/prove-recording-composite.ts` captures real screencast JPEGs from a scratch Chromium and renders each frame
twice: by `RecordingRenderer` as the host did, and by the helper's `draw` mode, which composes exactly as it does
before encoding. One timeline of glides, a click, typed keys and the zoom after the click runs through `pointerAt`,
`captionAt` and `zoomAt`. Channel differences are over every value of every frame of a case.

| Scenario | JPEG → video | Mac: max, mean, PSNR | Linux container: max, mean, PSNR | Linux, page alone |
| --- | --- | --- | --- | --- |
| Ratio 1 | 1920×1080 → 1920×1080 | 3, 0.0074, 68.7 dB | 2, 0.0019, 75.3 dB | 0 |
| Ratio 1, zoom | 1920×1080 → 1920×1080 | 4, 0.0071, 69.2 dB | 2, 0.0021, 75.0 dB | 0 |
| Ratio 2 | 1728×1080 → 1280×800 | 4, 0.0143, 66.2 dB | 2, 0.0025, 74.1 dB | 0 |
| Ratio 2, zoom | 1728×1080 → 1280×800 | 4, 0.0121, 66.9 dB | 2, 0.0036, 72.6 dB | 0 |
| Ratio 2, device pixels | 2560×1600 → 1280×800 | 3, 0.0120, 67.2 dB | 2, 0.0025, 74.1 dB | 0 |
| Ratio 2, device pixels, zoom | 2560×1600 → 1280×800 | 4, 0.0111, 67.4 dB | 2, 0.0036, 72.6 dB | 0 |

Mac: 120 frames per scenario. Linux: 150, in a 2-CPU arm64 container, not a cloud machine. Until a later change made x86-64
reductions exact, a helper there didn't declare `reduce`, and the ratio 2 scenarios were rendered by the host. Pointer, ripple, key hint
and zoom frames, split out by case, fall in the same ranges (Mac max 3–4, Linux max 1–2).

Why they differ at all:

- On a Mac the page alone, without sprites, differs by nearly as much as the whole picture. VideoToolbox's JPEG
  decoder rounds its inverse DCT a level or two apart from libjpeg's, which sharp uses.
- On Linux the helper decodes with libjpeg-turbo's accurate DCT and scales with the port of libvips's resize, so the
  page alone is identical in every case. What's left sits under a sprite: the host rounds each premultiplied sprite
  channel and the helper rounds the blend, where libvips blends the unpremultiplied sprite in floating point and
  rounds once. Each side is at most half a level off.

A zoomed frame with its click ripple, ratio 2, helper against host (difference ×32):

| | Host (TypeScript) | Helper | Difference ×32 |
| --- | --- | --- | --- |
| Mac | ![](recording-composite/mac-ripple-zoom-typescript.png) | ![](recording-composite/mac-ripple-zoom-helper.png) | ![](recording-composite/mac-ripple-zoom-difference-x32.png) |
| Linux | ![](recording-composite/linux-ripple-zoom-typescript.png) | ![](recording-composite/linux-ripple-zoom-helper.png) | ![](recording-composite/linux-ripple-zoom-difference-x32.png) |

## Zoom without the JPEG round trip

The host's zoom step ended in `toBuffer()` with no format, so sharp wrote the zoomed window as a quality 80 JPEG and
decoded it again. Against the same resize kept raw, on a 1080p page:

| Zoom | Max | Mean | PSNR |
| --- | --- | --- | --- |
| 1.1 | 68 | 1.61 | 36.6 dB |
| 1.3 | 54 | 1.52 | 37.5 dB |
| 1.6 | 45 | 1.26 | 39.4 dB |

| Before (JPEG round trip) | After (raw) |
| --- | --- |
| ![](recording-composite/zoom-before-jpeg-round-trip.png) | ![](recording-composite/zoom-after-raw.png) |

## Before and after

`bench-control-media.mjs --only=recording` (on branch control-perf-media-bench): 25 s of the moving fixture through
the product's recording. Before is main; after is this change.

Mac (Apple silicon, other work running, load average 6–10), two runs before and three after:

| Case | Distinct fps | Encoded fps | Host cores | Helper cores | Helper peak RSS MB | Finalize ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1920×1080 at 60 | 57.8, 57.8 → 57.8, 57.8, 57.8 | 57.8, 57.8 → 57.8, 57.8, 57.8 | 0.65, 0.63 → 0.17, 0.16, 0.16 | 0.15, 0.16 → 0.26, 0.26, 0.26 | 56, 63 → 70, 69, 69 | 603, 627 → 648, 603, 809 |
| 1280×800 at 60 | 57.8, 57.9 → 57.6, 57.7, 57.6 | 57.8, 57.9 → 57.6, 57.7, 57.6 | 0.49, 0.46 → 0.16, 0.17, 0.17 | 0.10, 0.10 → 0.15, 0.15, 0.16 | 45, 45 → 55, 55, 55 | 605, 403 → 404, 606, 606 |
| 1920×1080 at 30 | 29.5, 29.1 → 29.2, 27.4, 28.6 | 29.5, 29.1 → 29.2, 27.4, 28.6 | 0.39, 0.37 → 0.14, 0.13, 0.13 | 0.08, 0.08 → 0.13, 0.12, 0.13 | 62, 56 → 64, 64, 64 | 404, 620 → 405, 607, 607 |
| 1280×800 at 30 | 28.5, 29.6 → 29.6, 29.6, 29.6 | 28.5, 29.6 → 29.6, 29.6, 29.6 | 0.30, 0.30 → 0.15, 0.13, 0.15 | 0.05, 0.05 → 0.09, 0.08, 0.08 | 47, 44 → 49, 50, 50 | 403, 402 → 402, 402, 404 |

The scratch Chrome's screencast sends 57.7–58.0 frames a second at 60 here, and every one reached the video before
and after (source frames = encoded = distinct), so 60 distinct frames a second is out of this bench's reach on either
path.

Linux, a 2-CPU, 4 GB arm64 container (Debian, Chromium, Xvfb; not a cloud machine), one run each:

| Case | Distinct fps | Encoded fps | Host cores | Helper cores | Helper peak RSS MB | Finalize ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1920×1080 at 60 | 57.1 → 59.9 | 57.1 → 59.9 | 0.57 → 0.18 | 0.44 → 0.58 | 61 → 65 | 812 → 803 |
| 1280×800 at 60 | 59.7 → 59.8 | 59.7 → 59.8 | 0.43 → 0.17 | 0.32 → 0.42 | 30 → 32 | 604 → 607 |
| 1920×1080 at 30 | 29.8 → 30.0 | 29.8 → 30.0 | 0.34 → 0.14 | 0.22 → 0.29 | 62 → 65 | 607 → 401 |
| 1280×800 at 30 | 28.2 → 30.0 | 28.2 → 30.0 | 0.28 → 0.15 | 0.15 → 0.21 | 30 → 32 | 404 → 610 |

Finalize times move in steps of about 200 ms (400, 600, 800) between runs on both machines: the bench reads the
recording's status every 200 ms.

The desk (`audit-control-preview.mjs --shared-host --seconds=20 --recording`, Mac), three runs each:

| Run | Preview fps | Recording encoded fps | Recorded distinct fps | Unreadable marker frames | Host and encoder cores | Encoder cores | Encoder peak RSS MB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before 1 | 59.6 | 57.3 | 50.5 | 175 | 1.65 | 0.16 | 53 |
| Before 2 | 59.6 | 49.4 | 44.0 | 176 | 1.69 | 0.14 | 52 |
| Before 3 | 59.6 | 47.3 | 40.6 | 177 | 1.59 | 0.14 | 53 |
| After 1 | 59.6 | 57.7 | 50.9 | 176 | 0.77 | 0.30 | 81 |
| After 2 | 59.6 | 57.6 | 50.8 | 174 | 0.77 | 0.30 | 80 |
| After 3 | 59.6 | 57.9 | 51.0 | 179 | 0.77 | 0.30 | 81 |

Every run, before and after alike, fails the audit's own marker check. Its recording runs with zoom on, the default
since #2256, and while a click's zoom plays (about 2.6 s) the markers the check reads aren't where it reads them.

With zoom off (#2314) each run still read one invalid frame: the agent's pointer glides across the marker row. The
host's own render path does the same (the same helper made to answer `features` with nothing, so the host renders
every picture). With the pointer off too, the check passes:

| Run | Preview fps | Recording encoded fps | Recorded distinct fps | Unreadable marker frames | Longest hold ms | Host and encoder cores | Encoder cores | Encoder peak RSS MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Zoom off, composed 1 | 59.5 | 49.7 | 51.8 | 1 | 167 | 0.71 | 0.24 | 77 |
| Zoom off, composed 2 | 59.6 | 56.7 | 59.5 | 1 | 33 | 0.73 | 0.28 | 69 |
| Zoom off, composed 3 | 59.6 | 58.0 | 59.75 | 1 | 33 | 0.74 | 0.28 | 77 |
| Zoom off, host render | 59.6 | 50.6 | 51.6 | 1 | 317 | 1.06 | 0.16 | 51 |
| Zoom and pointer off, composed 1 | 59.4 | 51.3 | 52.8 | 0 | 233 | 0.69 | 0.25 | 62 |
| Zoom and pointer off, composed 2 | 59.4 | 46.7 | 48.2 | 0 | 33 | 0.66 | 0.22 | 61 |
| Zoom and pointer off, composed 3 | 59.5 | 43.1 | 45.45 | 0 | 33 | 0.64 | 0.21 | 61 |

No run skipped or dropped a frame. With the pointer off more pictures repeat the one before (214–390 held slots
against 96–225), and a held picture isn't encoded again, so encoded fps follows the page, not the encoder.

`scripts/test-recording-composite.ts` passed 20 runs of 20 on the Mac and 20 of 20 in the container.
