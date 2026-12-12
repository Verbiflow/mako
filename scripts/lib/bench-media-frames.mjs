// Decode only after the timed window. Live units include warm-up so the decoder sees their key frame.
import { execFileSync } from "node:child_process"

export function spread(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = p => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 10) / 10 : null
  return { p50: at(0.5), p95: at(0.95), max: at(1) }
}

// The lower half of every cell is the inverse of the upper half. Blank or cropped strips fail this check.
export function counter(data, width, height) {
  let value = 0
  for (let bit = 0; bit < 16; bit++) {
    const x = Math.floor((bit + 0.5) * width / 16)
    const top = data[Math.floor(height / 4) * width + x]
    const bottom = data[Math.floor(3 * height / 4) * width + x]
    if (Math.abs(top - bottom) < 128) return null
    value = (value << 1) | Number(top > bottom)
  }
  return value
}

export function distinctness(counters, seconds) {
  let held = 0, longestHold = 0, previous, invalid = 0, regressions = 0
  const seen = new Set()
  for (const value of counters) {
    if (value === null) {
      invalid++
      continue
    }
    if (value < previous) regressions++
    held = value === previous ? held + 1 : 1
    longestHold = Math.max(longestHold, held)
    previous = value
    seen.add(value)
  }
  return { frames: counters.length, invalid, regressions, uniqueCounters: seen.size, distinctFps: Math.round(seen.size * 10 / seconds) / 10, longestHoldFrames: longestHold }
}

// Convert the helper's avcC and length-prefixed units to Annex B for FFmpeg.
export function annexB(packets) {
  const parts = []
  const prefix = Buffer.from([0, 0, 0, 1])
  for (const packet of packets) {
    if (packet.kind === "key") {
      const config = Buffer.from(packet.description)
      let i = 6
      for (let count = config[5] & 31; count > 0; count--) {
        const size = config.readUInt16BE(i)
        parts.push(prefix, config.subarray(i + 2, i + 2 + size))
        i += 2 + size
      }
      for (let count = config[i++]; count > 0; count--) {
        const size = config.readUInt16BE(i)
        parts.push(prefix, config.subarray(i + 2, i + 2 + size))
        i += 2 + size
      }
    }
    const bytes = Buffer.from(packet.data)
    for (let at = 0; at < bytes.length;) {
      const size = bytes.readUInt32BE(at)
      if (!size || at + 4 + size > bytes.length) throw new Error("Invalid live NAL size")
      parts.push(prefix, bytes.subarray(at + 4, at + 4 + size))
      at += 4 + size
    }
  }
  return Buffer.concat(parts)
}

export function decodeCounters(file, scale, expected) {
  const width = Math.round(512 * scale / 2) * 2, height = Math.max(4, Math.round(24 * scale / 2) * 2)
  const raw = execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-fps_mode", "passthrough", "-an", "-vf", `crop=${width}:${height}:0:0,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 128 * 1024 * 1024 })
  const bytes = width * height
  if (raw.length !== expected * bytes) throw new Error(`Decoded ${raw.length / bytes} frames, expected ${expected}`)
  return Array.from({ length: expected }, (_, i) => counter(raw.subarray(i * bytes), width, height))
}

/**
 * The MP4 decoded at its own frame times (no rate conversion): frames, frames whose pixels differ from the one before
 * (an MD5 of each decoded frame), and distinct fixture counters read from the cell strip.
 */
export function decodeVideo(file, width) {
  const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-count_frames", "-show_entries", "stream=nb_read_frames,width,height,avg_frame_rate,r_frame_rate,codec_name,duration", "-of", "json", file], { encoding: "utf8" }))
  const stream = probe.streams[0]
  const md5 = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-fps_mode", "passthrough", "-an", "-f", "framemd5", "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  const hashes = md5.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1).trim())
  let changed = 0, last
  for (const hash of hashes) {
    if (hash === last) continue
    changed++
    last = hash
  }
  const counters = decodeCounters(file, stream.width / width, Number(stream.nb_read_frames))
  if (hashes.length !== counters.length) throw new Error("Frame counts disagree")
  const duration = Number(stream.duration)
  return {
    codec: stream.codec_name, size: `${stream.width}x${stream.height}`, durationS: round(duration, 2),
    encodedFps: round(Number(stream.nb_read_frames) / duration), changedFrames: changed, changedFps: round(changed / duration),
    ...distinctness(counters, duration),
  }
}


// Keep the raw result even for a broken run. Resource samples and the helper's own final counts are independent.
export function caseErrors(result) {
  const errors = []
  const moving = result.scene !== "still"
  if (result.ended) errors.push(result.ended)
  if (result.captured === false) errors.push(result.reason ?? "No capture")
  for (const [name, shot] of Object.entries(result.screenshots ?? {})) {
    if (shot.error) errors.push(`${name} failed: ${shot.error}`)
  }
  if (result.screencast?.regressions) errors.push("Screencast counters moved backwards")
  if (result.sequenceRegressions) errors.push("Video sequences moved backwards")
  if (result.screencast?.unreadable) errors.push("Unreadable screencast counters")
  if (result.screencast && moving && !result.screencast.distinctFps) errors.push("No moving screencast")
  if (result.decoded?.invalid) errors.push("Unreadable video counters")
  if (result.decoded?.regressions) errors.push("Video counters moved backwards")
  if (moving && result.decoded?.uniqueCounters <= 1) errors.push("No moving picture")
  if (result.slots && !result.units) errors.push("No encoded units")
  if (result.writeErrors || result.missingUnits) errors.push("Missing submitted pictures")
  if (result.resources && ["video", "recording", "frames", "frames-recording", "window"].includes(result.mode)) {
    if (!result.resources.groups.helper) errors.push("No helper sampled")
    const summaries = Array.isArray(result.helperSummary) ? result.helperSummary : [result.helperSummary]
    if (!summaries.length || summaries.some(summary => !summary?.frames)) errors.push("Missing helper frame count")
    if (result.mode === "recording" && (result.receipt?.status !== "finished" ||
        result.decoded?.frames !== result.receipt?.encodedFrames ||
        summaries.reduce((sum, summary) => sum + (summary?.frames ?? 0), 0) !== result.decoded?.frames)) {
      errors.push("Check recording status and helper, receipt and decoded frame counts")
    }
  }
  return errors
}
