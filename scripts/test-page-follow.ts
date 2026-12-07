import assert from "node:assert/strict"
import { followPage, measuredNothing, PAGE_FIT_SCRIPT, type PageFollowing } from "@mako/host/contracts/page-frame"

// A frame follows its page's reports, growing and shrinking with it, until its height turns back on itself twice in a
// second: then it holds the tallest of them and only grows (`followPage`).
const follow = (reports: [height: number, at: number][], following: PageFollowing = { taken: [] }) => reports.map(([height, at]) => followPage(following, height, at))

// Content that grows a row at a time, then collapses once: followed exactly.
assert.deepEqual(follow([[200, 0], [228, 120], [256, 240], [284, 360], [200, 480]]), [200, 228, 256, 284, 200])
// A person opening and closing a section, a second apart each time: followed exactly.
assert.deepEqual(follow([[300, 0], [500, 1200], [300, 2400], [500, 3600], [300, 4800]]), [300, 500, 300, 500, 300])
// The same report again moves nothing and counts as no turn.
assert.deepEqual(follow([[300, 0], [300, 16], [500, 32], [500, 48], [300, 64]]), [300, 300, 500, 500, 300])

// A frame chased by its page, a frame apart: once it has gone up, down and up, it holds the tallest.
const loop: PageFollowing = { taken: [] }
assert.deepEqual(follow([[540, 0], [560, 16], [540, 32], [560, 48], [540, 64], [560, 80]], loop), [540, 560, 540, 560, 560, 560])
assert.equal(loop.floor, 560)
// Held, it still grows with its content, and holds the new height from then on.
assert.deepEqual(follow([[700, 2000], [540, 2100], [650, 4000]], loop), [700, 700, 700])

// A slow drift down and up within the second turns too: down, up, down holds.
assert.deepEqual(follow([[400, 0], [380, 100], [410, 200], [370, 300], [420, 400]]), [400, 380, 410, 410, 420])

// A page with something in it that measures 0 px isn't laid out yet: its frame takes nothing from that report, so it
// never drops to the minimum where a page of calc(100vh - 280px) chased it (120, 468, 365, 532; CI, 2026-12-03).
assert.equal(measuredNothing({ height: 0, drawn: true }), true)
assert.equal(measuredNothing({ height: 0 }), true, "a page that says nothing of drawn counts as drawn")
assert.equal(measuredNothing({ height: 0, drawn: false }), false, "a page that loaded and draws nothing says so, and counts")
assert.equal(measuredNothing({ height: 404, drawn: true }), false)
assert.match(PAGE_FIT_SCRIPT, /if\(next\.drawn&&next\.height===0\)return;/, "and the page posts no such report")
// A page that never scrolls keeps no scrollbar gutter, which nothing would be drawn in.
assert.match(PAGE_FIT_SCRIPT, /if\(y==="hidden"\|\|y==="clip"\)gutter\.remove\(\)/)

console.log("page follow: ok")
