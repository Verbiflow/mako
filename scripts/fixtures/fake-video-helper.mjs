#!/usr/bin/env node
// Speaks mako-video's protocol for scripts/test-video-helper-protocol.ts: logs each command it reads to
// $FAKE_VIDEO_LOG, answers a 'K' or an 'F' with a key unit, and for window 0 ends at once the way the real helper
// does when it can't capture. A portal source says when its portal answered, as the real helper does. `features`
// prints $FAKE_VIDEO_FEATURES, or fails as a helper too old to know the word does.
import { appendFileSync } from "node:fs"
import { encodeControlVideo } from "../../packages/control-runtime/dist/contracts/control-video.js"

const [source, ...rest] = process.argv.slice(2)
if (source === "features") {
  if (process.env.FAKE_VIDEO_FEATURES === undefined) {
    process.stderr.write("usage: mako-video display|window <id>|frames\n")
    process.exit(64)
  }
  process.stdout.write(`${process.env.FAKE_VIDEO_FEATURES}\n`)
  process.exit(0)
}
appendFileSync(process.env.FAKE_VIDEO_LOG, `${JSON.stringify({ args: [source, ...rest] })}\n`)
if (source === "window" && rest[0] === "0") {
  process.stderr.write("ended: That window is gone\n{\"frames\":0}\n")
  process.exit(0)
}
let sequence = 0
const unit = (key, width = 64, height = 32, tag = ++sequence, capturedAt = Date.now()) => {
  const packet = encodeControlVideo(key
    ? { kind: "key", width, height, sequence: tag, capturedAt, data: Uint8Array.of(0, 0, 0, 1, 0x65), description: Uint8Array.of(1, 0x42, 0, 0x1e, 0xff, 0xe1, 0, 7, 0x67, 0x42, 0x00, 0x0a, 0xf8, 0x41, 0xa2, 1, 0, 4, 0x68, 0xce, 0x38, 0x80) }
    : { kind: "delta", width, height, sequence: tag, capturedAt, data: Uint8Array.of(0, 0, 0, 1, 0x41) })
  const length = Buffer.alloc(4)
  length.writeUInt32BE(packet.byteLength)
  process.stdout.write(Buffer.concat([length, packet]))
}
// A portal answers when it does: $FAKE_PORTAL_ANSWER_MS later, as a loaded desktop's or a person's own answer comes.
const answer = source === "portal" ? Number(process.env.FAKE_PORTAL_ANSWER_MS ?? 0) : 0
if (source !== "frames")
  setTimeout(() => {
    if (source === "portal") process.stderr.write("mako-video: portal started in 1 ms (node 1, no token, cursor embedded)\n")
    unit(true)
  }, answer)
let buffer = Buffer.alloc(0)
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)) {
    const type = String.fromCharCode(buffer[0]), body = buffer.subarray(5, 5 + buffer.readUInt32BE(1))
    buffer = buffer.subarray(5 + body.length)
    const entry = { type, length: body.length }
    if (type === "B") Object.assign(entry, { width: body.readUInt16BE(0), height: body.readUInt16BE(2) })
    if (type === "R") entry.bitrate = body.readUInt32BE(0)
    if (type === "F") Object.assign(entry, { format: body[0], sequence: body.readUInt32BE(1), capturedAt: body.readDoubleBE(5) })
    if (type === "F" && body[0] === 3) {
      // A composed picture: its size, ground, canvas and window, its sprites in order, and its JPEG's length.
      const count = body.readUInt16BE(28)
      Object.assign(entry, {
        width: body.readUInt16BE(13),
        height: body.readUInt16BE(15),
        ground: [...body.subarray(17, 20)],
        canvas: [body.readUInt16BE(20), body.readUInt16BE(22), body.readUInt16BE(24), body.readUInt16BE(26)],
        sprites: Array.from({ length: count }, (_, index) => [body.readUInt32BE(30 + index * 12), body.readInt32BE(34 + index * 12), body.readInt32BE(38 + index * 12)]),
        jpeg: body.readUInt32BE(30 + count * 12),
      })
    }
    if (type === "S") Object.assign(entry, { id: body.readUInt32BE(0), width: body.readUInt16BE(4), height: body.readUInt16BE(6) })
    if (type === "X") entry.id = body.readUInt32BE(0)
    appendFileSync(process.env.FAKE_VIDEO_LOG, `${JSON.stringify(entry)}\n`)
    if (type === "K") unit(true)
    if (type === "F") unit(true, 64, 32, entry.sequence, entry.capturedAt)
  }
})
process.stdin.on("end", () => {
  process.stderr.write("{\"frames\":1}\n")
  process.exit(0)
})
