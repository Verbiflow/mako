import assert from "node:assert/strict"
import { chipStep, routeWanted } from "../src/lib/apex-route-chip.ts"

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

console.log("Apex route note: asks of six words, clear addresses, likely only offers, × and the person's choice hold")
