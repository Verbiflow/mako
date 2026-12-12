# Mac recording composition

A companion to [the original helper comparison](public-audits/2026-12-11/recording-composite.md).
The original compositor moved JPEGs and small sprites across the pipe.
Two costs remained. Reducing a 2560×1600 moving screencast to 1280×800 took more than a 60 Hz
frame on one CPU. A native recording still sent 4 MB of transparent pixels per 1280×800 frame.

## What runs where

For sequential 4:2:0 browser JPEGs, VideoToolbox supplies full-range luma and chroma. The Mac helper
maps those surfaces and the encoder's pooled BGRA surface as Metal textures. At 1:1 a single pass
does the chroma interpolation and integer conversion. A resize adds two passes over private buffers.
The CPU computes the sampling positions in double precision, including the rounding at libvips strip
boundaries. A reduction clamps between its vertical and horizontal passes. An enlargement runs in
the opposite order and keeps signed intermediate values.

The shader builds off the decode queue. Until it is ready, or if a texture, command or allocation
fails, the helper draws the same frame on the CPU. It also uses the CPU for letterboxing and large
scratch surfaces. Other JPEG formats still use ImageIO. A placement without a new JPEG reuses the
last page, never a previous cursor. The helper waits for Metal to finish before blending sprites or
handing off the surface. The helper reports completed Metal frame count and GPU command time on
stderr. Encoding still requires the hardware H.264 session at quality 85.

For a native recording with pointer events, the helper reads the track in presentation order.
Accelerate copies or scales BGRA straight from the reader's retained pixel buffer into the encoder
pool when the aspect ratio matches. CoreGraphics handles fractional letterboxing. The Mac helper
advertises `overlay: 1` independently of browser composition. Only that version gets format 3
placements without JPEGs in overlay mode. Each timestamp advances the video even if the sprites
are unchanged. Earlier helpers get full RGBA sheets. Both routes use the existing four-picture
limit, and a missing overlay unit fails finalization. No public API or daemon wire changes.

The host checks browser composition support while starting the encoder worker. Previously it started
the helper's separate feature query when the first JPEG arrived. The page recorder waits for its first
write, so a slow query held back the next observation. Under heavy load the pressure fixture's first
packet lasted 567 and 500 ms, while every later packet was at most 267 ms. With the probe moved to
startup the first packet lasted 383 ms and every later packet at most 233 ms. That fixture deliberately
waits 300 ms after the first write, then stops the encoder for 240 ms out of every 245 ms for six seconds.

## Moving text under contention

On an Apple silicon Mac, capture 180 quality-90 JPEGs of scrolling text, moving blocks and fine lines
per viewport with the scratch Chrome fixture in `scripts/prove-recording-composite.ts`. Replay the
same JPEGs with a moving sprite through the helper from `6c44a41591` and the candidate, alternating
order. The zoom varies from 1 to 1.47. The resize run switches among all three source sizes every
20 frames. Submit at 60 Hz with at most four unanswered pictures, then drain and check every sequence.
For native finalization, use a 60 Hz H.264 track of the 2560×1600 fixture, submit the same timestamps
as fast as allowed, and compare RGBA sheets with sprite commands.

Medians of three runs per build. Age is from submission to receipt of an encoded packet, including
pipe time. CPU is helper user plus system time per picture. RSS is helper peak resident memory.
GPU is command time per completed Metal frame, excluding media engines. Throughput includes startup
and drain. Machine load was high and varied during the run. These figures measure how the helper
handled that contention, not typical throughput or glass-to-glass latency.

| Source → output | fps before → after | Age p50/p95 ms before → after | CPU ms before → after | RSS MB before → after | GPU ms |
| --- | --- | --- | --- | --- | --- |
| 1920×1080, same size | 24.6 → 60.0 | 147/367 → 19/54 | 7.50 → 1.93 | 72 → 83 | 0.25 |
| 1920×1080, zoom | 11.0 → 59.9 | 303/624 → 14/40 | 12.84 → 2.12 | 71 → 79 | 0.91 |
| 1728×1080 → 1280×800 | 12.7 → 59.7 | 295/532 → 18/53 | 13.77 → 2.15 | 56 → 69 | 0.76 |
| 2560×1600 → 1280×800 | 7.9 → 60.0 | 407/1053 → 18/59 | 24.56 → 2.33 | 72 → 94 | 1.33 |
| Resize and zoom → 1280×800 | 13.1 → 60.0 | 281/565 → 13/138 | 16.05 → 2.84 | 81 → 81 | 0.87 |
| Native 2560×1600 → 1280×800 | 5.4 → 54.0 | 722/1098 → 29/185 | 30.96 → 4.48 | 310 → 259 | — |

All 6,480 packets arrived in order. Native input for this one 32×32 sprite fell from 737,283,960 to
13,289 bytes for three seconds. More artwork costs more. The browser trades memory for the reduction
in CPU time. Startup and resize still have long tails. The H.264 encoder reported hardware use.
A separate JPEG probe admitted a session requiring hardware, but its hardware-use query returned
an unsupported-property error. These measurements do not attribute a speedup to decoder selection.

## Pixel and recording checks

* In `draw` mode the 52 raw RGB frames of each browser case above plus 52 frames with reused
  JPEGs matched the previous helper byte for byte. Decoding the last encoded run of each case gave
  180 distinct pictures out of 180, including the native overlay.
* Three runs each through ControlRecording with a real three-second MP4, a pointer journal and
  either the previous or new helper produced the same 180 packet timestamps. Median time after
  stop fell from 43.2 to 6.3 seconds under heavier contention than the packet tests. Comparing the
  decoded text crop (360×600 at 100,80) to the same source scaled with Lanczos, aligned by frame
  number, gave 28.8 → 34.5 dB PSNR. Accelerate and CoreGraphics use different filters. Luma improved
  from 27.3 to 33.8 dB and chroma fell by 0.1–0.2 dB.
* Replaying three seconds of the moving Retina JPEGs through ControlRecording at 60 Hz under that
  heavier contention produced 112, 137 and 120 packets with the previous helper and 123, 126 and
  130 with the new one. All recordings finished. Median finalization fell from 19.6 to 6.1 seconds.
  The host still sampled incoming frames under load, so the helper's throughput is not a promise of
  60 distinct pictures per second end to end.

Run `npm run test:recording-composite` with `MAKO_VIDEO_HELPER` pointing at the built helper for
the mixed-size and pointer tests, including a Mac shim that advertises only browser composition.
`npm run test:video-composite-scale` checks the CPU reference against sharp. For a visual comparison
use `npx tsx scripts/prove-recording-composite.ts --helper=/path/to/mako-video` with scratch Chrome.
