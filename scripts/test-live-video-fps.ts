import assert from "node:assert/strict"
import { liveVideoFps } from "@mako/host/control/live-video-fps"

let load = 0
const fps = liveVideoFps(() => load, 2)
const close = { width: 1280, height: 720 }
assert.equal(fps({ width: 576, height: 324 }), 30, "A card gets 30")
assert.equal(fps(undefined), 30, "and so does a viewer with no box")
assert.equal(fps(close), 60, "A viewer looking closely on an idle machine gets 60")
load = 1.2
assert.equal(fps(close), 60, "which holds while the machine stays under three quarters busy")
load = 1.6
assert.equal(fps(close), 30, "and drops past it")
load = 1.2
assert.equal(fps(close), 30, "coming back only under half")
load = 0.5
assert.equal(fps(close), 60)
assert.equal(fps({ width: 1920, height: 1080 }), 30, "A box above 1280×800 stays at 30: 60 saturates two vCPUs there")
console.log("Live video rate: 30 for a card, 60 for a close look with room, hysteresis on the machine's load, and 30 above 1280×800 passed")
