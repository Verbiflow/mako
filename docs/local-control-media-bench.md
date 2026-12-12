# Measuring control media

The matrix uses a scratch Chromium profile and a canvas fixture. On macOS it looks for Chrome for Testing in
Playwright's cache. Set `MAKO_BENCH_CHROME` to another test binary or `MAKO_BENCH_PORT` to reserve a debugging port.
The window case opens its own animated window. Run the checks with Node 24, FFmpeg and FFprobe on PATH.

```sh
npm run build:control-runtime
node scripts/build-video-helper.mjs --require
node --test scripts/test-bench-control-media.mjs
node scripts/bench-control-media.mjs --only=cdp,video,recording,encode --quick --lock --out=results.json
```

Drop `--quick` for both 1280×800 and 1920×1080 and both frame rates. On a Mac, `--lock` serializes each case
with other work taking the same lock. Keep the source revision, Chromium, dimensions and load comparable across
runs. Run twice or more, alternating revision order. Compare per-run percentiles and inspect each failure in the
JSON. A failed case sets a nonzero exit code. The next cases still run.

For Linux use `--platform=linux` for a disposable Docker container or `--inside` in an isolated Linux environment
with the native dependencies in `scripts/build-video-helper.mjs`. Set `MAKO_BENCH_BINARY` to an absolute path to
measure a prebuilt helper. The extra Linux groups are `xvfb` and `tab`. Run those only in a disposable environment
because they use fixed paths in /tmp. The Mac groups `window` and `preview` exercise ScreenCaptureKit and the desk
audit. The latter needs a built Electron desk. Set `MAKO_BENCH_DIRECT=1` to include the direct CDP audit.

## Reading a run

- The 16-bit fixture counter changes on every animation frame. Each bit has its inverse directly below it.
  A blank or unreadable marker fails verification. Distinct fps counts each counter once, even if the stream
  goes backwards. A moving stream with backward counters is a failed case. A still scene can send nothing
  after its first picture. The recording also counts changes to decoded pixels, which compression can cause
  on repeated content.
- CDP reports the time from the page drawing the counter to the host receiving it. The compositor timestamp
  has a separate distribution. Live video records the arrival of encoded units at an in-process receiver,
  including the capture timestamp's age. Display, network and decoder latency are outside this measurement.
  The decoder uses the warm-up key frame and checks every unit after timing ends. Compare source timestamp,
  packet sequence and decoded counter regressions separately.
- The recording uses the product path, including finalization. Compare the receipt, the helper's summary,
  decoded frames and timeline. The timeline separates render, pipe and worker wait. The worker can overlap
  rendering with writes, so adding the durations overstates elapsed time.
- The encoder-only cases submit JPEG or raw RGB pictures. RGB provides a reference for the input volume
  before native recording composition. The slot count includes missed deadlines and slots skipped when
  the helper was busy. The helper summary counts all units including drain. The rate counts units received
  within the requested window. Check the submitted, missing, drained and write error counts.
- CPU is CPU seconds per wall second. Each group's process count is the number of distinct sampled PIDs.
  RSS is the peak sum across the group and can double count shared pages. A worker samples independently
  every 500 ms. Short processes can escape sampling and the final partial interval of an exited process
  is lost. Host CPU includes the worker. Chromium's GPU process uses CPU even with software rendering.
  Inspect the renderer and feature status alongside the encoder in use. These numbers do not measure
  GPU utilization.

For a standalone capture, pass one JSON object as the argument to `scripts/bench-control-capture.mjs`.
On machines without FFmpeg set `exportVideo` to true in that object and `MAKO_BENCH_SAVE_VIDEO` to a fresh
output file per run. Keep the JSON and media together. The capture is unverified until decoded. For a recording,
call `decodeVideo(file, width)` from `scripts/lib/bench-media-frames.mjs` with the fixture width. For live video
take `scale`, `packets`, `warmup` and `elapsed` from `decodeWindow` and use
`distinctness(decodeCounters(file, scale, packets).slice(warmup), elapsed)`.
