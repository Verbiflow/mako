# Control media baseline: capture, encode, recording and live video

December 10, 2026. Phase 1 of the control performance work: what the media pipeline does today, measured, with
nothing changed. Every number comes from one driver, `scripts/bench-control-media.mjs`, which runs the existing
benchmarks and three new probes and writes one JSON file per platform. Run it again unchanged for the
after-measurement, and on a cloud machine with `--inside`.

```sh
# macOS (this Mac): each case under the shared heavy-work lock
node scripts/bench-control-media.mjs --lock --out=<file.json>
# Linux, in Docker with 2 CPUs and 4 GB (the cloud machine's size); the run takes the lock as a whole
node scripts/bench-control-media.mjs --platform=linux --out=<file.json>
# Linux, natively, on a machine with Chromium, Xvfb, FFmpeg and the helper's build dependencies
node scripts/bench-control-media.mjs --inside --out=<file.json>
```

Prerequisites: `npm run build:control-runtime` and `node scripts/build-video-helper.mjs` (the container builds its own
helper), and for the Electron preview on macOS `tsgo -b tsconfig.electron.json && node scripts/build-preload.mjs`.
`--only=<groups>` runs part of the matrix, `--quick` a short one.

## What ran where

| | macOS | Linux |
| --- | --- | --- |
| Machine | Apple M3 Max, 14 cores, shared with other agents' builds and tests | Docker on the same Mac (OrbStack, arm64), cgroup limit 2 CPUs and 4 GB |
| Browser | Chrome for Testing 156, headless, a scratch profile per case | Debian's Chromium, headless, a scratch profile per case, no GPU |
| Encoder | `mako-video` (ScreenCaptureKit + VideoToolbox) | `mako-video` (XDamage + XShm + libyuv + OpenH264), built in the container |
| Load average | 4.5–12 at each case's start (it was 20–37 an hour earlier); each row gives its own | the Mac host's load was 13.2 when the container started; rows give the container's own |

No person's browser, screen or window was captured. Each Chromium is a scratch Chrome for Testing or Chromium with
its own user-data-dir. The ScreenCaptureKit case captures only a window the script opens (`scripts/fixtures/mac-anim.swift`).
Screen Recording was already allowed for the process running it.

The fixture page (`bench-control-capture.mjs`) draws a canvas every frame: six moving blocks, scrolling text, and a
16-bit frame counter as black and white cells along the top. A decoded picture names the page frame it shows, so the
probes measure distinct frames and capture latency from pixels, not from callbacks.

### The commands per row

Each table row is one case. Its exact command is the row's group command with the row's values:

| Group | Command |
| --- | --- |
| Capture, screenshots | `node scripts/bench-control-capture.mjs '{"mode":"cdp","width":W,"height":H,"seconds":8,"scene":"moving\|still"}'` |
| Live video (packets) | `node scripts/bench-control-capture.mjs '{"mode":"video","width":W,"height":H,"fps":F,"seconds":10,"scene":S}'` |
| Recording | `node scripts/bench-control-capture.mjs '{"mode":"recording","width":W,"height":H,"fps":F,"seconds":25,"scene":"moving"}'` (still: 20 s) |
| Helper encode | `node scripts/bench-video-helper-encode.mjs '{"mode":"frames\|frames-recording","width":W,"height":H,"fps":F,"seconds":10}'` |
| macOS window capture | `node scripts/bench-video-helper-encode.mjs '{"mode":"window","width":W/2,"height":H/2,"fps":F,"seconds":10}'` |
| macOS local preview | `node scripts/audit-control-preview.mjs --shared-host --seconds=20 [--recording]` |
| Linux Xvfb helper | `node scripts/bench-video-helper.mjs '{"mode":"helper","width":W,"height":H,"fps":F,"seconds":10}'` |
| Linux machine tab | `node scripts/bench-machine-tab-video.mjs '{"mode":"frames\|extension","width":W,"height":H,"fps":F,"seconds":10}'` |

The driver adds the scratch Chromium's path (`"chrome"`) and the helper's (`"helper"`), and runs the helper through
a wrapper that keeps its stderr so each case reads the helper's own summary (frames, encode p50/p95). The raw JSON,
every field of every case, is kept beside this run's evidence, not in the repository.

## Headline numbers

60 fps cap, moving content, p50 unless marked. Linux tabs the product opens come out 56 px shorter than the window
(1280×744, 1920×1024), so its live video and recordings are at those sizes.

| | macOS 1280×800 | macOS 1920×1080 | Linux 1280×800 | Linux 1920×1080 |
| --- | --- | --- | --- | --- |
| Screencast fps (distinct) | 60.4 (60.4) | 60.2 (60.2) | 60.0 (60.0) | 60.1 (60.0) |
| Page draw → frame at host, p50 / p95 | 24 / 44 ms | 30 / 52 ms | 27 / 31 ms | 47 / 57 ms |
| Screencast over CDP | 237 KB JPEG, 316 KB base64, 156 Mbit/s | 251 KB, 334 KB, 165 Mbit/s | 238 KB, 317 KB, 156 Mbit/s | 251 KB, 335 KB, 165 Mbit/s |
| Screenshot action, jpeg / png (moving page) | 70 / 76 ms | 78 / 80 ms | 67 / 69 ms | 81 / 81 ms |
| Helper encode per frame, p50 / p95 (live, JPEG in) | 7.7 / 7.9 ms | 7.7 / 8.3 ms | 3.0 / 4.6 ms | 2.5 / 4.2 ms |
| Recording: encoded fps / distinct fps | 53.3 / 53.3 | 53.8 / 53.8 | 58.0 / 58.0 | 53.1 / 53.1 |
| Recording: render / pipe / worker wait per frame | 4.8 / 2.4 / 9.0 ms | 5.7 / 4.2 / 12.7 ms | 5.0 / 2.2 / 8.4 ms | 8.0 / 4.5 / 15.8 ms |
| Recording: cores, host / helper / Chromium | 0.54 / 0.19 / 0.60 | 0.68 / 0.38 / 0.83 | 0.55 / 0.37 / 0.69 | 0.61 / 0.46 / 0.89 |
| Recording: peak RSS, host / helper / Chromium | 279 MB / 2.26 GB / 1.20 GB | 296 MB / 3.39 GB / 1.38 GB | 244 / 29 / 1203 MB | 295 / 58 / 1300 MB |
| Live video (packets): shown fps | 55.4 | 56.6 | 58.8 | 58.9 |
| Live video: frame age p50 / p95 | 10.5 / 49.1 ms | 17.7 / 55.9 ms | 2.5 / 17.5 ms | 14.5 / 18.0 ms |
| Live video: bandwidth | 4.70 Mbit/s | 7.68 Mbit/s | 4.47 Mbit/s | 7.88 Mbit/s |
| Live video: first paint / first video frame | 25 / 846 ms | 24 / 716 ms | 42 / 68 ms | 45 / 69 ms |
| Live video: cores, host / helper / Chromium | 0.12 / 0.27 / 0.58 | 0.13 / 0.39 / 0.84 | 0.19 / 0.37 / 0.76 | 0.15 / 0.54 / 0.94 |
| Live video: peak RSS, helper / Chromium | 316 MB / 1.09 GB | 498 MB / 1.29 GB | 26 MB / 1.19 GB | 53 MB / 1.24 GB |
| Local preview (Electron, desk, 1080p): shown fps, click to visible | — | 59.4 fps, 54 ms (p95 58) | not run (no Electron) | not run |
| Native capture: units/s, capture → unit | 640×400 pt window: 58.2, 6.2 ms | 960×540 pt window: 57.9, 6.9 ms | Xvfb screen: 51.3, 4.7 ms | 50.5, 5.8 ms |

Frame age in live video is from the screencast frame's own timestamp to the viewer. That timestamp is set late:
the capture table shows the page drew each frame 27–47 ms before it reached the host, while the timestamp is within a
few milliseconds of arrival. So page draw → viewer is roughly frame age plus 25–45 ms; the remainder is Chromium's
raster, composite and JPEG encode.

## Where the time goes

1. **The recording's per-frame work on the host, and the 16.7 ms slot it must fit.** Each frame is a screencast
   JPEG decoded by sharp with the cursor drawn over it (render: 4.8–8.0 ms at 60 fps), piped to the helper (2.2–4.5 ms),
   behind a worker queue (wait 8.4–15.8 ms). At 1080p60 that misses enough slots that both platforms record 53–54
   distinct fps (Linux reaches 58 at 1280×744). Every encoded frame is a distinct page frame: the loss is skipped
   slots, never repeated pictures. On macOS the helper's VideoToolbox encode of the raw picture adds 12.8 ms at 1080p
   (7.4 ms at 1280×800, against 2.5–3.3 ms for OpenH264 on Linux). The helper's resident memory grows to 2.3–3.4 GB in
   a 25 s recording and 4.5 GB in 10 s of raw 1080p frames (`frames-recording`), where Linux's stays under 61 MB. In
   the Electron desk audit with a recording, the encoder peaked at 3.78 GB and host plus encoder used 1.49 cores.
2. **Chromium's JPEG encode and base64 over CDP.** At 60 fps the screencast is 156–165 Mbit/s of base64 on the
   DevTools socket, 237–251 KB a frame, and the Chromium browser process spends 0.35–0.67 cores making it. On the
   cloud machine's tab, the screencast path puts 32–53% of a core in Chromium's browser process and 15–51% in the
   helper; the tab-capture extension puts 3–5% in the browser process and encodes on the GPU process and extension
   instead (1080p60: whole container 153% against 115%). The screencast's frames are already 27–47 ms old when they
   reach the host.
3. **Screenshots and the encoder's start.** A screenshot costs 34–100 ms in Chromium alone and 44–83 ms through the
   product's action (it takes a PNG, decodes it, and re-encodes JPEG in sharp; a 1080p PNG result is about 600 KB of
   base64). On Linux, the product's screenshot of a still page hangs: the 8th JPEG and the first PNG timed out after
   30 s on both sizes. Diagnosed since: the agent's tab is a hidden background tab there, and a headless background tab
   with nothing changing gives no frame to capture; a tab in its own window or in the foreground screenshots in
   18–52 ms every time. It is recorded here as the baseline, not worked around. On macOS, live video's first decoded frame comes 616–1061 ms
   after a viewer joins (VideoToolbox's session start), against 58–81 ms on Linux; the poster paints in 23–25 ms
   meanwhile. The Mac helper's `frames` mode also refuses 9–12% of 60 fps slots because it hasn't taken the previous
   picture yet; Linux's refuses none.

Smaller costs, measured: base64 decode of a frame in Node is under 0.1 ms; sharp's JPEG decode of one frame is
3.4–5.4 ms; idle waits are not a cost anywhere measured (still pages and windows cost 0–0.04 cores on every path).
Capture itself is cheap where it is native: ScreenCaptureKit plus VideoToolbox on a window costs 0.04–0.09 cores, and
XDamage plus XShm on Xvfb reads a frame in 0.4–0.8 ms.

## Tables

### macOS: capture (cdp)

| Size, scene | Screencast fps (distinct) | Gap p50/p95 ms | Draw→host p50/p95 ms | JPEG KB (base64 KB) | CDP Mbit/s | sharp decode p50 ms | Chromium cores / RSS MB (browser) | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800 moving | 60.4 (60.4) | 16.6 / 19.8 | 24.0 / 44.3 | 237 (316) | 156 | 3.4 | 0.52 / 1291 (0.35 / 267) | 9.3 |
| 1280×800 still | 0.0 (0.0) | — / — | — / — | 0 (0) | 0 | — | 0.01 / 1266 (0.00 / 264) | 8.7 |
| 1920×1080 moving | 60.2 (60.2) | 16.6 / 21.4 | 29.5 / 52.3 | 251 (334) | 165 | 4.7 | 0.80 / 1072 (0.63 / 226) | 7.0 |
| 1920×1080 still | 0.0 (0.0) | — / — | — / — | 0 (0) | 0 | — | 0.00 / 1274 (0.00 / 268) | 9.1 |

### macOS: screenshots (ms p50/p95, KB)

| Size, scene | CDP JPEG q80 | CDP JPEG q90 | CDP PNG optimizeForSpeed | CDP PNG | Action jpeg (end to end) | Action png (end to end) |
| --- | --- | --- | --- | --- | --- | --- |
| 1280×800 moving | 67 / 69, 184 KB | 67 / 68, 240 KB | 67 / 71, 319 KB | 82 / 85, 278 KB | 70 / 76, 234 KB | 76 / 82, 323 KB |
| 1280×800 still | 35 / 51, 186 KB | 35 / 52, 241 KB | 48 / 53, 337 KB | 51 / 57, 289 KB | 44 / 58, 249 KB | 44 / 61, 332 KB |
| 1920×1080 moving | 67 / 69, 212 KB | 68 / 80, 250 KB | 83 / 85, 343 KB | 100 / 114, 277 KB | 78 / 82, 180 KB | 80 / 84, 608 KB |
| 1920×1080 still | 34 / 52, 203 KB | 34 / 51, 258 KB | 34 / 54, 351 KB | 66 / 69, 292 KB | 49 / 63, 179 KB | 51 / 74, 609 KB |

### macOS: live video, ControlVideoPacket path (BrowserVideo → helper → in-process viewer)

| Size, cap, scene | Sent size | Shown fps | Frame age p50/p95 ms | Gap p95 ms | Mbit/s | First paint / first video ms | Helper encode p50/p95 ms | Host / helper / Chromium cores, RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving | 1280x800 | 29.8 | 14.4 / 58.8 | 79.7 | 2.43 | 24 / 1061 | 7.8 / 8.1 | 0.12 / 146; 0.15 / 230; 0.58 / 1259 | 7.1 |
| 1280×800, 60, moving | 1280x800 | 55.4 | 10.5 / 49.1 | 24.1 | 4.70 | 25 / 846 | 7.7 / 8.0 | 0.12 / 159; 0.27 / 316; 0.58 / 1092 | 7.5 |
| 1920×1080, 30, moving | 1920x1080 | 30.0 | 22.6 / 41.8 | 77.5 | 4.92 | 25 / 616 | 7.6 / 8.3 | 0.12 / 165; 0.20 / 405; 0.86 / 1286 | 6.9 |
| 1920×1080, 60, moving | 1920x1080 | 56.6 | 17.7 / 55.9 | 24.6 | 7.68 | 24 / 716 | 7.8 / 8.3 | 0.13 / 169; 0.39 / 498; 0.84 / 1290 | 7.8 |
| 1280×800, 30, still | 1280x800 | 0.0 | — / — | — | 0.00 | 23 / 628 | 47.4 / 47.4 | 0.01 / 120; 0.00 / 45; 0.01 / 1239 | 7.2 |

### macOS: recording (product `recording`, idle kept, MP4 decoded)

| Size, cap, scene | Video size | Encoded fps | Changed-pixel fps | Distinct fixture fps | Longest hold (frames) | Skipped / unchanged slots | Render / pipe / worker-wait ms per frame | Helper encode p50/p95 ms | Mbit/s | Finalize ms | Host / helper / Chromium cores, RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving | 1280x800 | 27.9 | 27.9 | 27.9 | 1 | 1 / 52 | 4.3 / 1.9 / 8.7 | 7.3 / 10.6 | 21.9 | 619 | 0.33 / 269; 0.10 / 1203; 0.58 / 1274 | 10.1 |
| 1280×800, 60, moving | 1280x800 | 53.3 | 53.3 | 53.3 | 1 | 72 / 97 | 4.8 / 2.4 / 9.0 | 7.4 / 11.4 | 43.6 | 813 | 0.54 / 279; 0.19 / 2259; 0.60 / 1204 | 11.7 |
| 1920×1080, 30, moving | 1920x1080 | 28.2 | 28.2 | 28.2 | 1 | 11 / 34 | 6.1 / 4.9 / 13.6 | 12.9 / 15.7 | 19.9 | 826 | 0.43 / 283; 0.20 / 1412; 0.85 / 1276 | 10.4 |
| 1920×1080, 60, moving | 1920x1080 | 53.8 | 53.8 | 53.8 | 1 | 59 / 97 | 5.7 / 4.2 / 12.7 | 12.8 / 16.1 | 41.2 | 1208 | 0.68 / 296; 0.38 / 3390; 0.83 / 1378 | 8.4 |
| 1280×800, 60, still | 1280x800 | 1.1 | 0.6 | 0.0 | 22 | 76 / 1110 | 3.9 / 2.3 / 6.7 | 7.3 / 11.0 | 0.1 | 402 | 0.04 / 192; 0.00 / 192; 0.01 / 1255 | 5.6 |

### macOS: helper encode alone (bench-video-helper-encode.mjs)

| Mode, size, cap | Units/s | Slots skipped (helper busy) | Submit→unit p50/p95 ms | Helper encode p50/p95 ms | Mbit/s | Helper cores / RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- |
| frames, 1280×800, 30 | 25.3 | 35 of 301 | 15.6 / 58.3 | 7.9 / 12.0 | 2.09 | 0.18 / 422 | 10.5 |
| frames, 1280×800, 60 | 51.3 | 62 of 601 | 14.7 / 19.0 | 7.7 / 7.9 | 4.26 | 0.27 / 473 | 9.5 |
| frames-recording, 1280×800, 60 | 51.9 | 54 of 602 | 10.1 / 12.6 | 7.3 / 7.5 | 4.56 | 0.28 / 2409 | 9.0 |
| frames, 1920×1080, 30 | 27.0 | 17 of 301 | 16.0 / 52.9 | 7.6 / 8.0 | 2.17 | 0.22 / 619 | 11.9 |
| frames, 1920×1080, 60 | 52.3 | 52 of 601 | 15.9 / 27.8 | 7.7 / 8.3 | 3.96 | 0.38 / 658 | 9.2 |
| frames-recording, 1920×1080, 60 | 51.0 | 65 of 601 | 18.8 / 66.0 | 12.8 / 13.0 | 3.23 | 0.53 / 4470 | 9.9 |

### macOS: ScreenCaptureKit + VideoToolbox on the script's own window

| Window (points), cap, scene | Sent size | Units/s | Capture→unit p50/p95 ms | Helper encode p50/p95 ms | Mbit/s | Helper cores / RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 640×400, 30, moving | 1280x864 | 29.7 | 6.1 / 26.3 | 6.0 / 6.3 | 0.28 | 0.04 / 169 | 9.1 |
| 640×400, 60, moving | 1280x864 | 58.2 | 6.2 / 34.0 | 6.0 / 6.2 | 0.55 | 0.06 / 177 | 8.1 |
| 960×540, 30, moving | 1920x1144 | 29.3 | 6.9 / 29.6 | 6.9 / 7.2 | 0.30 | 0.05 / 173 | 10.1 |
| 960×540, 60, moving | 1920x1144 | 57.9 | 6.9 / 29.8 | 6.8 / 7.2 | 0.63 | 0.09 / 172 | 8.8 |
| 640×400, 30, still | — | 0.0 | — / — | 42.4 / 42.4 | 0.00 | 0.03 / 177 | 7.9 |

### macOS: local preview through the Electron viewer (audit-control-preview.mjs, desk path, 1920×1080 fixture, one 288×162 viewer)

- **desk**, 20 s, load 7.2: shown 59.4 fps, gaps p50/p95 16.7 / 19.8 ms, click/type/scroll to visible p50 54 / 43 / 55 ms (p95 58 / 50 / 74), host reads 20 (bytes over the host link 164160), viewer cores renderer/GPU/browser 0.11 / 0.26 / 0.09, host+encoder 0.01 cores / 0.16 GB peak RSS, encoder 0.00 cores / 0.00 GB.
- **desk+recording**, 20 s, load 5.6: shown 59.4 fps, gaps p50/p95 16.6 / 19.7 ms, click/type/scroll to visible p50 41 / 34 / 47 ms (p95 50 / 45 / 54), host reads 20 (bytes over the host link 163720), viewer cores renderer/GPU/browser 0.11 / 0.30 / 1.25, host+encoder 1.49 cores / 4.08 GB peak RSS, encoder 0.42 cores / 3.78 GB. Recording: 1111 frames in 21.4 s = 51.8 encoded fps, 1110 changed-pixel frames, distinct fixture markers 54.3 fps (longest hold 67 ms), render / pipe / worker-wait 6.4 / 3.4 / 10.5 ms per frame, max queued 45 frames.

### Linux: capture (cdp)

| Size, scene | Screencast fps (distinct) | Gap p50/p95 ms | Draw→host p50/p95 ms | JPEG KB (base64 KB) | CDP Mbit/s | sharp decode p50 ms | Chromium cores / RSS MB (browser) | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800 moving | 60.0 (60.0) | 16.7 / 20.2 | 26.8 / 30.8 | 238 (317) | 156 | 3.6 | 0.81 / 1207 (0.44 / 235) | 0.9 |
| 1280×800 still | 0.0 (0.0) | — / — | — / — | 0 (0) | 0 | — | 0.01 / 1158 (0.00 / 232) | 1.0 |
| 1920×1080 moving | 60.1 (60.0) | 16.6 / 22.0 | 47.2 / 56.9 | 251 (335) | 165 | 5.3 | 1.27 / 1279 (0.67 / 245) | 0.5 |
| 1920×1080 still | 0.0 (0.0) | — / — | — / — | 0 (0) | 0 | — | 0.01 / 1189 (0.01 / 239) | 1.7 |

### Linux: screenshots (ms p50/p95, KB)

| Size, scene | CDP JPEG q80 | CDP JPEG q90 | CDP PNG optimizeForSpeed | CDP PNG | Action jpeg (end to end) | Action png (end to end) |
| --- | --- | --- | --- | --- | --- | --- |
| 1280×800 moving | 68 / 90, 188 KB | 76 / 87, 244 KB | 85 / 88, 304 KB | 96 / 96, 260 KB | 67 / 99, 247 KB | 69 / 79, 315 KB |
| 1280×800 still | 36 / 58, 188 KB | 48 / 56, 242 KB | 45 / 55, 315 KB | 43 / 52, 259 KB | timed out after 8 shots (30009 ms) | timed out after 1 shots (30005 ms) |
| 1920×1080 moving | 91 / 102, 206 KB | 98 / 109, 254 KB | 98 / 108, 324 KB | 171 / 178, 258 KB | 81 / 114, 179 KB | 81 / 90, 592 KB |
| 1920×1080 still | 40 / 55, 205 KB | 45 / 55, 257 KB | 49 / 56, 332 KB | 66 / 80, 263 KB | timed out after 7 shots (30025 ms) | timed out after 1 shots (30001 ms) |

### Linux: live video, ControlVideoPacket path (BrowserVideo → helper → in-process viewer)

| Size, cap, scene | Sent size | Shown fps | Frame age p50/p95 ms | Gap p95 ms | Mbit/s | First paint / first video ms | Helper encode p50/p95 ms | Host / helper / Chromium cores, RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving | 1280x744 | 30.0 | 11.5 / 14.4 | 37.2 | 2.27 | 30 / 58 | 2.4 / 4.3 | 0.07 / 146; 0.17 / 26; 0.67 / 1187 | 1.9 |
| 1280×800, 60, moving | 1280x744 | 58.8 | 2.5 / 17.5 | 21.1 | 4.47 | 42 / 68 | 2.1 / 4.8 | 0.19 / 130; 0.37 / 26; 0.76 / 1193 | 1.9 |
| 1920×1080, 30, moving | 1920x1024 | 29.8 | 10.4 / 13.5 | 36.5 | 4.64 | 51 / 81 | 2.8 / 4.5 | 0.13 / 127; 0.26 / 53; 0.93 / 1253 | 0.6 |
| 1920×1080, 60, moving | 1920x1024 | 58.9 | 14.5 / 18.0 | 21.0 | 7.88 | 45 / 69 | 2.5 / 4.2 | 0.15 / 140; 0.54 / 53; 0.94 / 1242 | 0.9 |
| 1280×800, 30, still | 1280x744 | 0.0 | — / — | — | 0.00 | 46 / 69 | 4.9 / 4.9 | 0.00 / 90; 0.00 / 23; 0.01 / 1150 | 2.1 |

### Linux: recording (product `recording`, idle kept, MP4 decoded)

| Size, cap, scene | Video size | Encoded fps | Changed-pixel fps | Distinct fixture fps | Longest hold (frames) | Skipped / unchanged slots | Render / pipe / worker-wait ms per frame | Helper encode p50/p95 ms | Mbit/s | Finalize ms | Host / helper / Chromium cores, RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving | 1280x744 | 29.8 | 29.8 | 29.8 | 1 | 0 / 6 | 4.1 / 1.5 / 6.1 | 2.9 / 5.0 | 12.7 | 406 | 0.34 / 237; 0.17 / 29; 0.66 / 1194 | 1.7 |
| 1280×800, 60, moving | 1280x744 | 58.0 | 58.0 | 58.0 | 1 | 3 / 46 | 5.0 / 2.2 / 8.4 | 2.9 / 5.7 | 29.0 | 606 | 0.55 / 244; 0.37 / 29; 0.69 / 1203 | 1.9 |
| 1920×1080, 30, moving | 1920x1024 | 29.6 | 29.6 | 29.6 | 1 | 0 / 9 | 5.5 / 3.3 / 9.7 | 3.1 / 5.0 | 10.5 | 402 | 0.43 / 279; 0.25 / 58; 0.91 / 1266 | 1.9 |
| 1920×1080, 60, moving | 1920x1024 | 53.1 | 53.1 | 53.1 | 2 | 3 / 170 | 8.0 / 4.5 / 15.8 | 3.3 / 31.9 | 24.1 | 604 | 0.61 / 295; 0.46 / 58; 0.89 / 1300 | 2.0 |
| 1280×800, 60, still | 1280x744 | 1.1 | 1.1 | 0.0 | 22 | 0 / 1183 | 1.6 / 5.5 / 8.2 | 3.3 / 4.5 | 0.1 | 403 | 0.05 / 148; 0.01 / 29; 0.01 / 1149 | 1.8 |

### Linux: helper encode alone (bench-video-helper-encode.mjs)

| Mode, size, cap | Units/s | Slots skipped (helper busy) | Submit→unit p50/p95 ms | Helper encode p50/p95 ms | Mbit/s | Helper cores / RSS MB | Load |
| --- | --- | --- | --- | --- | --- | --- | --- |
| frames, 1280×800, 30 | 28.0 | 0 of 301 | 10.6 / 15.3 | 4.6 / 7.3 | 2.30 | 0.37 / 27 | 2.5 |
| frames, 1280×800, 60 | 56.0 | 0 of 601 | 7.1 / 9.5 | 3.0 / 4.6 | 4.60 | 0.46 / 27 | 2.2 |
| frames-recording, 1280×800, 60 | 57.1 | 1 of 601 | 6.9 / 10.2 | 3.0 / 4.8 | 1.36 | 0.35 / 30 | 2.7 |
| frames, 1920×1080, 30 | 28.6 | 0 of 301 | 12.1 / 15.6 | 4.3 / 6.6 | 2.85 | 0.46 / 56 | 2.6 |
| frames, 1920×1080, 60 | 57.2 | 0 of 601 | 6.7 / 10.3 | 2.5 / 4.2 | 5.56 | 0.55 / 56 | 2.3 |
| frames-recording, 1920×1080, 60 | 57.1 | 1 of 601 | 6.4 / 11.0 | 2.5 / 4.0 | 1.27 | 0.41 / 61 | 2.1 |

### Linux: native helper on Xvfb (bench-video-helper.mjs, XDamage+XShm+libyuv+OpenH264)

| Screen, cap, scene | Units/s | Capture→unit p50/p95 ms | Helper capture / encode p50 ms | kbit/s | Helper % of a core | Container % | Every unit decoded |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving | 26.6 | 5.1 / 8.5 | 0.36 / 4.28 | 2205 | 17.8 | 23.6 | 314 of 314 |
| 1280×800, 60, moving | 51.3 | 4.7 / 8.3 | 0.37 / 3.65 | 4196 | 34.5 | 45.6 | 610 of 610 |
| 1920×1080, 30, moving | 26.8 | 8.3 / 12.6 | 0.80 / 6.07 | 2937 | 33.4 | 42.9 | 321 of 321 |
| 1920×1080, 60, moving | 50.5 | 5.8 / 7.7 | 0.64 / 4.34 | 4886 | 43.0 | 56.4 | 605 of 605 |
| 1280×800, 30, still | 0.0 | — | 2.58 / 7.63 | 0 | 0.0 | 0.0 | 1 of 1 |

### Linux: cloud machine tab, screencast→helper (`frames`) vs tab-capture extension + WebCodecs (bench-machine-tab-video.mjs)

| Window, cap, scene, path | Sent size | fps | Capture→viewer p50/p95 ms | kbit/s | First paint / first video ms | Container % | Host % | Chromium browser % | GPU process % | Renderer % | Extension % | Other (helper) % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800, 30, moving, frames | 1280x656 | 30.1 | 9.4 / 13.2 | 1997 | 48 / 73 | 86.2 | 9.6 | 34.4 | 11.9 | 15.0 | 0.0 | 15.3 |
| 1280×800, 30, moving, extension | 1280x712 | 30.1 | 4.0 / 6.0 | 2192 | 44 / 148 | 61.8 | 1.4 | 2.7 | 27.3 | 16.2 | 14.5 | 0.0 |
| 1280×800, 60, moving, frames | 1280x656 | 59.9 | 2.5 / 4.7 | 4008 | 63 / 88 | 96.0 | 11.2 | 32.0 | 10.4 | 13.5 | 0.0 | 28.9 |
| 1280×800, 60, moving, extension | 1280x712 | 60.1 | 3.0 / 4.0 | 4377 | 44 / 120 | 74.8 | 2.1 | 4.1 | 28.9 | 14.3 | 25.5 | 0.0 |
| 1920×1080, 30, moving, frames | 1920x936 | 30.1 | 10.6 / 14.2 | 4298 | 72 / 108 | 122.9 | 10.6 | 53.2 | 17.4 | 16.4 | 0.0 | 24.7 |
| 1920×1080, 30, moving, extension | 1920x992 | 30.0 | 4.0 / 6.0 | 4511 | 41 / 191 | 80.6 | 1.2 | 2.8 | 38.4 | 17.1 | 21.0 | 0.0 |
| 1920×1080, 60, moving, frames | 1920x936 | 59.6 | 3.9 / 9.2 | 7876 | 24 / 49 | 152.6 | 13.3 | 52.5 | 17.8 | 17.6 | 0.0 | 51.2 |
| 1920×1080, 60, moving, extension | 1920x992 | 60.1 | 4.0 / 5.0 | 7265 | 56 / 181 | 115.0 | 1.9 | 4.5 | 52.9 | 16.3 | 39.1 | 0.0 |
| 1280×800, 30, static, frames | 1280x656 | 0.0 | — / — | 0 | 44 / 65 | 2.1 | 0.5 | 1.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| 1280×800, 30, static, extension | 1280x712 | 0.0 | — / — | 0 | 41 / 126 | 2.9 | 0.0 | 1.4 | 1.0 | 0.0 | 0.0 | 0.0 |

## What wasn't measured, and why

- **Live video through the gateway (the cloud relay hop).** Not measured. Carrying a `media-watch` stream through the
  local gateway (recipe process `gateway`) needs a host enrolled to it as a signed-in account's device, and a client
  that speaks `media-watch` and `media-ack` on the same account. No script in this repository does either; the
  tooling that signs in and enrolls a desktop against a gateway lives with the hosted service, outside it. The relay
  forwards each media message unread, so its cost is a network hop plus its own forwarding; it needs its own
  harness. The live-video rows here are the ControlVideoPacket stream as the host makes it, to an in-process viewer,
  with no network.
- **The direct-CDP preview path on macOS** (`audit-control-preview.mjs --direct`). Its fixture is served from a
  loopback HTTP server, and Chrome for Testing on this Mac never reached one: navigation to `127.0.0.1` hung before any
  request arrived, while a `data:` URL loaded. The probes here use a `data:` URL for that reason. The driver runs the
  case with `MAKO_BENCH_DIRECT=1` where loopback works.
- **The local preview on Linux.** The Electron viewer doesn't run in the container. A cloud machine's viewers are
  remote, so its previews are the live-video rows.
- **WebCodecs encode time per frame.** Neither the machine browser's capture extension nor the desktop's live video
  page reports it; the extension's rows give capture → viewer latency (4 ms p50) and its processes' CPU instead. The
  desktop app's own WebCodecs live video (desk pages and app windows, macOS) needs the app's live-video page and
  wasn't measured.
- **The tab-capture extension on macOS.** It is the cloud machine's path (the machine's own Chromium); on a Mac the
  desk's pages are painted from the window's own capture, which the desk audit measures (59.4 fps, the host read 20
  times in 20 s and carried 164 KB).
- **Frame age for the desk preview.** Its frames no longer cross the host, so the audit reports shown fps, frame gaps
  and input to visible, not capture → viewer age.
- **GPU and media-engine time.** Process CPU is sampled; VideoToolbox's and Chromium's GPU work are not. RSS is
  per process as `ps` and `/proc` report it, summed per group; shared pages can count twice, and on macOS a process's
  RSS includes the IOSurfaces it maps.
- **Two macOS cases in the first run** (CDP capture 1280×800 moving, window 960×540 at 30) were killed while they
  waited on the heavy-work lock behind other agents' jobs; the driver's timeout then counted that wait. Both were run
  again by `--only=cdp,window` (the timeout now leaves time for the lock), and the tables use the rerun's rows for
  those groups. The two Linux CDP rows at 1280×800 likewise come from a `--only=cdp` rerun made after the draw → host
  latency was added to the probe.
