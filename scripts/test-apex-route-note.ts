import assert from "node:assert/strict"
import { ROUTE_KEPT_MS, type RouteAnswer } from "@mako/host/contracts/routing"
import { KeptRoutes, ROUTE_STILL_MS, chipStep, draftAsks, routeWanted, type DraftMoment } from "../src/lib/apex-route-chip.ts"

/**
 * What the Apex router's answer does to a new Thread's draft (`ApexRouteNote`, `apex-route-chip.ts`): it asks only of
 * a draft of six words when an Apex says what it handles; `clear` puts the "To" chip on; `likely` only offers, so it
 * addresses nothing; × keeps it off that draft; a chip the person chose stays whatever the router says next.
 */
const apexes = [{ conversation: "c-mobile", description: "TestFlight crash fixes are its area" }, { conversation: "c-docs" }]

assert.equal(routeWanted("fix the crash", apexes), false, "a few words ask nothing")
assert.equal(routeWanted("fix the TestFlight crash on launch today", apexes), true, "six words ask")
assert.equal(routeWanted("  fix   the TestFlight crash on launch  ", apexes), true, "spaces aren't words")
assert.equal(routeWanted("fix the TestFlight crash on launch today", [{ conversation: "c-docs" }]), false, "no Apex says what it handles: nothing to ask")
assert.equal(routeWanted("fix the TestFlight crash on launch today", [{ description: "Docs" }]), false, "an Apex not yet started can't be written to")

// `clear`: addressed to it.
assert.deepEqual(chipStep("mobile", undefined, undefined), { unaddress: false, address: true }, "clear puts the chip on")
assert.deepEqual(chipStep("mobile", { thread: "mobile", routed: "TestFlight crash fixes are its area" }, undefined), { unaddress: false, address: false }, "already on: nothing to do")
// `likely`, `unsure` and `none` name no Apex that fits.
assert.deepEqual(chipStep(undefined, undefined, undefined), { unaddress: false, address: false }, "likely addresses nothing by itself")
// × on the chip: taken off, it stays off for this draft.
assert.deepEqual(chipStep("mobile", undefined, "mobile"), { unaddress: false, address: false }, "taken off, it stays off for this draft")
assert.deepEqual(chipStep("docs", undefined, "mobile"), { unaddress: false, address: true }, "another Apex the words now say still goes on")
// The words change.
assert.deepEqual(chipStep(undefined, { thread: "mobile", routed: "its area" }, undefined), { unaddress: true, address: false }, "the router's chip comes off once the words no longer say so")
assert.deepEqual(chipStep("docs", { thread: "mobile", routed: "its area" }, undefined), { unaddress: true, address: true }, "and moves to the Apex they say now")
// The person's own choice.
assert.deepEqual(chipStep(undefined, { thread: "mobile" }, undefined), { unaddress: false, address: false }, "a chip the person chose stays")
assert.deepEqual(chipStep("docs", { thread: "mobile" }, undefined), { unaddress: false, address: false }, "and the router doesn't replace it")

// ── How often a draft is asked ──

assert.equal(ROUTE_STILL_MS, 1_500, "a draft is routed once it has been still 1.5 s: a pause to think, not one between words")
// A draft typed a word at a time: ~180 ms a key, ~300 ms from a word's last key to the next one's first, and a 1 s
// pause after "crash" and "today".
const typed = (words: readonly string[], pauses: Readonly<Record<number, number>>): DraftMoment[] => {
  const moments: DraftMoment[] = []
  let at = 0
  let text = ""
  words.forEach((word, index) => {
    for (const letter of `${index ? " " : ""}${word}`) {
      text += letter
      moments.push({ at, text })
      at += 180
    }
    at += pauses[index] ?? 120
  })
  return moments
}
const draft = typed("fix the TestFlight crash on launch today and add a test for the cold start path".split(" "), { 3: 1_000, 6: 1_000 })
const wanted = (text: string) => routeWanted(text, apexes)
const asked = draftAsks(draft, ROUTE_STILL_MS, wanted)
assert.deepEqual(asked, [draft.at(-1)!.text], "1.5 s: asked once, when the person stopped")
assert.equal(draftAsks(draft, 600, wanted).length, 2, "600 ms asked at each pause to think, and at the end")
// A thinking pause past 1.5 s still asks, so the chip comes while the person thinks, as before.
const thinking = typed("fix the TestFlight crash on launch today and add a test".split(" "), { 6: 2_000 })
assert.deepEqual(draftAsks(thinking, ROUTE_STILL_MS, wanted).map((text) => text.split(" ").length), [7, 11], "a 2 s pause asks, and the end asks")

// ── Words already answered show at once ──

let clock = 0
const kept = new KeptRoutes(() => clock)
const clear: RouteAnswer = { level: "clear", to: "mobile", why: "TestFlight crash fixes are its area" }
kept.keep("/app", "fix the TestFlight crash on launch today", clear)
assert.equal(kept.get("/app", "  Fix the  TestFlight crash on launch today "), clear, "the same words, as the host keys them: shown at once")
assert.equal(kept.get("/other", "fix the TestFlight crash on launch today"), undefined, "another project's words are asked")
assert.deepEqual(draftAsks([{ at: 0, text: "fix the TestFlight crash on launch today" }], ROUTE_STILL_MS, wanted, (text) => kept.get("/app", text) !== undefined), [], "words answered already ask nothing")
kept.keep("/app", "fix the TestFlight crash on launch tonight", { level: "unsure", why: "the model took too long" })
assert.equal(kept.get("/app", "fix the TestFlight crash on launch tonight"), undefined, "a doubt, which a slow model also reads as, is asked again")
kept.keep("/app", "write the release notes for the docs site", { level: "none", why: "nothing fits" })
assert.equal(kept.get("/app", "write the release notes for the docs site"), undefined, "none shows nothing, so nothing is kept")
clock = ROUTE_KEPT_MS
assert.equal(kept.get("/app", "fix the TestFlight crash on launch today"), undefined, "kept no longer than the host keeps its answer")
for (let n = 0; n < 60; n += 1) kept.keep("/app", `draft number ${n} about the TestFlight crash`, clear)
assert.equal(kept.get("/app", "draft number 0 about the TestFlight crash"), undefined, "the oldest go past 50")
assert.equal(kept.get("/app", "draft number 59 about the TestFlight crash"), clear)

console.log("Apex route note: asks of six words once it's been still 1.5 s, clear addresses, likely only offers, words answered show at once, × and the person's choice hold")
