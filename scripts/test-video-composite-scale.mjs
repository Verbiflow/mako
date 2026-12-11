#!/usr/bin/env node
// Checks native/video-composite/scale.c, the native helpers' port of sharp's resize, against sharp itself: every
// case must produce the same bytes as `sharp(...).resize(...).extract(...).raw()` on the same decoded picture.
//
// Each picture is a JPEG, as recording frames are. scale.c gets sharp's decode of it; sharp gets the JPEG, as the
// recording renderer gives it today. scale.c is also built for sharp given raw pixels (libvips reduces those in
// differently aligned strips of rows, see MV_RESIZE_ROW_STRIP) and checked against sharp given the decoded pixels.
//
// A helper says whether it reduces exactly (MV_COMPOSITE_REDUCE in composite.h, `reduce` in `mako-video features`),
// and is given reduced pictures only if it does. Built where it doesn't (an architecture other than arm64 and x86-64), each reduce case must go to the
// host's renderer instead (`helperDraws`): that is what this checks there, printing how far scale.c is from sharp for
// the work that would turn it on, without failing on it.
//
// Compiles scale.c with a small C harness into a temporary folder (never the checkout). Timings are printed for
// information only; nothing here asserts on time.
//
//   tsx scripts/test-video-composite-scale.mjs [--cc <compiler>] [--keep]
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { helperDraws } from "../packages/control-runtime/src/video-helper-composite.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const ccIndex = args.indexOf("--cc")
const cc = ccIndex === -1 ? process.env.CC || "cc" : args[ccIndex + 1]
const keep = args.includes("--keep")
const work = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "video-composite-scale-"))

const HARNESS = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include "scale.h"

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

int main(int argc, char **argv) {
  if (argc != 12) return 2;
  int sw = atoi(argv[2]), sh = atoi(argv[3]);
  double hshrink = strtod(argv[4], NULL), vshrink = strtod(argv[5], NULL);
  int left = atoi(argv[6]), top = atoi(argv[7]), ow = atoi(argv[8]), oh = atoi(argv[9]), repeats = atoi(argv[11]);
  size_t source_size = (size_t)sw * sh * 4, out_size = (size_t)ow * oh * 4;
  unsigned char *source = malloc(source_size), *out = malloc(out_size);
  FILE *f = fopen(argv[1], "rb");
  if (!f || fread(source, 1, source_size, f) != source_size) return 3;
  fclose(f);
  int width, height;
  mv_resize_size(sw, sh, hshrink, vshrink, &width, &height);
  double best = 1e9;
  for (int i = 0; i < repeats; i++) {
    double start = now_ms();
    if (mv_resize_region(source, (size_t)sw * 4, sw, sh, hshrink, vshrink, left, top, out, (size_t)ow * 4, ow, oh))
      return 4;
    double took = now_ms() - start;
    if (took < best) best = took;
  }
  f = fopen(argv[10], "wb");
  if (!f || fwrite(out, 1, out_size, f) != out_size) return 5;
  fclose(f);
  printf("%d %d %.3f\n", width, height, best);
  return 0;
}
`

function compile(name, defines) {
  const harness = join(work, "harness.c")
  writeFileSync(harness, HARNESS)
  const binary = join(work, name)
  const dir = join(root, "native/video-composite")
  execFileSync(cc, ["-O2", "-std=c99", "-D_POSIX_C_SOURCE=199309L", "-Wall", "-Wextra", "-Werror", ...defines, "-I",
    dir, join(dir, "scale.c"), harness, "-o", binary, "-lm"], { stdio: "inherit" })
  return binary
}

/** A deterministic picture with noise, gradients and hard edges, round-tripped through JPEG like a screencast frame. */
async function picture(width, height, seed) {
  const rgb = Buffer.alloc(width * height * 3)
  let state = seed >>> 0
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const block = ((x >> 5) + (y >> 4)) & 1
      const text = (x % 97 < 3 || y % 61 < 2) ? 255 : 0
      rgb[i] = block ? Math.floor((x / width) * 255) : text
      rgb[i + 1] = Math.floor(random() * 256)
      rgb[i + 2] = (x * 7 + y * 13) & 255
    }
  }
  const jpeg = await sharp(rgb, { raw: { width, height, channels: 3 } }).jpeg({ quality: 82 }).toBuffer()
  const decoded = await sharp(jpeg).raw().toBuffer()
  const bgra = Buffer.alloc(width * height * 4)
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    bgra[j] = decoded[i + 2]
    bgra[j + 1] = decoded[i + 1]
    bgra[j + 2] = decoded[i]
    bgra[j + 3] = 255
  }
  return { width, height, rgb: decoded, bgra, jpeg }
}

const BACKGROUND = { r: 255, g: 0, b: 255 }

/** sharp's contain: the resized size and where it sits on the canvas, read back from sharp itself. */
async function sharpContain(input, width, height) {
  const { info } = await sharp(input.rgb, { raw: { width: input.width, height: input.height, channels: 3 } })
    .resize(width, height, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const canvas = await sharp(input.rgb, { raw: { width: input.width, height: input.height, channels: 3 } })
    .resize(width, height, { fit: "contain", background: BACKGROUND })
    .raw()
    .toBuffer()
  // The picture's first row and column are the first ones that aren't entirely background.
  const isBar = (offset) => canvas[offset] === 255 && canvas[offset + 1] === 0 && canvas[offset + 2] === 255
  let left = 0
  while (left < width && Array.from({ length: height }, (_, y) => isBar((y * width + left) * 3)).every(Boolean)) left++
  let top = 0
  while (top < height && Array.from({ length: width }, (_, x) => isBar((top * width + x) * 3)).every(Boolean)) top++
  return { resized: { width: info.width, height: info.height }, left, top }
}

/** sharp's pixels for a window of the resized picture: contain on the canvas, then extract from where it sits. */
async function sharpWindow(input, from, canvas, contain, window) {
  const source = from === "jpeg"
    ? sharp(input.jpeg)
    : sharp(input.rgb, { raw: { width: input.width, height: input.height, channels: 3 } })
  return source
    .resize(canvas.width, canvas.height, { fit: "contain", background: BACKGROUND })
    .extract({ ...window, left: window.left + contain.left, top: window.top + contain.top })
    .raw()
    .toBuffer()
}

function runNative(binary, input, shrink, window, repeats) {
  const sourcePath = join(work, `source-${input.width}x${input.height}.bgra`)
  writeFileSync(sourcePath, input.bgra)
  const outPath = join(work, "out.bgra")
  const line = execFileSync(binary, [sourcePath, input.width, input.height, shrink.h, shrink.v, window.left,
    window.top, window.width, window.height, outPath, repeats].map(String), { encoding: "utf8" }).trim()
  const [width, height, ms] = line.split(" ").map(Number)
  return { size: { width, height }, ms, pixels: readFileSync(outPath) }
}

function compare(reference, native, window) {
  let differing = 0, maximum = 0, sum = 0, squares = 0
  for (let i = 0, j = 0; i < reference.length; i += 3, j += 4) {
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(reference[i + c] - native[j + 2 - c])
      if (d) differing++
      maximum = Math.max(maximum, d)
      sum += d
      squares += d * d
    }
    if (native[j + 3] !== 255) differing++
  }
  const count = window.width * window.height * 3
  const psnr = squares ? 10 * Math.log10((255 * 255 * count) / squares) : Infinity
  return { differing, maximum, mean: sum / count, psnr }
}

const binaries = {
  jpeg: compile("harness-jpeg", []),
  raw: compile("harness-raw", ["-DMV_RESIZE_ROW_STRIP=16", "-DMV_RESIZE_ROW_STRIP_FROM_TOP=1"]),
}
/** What a helper built here with this compiler declares: whether it reduces exactly (MV_COMPOSITE_REDUCE). */
function declaredReduce() {
  const probe = join(work, "reduce.c")
  writeFileSync(probe, '#include <stdio.h>\n#include "composite.h"\nint main(void) { printf("%d\\n", MV_COMPOSITE_REDUCE); return 0; }\n')
  execFileSync(cc, ["-I", join(root, "native/video-composite"), probe, "-o", join(work, "reduce")], { stdio: "inherit" })
  return execFileSync(join(work, "reduce")).toString().trim() === "1"
}
const reduce = declaredReduce()
console.log(`MV_COMPOSITE_REDUCE ${reduce ? 1 : 0} here: reduced pictures go ${reduce ? "to the helper" : "to the host's renderer"}`)
const pictures = new Map()
async function input(width, height) {
  const key = `${width}x${height}`
  if (!pictures.has(key)) pictures.set(key, await picture(width, height, width * 31 + height))
  return pictures.get(key)
}

/** Every case: a source, a canvas, a zoom, and the windows of the resized picture to check. */
const cases = []
for (const [w, h] of [[1920, 1080], [1280, 800], [1366, 768], [1279, 799]]) {
  for (const zoom of [1.05, 1.2, 1.37, 1.5, 1.6]) {
    const canvas = { width: Math.round(w * zoom), height: Math.round(h * zoom) }
    cases.push({ name: `enlarge ${w}x${h} zoom ${zoom}`, source: [w, h], canvas, window: { width: w, height: h } })
  }
}
cases.push(
  { name: "reduce 1728x1080 to 1280x800", source: [1728, 1080], canvas: { width: 1280, height: 800 } },
  { name: "reduce 1440x1080 to 800x600", source: [1440, 1080], canvas: { width: 800, height: 600 } },
  { name: "reduce 1920x1080 to 960x540 (exactly 2)", source: [1920, 1080], canvas: { width: 960, height: 540 } },
  { name: "reduce 1920x1080 to 768x432 (2.5)", source: [1920, 1080], canvas: { width: 768, height: 432 } },
  { name: "reduce 1920x1080 into 1280x1000 (bars)", source: [1920, 1080], canvas: { width: 1280, height: 1000 } },
  { name: "reduce 1366x768 into 1280x800 (bars)", source: [1366, 768], canvas: { width: 1280, height: 800 } },
  { name: "reduce 1279x799 into 1000x700 (bars)", source: [1279, 799], canvas: { width: 1000, height: 700 } },
  { name: "reduce 1728x1080 zoom 1.2 of 1280x800", source: [1728, 1080], canvas: { width: 1536, height: 960 },
    window: { width: 1280, height: 800 } },
  // Sizes where a 1/128-pixel position lands exactly on a boundary, so how libvips steps and rounds positions shows.
  { name: "reduce 1075x1075 to 960x960 (boundary positions)", source: [1075, 1075], canvas: { width: 960, height: 960 },
    window: { width: 701, height: 655 } },
  { name: "reduce 1030x1030 to 640x640 (boundary positions)", source: [1030, 1030], canvas: { width: 640, height: 640 },
    window: { width: 517, height: 333 } },
  { name: "reduce 1748x1748 to 1280x1280 (boundary positions)", source: [1748, 1748],
    canvas: { width: 1280, height: 1280 }, window: { width: 1000, height: 999 } },
  // Sizes where fusing (top + 0.5) * shrink - 0.5 into one fma, as libvips's build does, decides a row's mask.
  { name: "reduce 980x980 to 768x768 (fused position)", source: [980, 980], canvas: { width: 768, height: 768 } },
  { name: "reduce 1931x1931 to 832x832 (fused position)", source: [1931, 1931], canvas: { width: 832, height: 832 } },
  { name: "enlarge 1279x799 into 1920x1080 (bars)", source: [1279, 799], canvas: { width: 1920, height: 1080 } },
  { name: "enlarge 1280x800 into 1920x1080 (bars)", source: [1280, 800], canvas: { width: 1920, height: 1080 } },
)

/** Windows: the whole picture, the corners, the right/bottom edge, and odd-sized windows at scattered offsets. */
function windows(resized, size) {
  const list = [{ left: 0, top: 0, width: resized.width, height: resized.height }]
  if (size) {
    const w = Math.min(size.width, resized.width), h = Math.min(size.height, resized.height)
    const right = resized.width - w, bottom = resized.height - h
    list.push({ left: 0, top: 0, width: w, height: h }, { left: right, top: bottom, width: w, height: h },
      { left: Math.floor(right / 2), top: Math.floor(bottom / 3), width: w, height: h },
      { left: Math.floor(right * 0.71), top: Math.floor(bottom * 0.13) + 1, width: w, height: h })
  }
  list.push({ left: 37, top: 11, width: 333, height: 217 },
    { left: resized.width - 129, top: resized.height - 77, width: 129, height: 77 },
    { left: 1, top: resized.height - 1, width: resized.width - 1, height: 1 })
  return list
}

let failures = 0
let rendered = 0
for (const item of cases) {
  const source = await input(...item.source)
  const shrinkValue = Math.max(source.width / item.canvas.width, source.height / item.canvas.height)
  // Where the host sends this picture: to the helper when kept or enlarged, and when reduced (below shrink-on-load's
  // three) only by a helper that declares reduce. A reduction one built here doesn't declare is the host's to render,
  // so scale.c's bytes for it are information only.
  const native = helperDraws({ reduce }, source.jpeg, source, item.canvas)
  const expected = shrinkValue <= 1 || (reduce && shrinkValue < 3)
  if (native !== expected) failures++
  const counts = shrinkValue <= 1 || reduce
  if (!counts) rendered++
  if (native !== expected || !counts)
    console.log(`${native === expected ? "host" : "FAIL"} ${item.name}: ${native ? "goes to the helper" : "is rendered by the host"}` +
      (counts ? "" : "; scale.c against sharp below is for information"))
  const shrink = { h: shrinkValue, v: shrinkValue }
  const contain = await sharpContain(source, item.canvas.width, item.canvas.height)
  const full = runNative(binaries.jpeg, source, shrink, { left: 0, top: 0, width: 1, height: 1 }, 1)
  const embed = { left: Math.trunc((item.canvas.width - full.size.width) / 2),
    top: Math.trunc((item.canvas.height - full.size.height) / 2) }
  const sizeMatches = full.size.width === contain.resized.width && full.size.height === contain.resized.height &&
    embed.left === contain.left && embed.top === contain.top
  if (!sizeMatches && counts) failures++
  console.log(`${sizeMatches ? "ok  " : "FAIL"} ${item.name}: shrink ${shrinkValue.toFixed(6)}, resized ` +
    `${full.size.width}x${full.size.height} at ${embed.left},${embed.top} (sharp ${contain.resized.width}x` +
    `${contain.resized.height} at ${contain.left},${contain.top})`)
  for (const window of windows(contain.resized, item.window)) {
    for (const from of ["jpeg", "raw"]) {
      // From a shrink of 3, sharp decodes a JPEG at reduced size first (scale.h): there's nothing to compare.
      if (from === "jpeg" && shrinkValue >= 3) continue
      const reference = await sharpWindow(source, from, item.canvas, contain, window)
      const run = runNative(binaries[from], source, shrink, window, from === "jpeg" ? 5 : 1)
      const result = compare(reference, run.pixels, window)
      if (result.differing && counts) failures++
      const timing = from === "jpeg" ? ` ${run.ms.toFixed(2)} ms` : ""
      console.log(`  ${result.differing ? (counts ? "FAIL" : "info") : "ok  "} ${from.padEnd(4)} window ${window.width}x${window.height}` +
        ` at ${window.left},${window.top}: ${result.differing} bytes differ` +
        (result.differing ? ` (max ${result.maximum}, mean ${result.mean.toFixed(4)}, PSNR ${result.psnr.toFixed(1)} dB)` : "") +
        timing)
    }
  }
}

if (!keep) rmSync(work, { recursive: true, force: true })
if (failures) {
  console.error(`${failures} comparisons differ from sharp`)
  process.exit(1)
}
console.log(rendered
  ? `scale.c matches sharp byte for byte in every case a helper built here draws; ${rendered} reduce cases go to the host's renderer`
  : "scale.c matches sharp byte for byte")
