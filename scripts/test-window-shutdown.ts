import assert from "node:assert/strict"
import { WindowShutdown } from "@mako/host/application/window-shutdown"

const shutdown = new WindowShutdown(200)
let id = ""
let finished = false
const first = shutdown.request(["window-one", "window-two"], (value) => {
  id = value
})
assert.equal(
  shutdown.request(["window-one"], () => {
    throw new Error("Must reuse the active request")
  }),
  first
)
void first.then(() => {
  finished = true
})
assert.equal(shutdown.acknowledge("stale", "window-one"), false)
// A reader the host isn't waiting for (an older desk, read as a follower) is heard, never counted.
assert.equal(shutdown.acknowledge(id, "older-desk"), true)
await Promise.resolve()
assert.equal(finished, false, "an uncounted word releases nothing")
assert.equal(shutdown.acknowledge(id, "window-one"), true)
await Promise.resolve()
assert.equal(finished, false)
assert.equal(shutdown.acknowledge(id, "window-two"), true)
await first
assert.equal(finished, true)
assert.equal(shutdown.acknowledge(id, "window-two"), true)
assert.equal(shutdown.acknowledge(id, "late-older-desk"), true, "a slower reader's word for the finished request is still taken")
const blocked = new WindowShutdown(10)
await assert.rejects(
  blocked.request(["unsaved-window"], () => {}),
  /could not save/
)
// With no window to wait for, every reader still hears the request, and the host goes on at once.
let heard = ""
await blocked.request([], (value) => { heard = value })
assert.ok(heard, "the request is sent with no window listed")
assert.equal(blocked.acknowledge(heard, "older-desk"), true, "an older desk's word for it is taken")
assert.equal(blocked.acknowledge("stale", "older-desk"), false)
console.log(
  "Window shutdown: all-window acknowledgements, stale refusal, uncounted words from readers it isn't waiting for, shared requests, retries, timeout, and a request sent with no window listed passed"
)
