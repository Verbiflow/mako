import assert from "node:assert/strict"
import { leadWords, suggestionKey } from "@mako/host/contracts/apexes"
import { leadLine, leadTitle, splitLine, splitTitle } from "../src/lib/apex-suggestions.ts"

/**
 * The Inbox's suggestions about Apexes as its rows say them (`apex-suggestion-rows.tsx`): "Make Release prep an Apex?"
 * with why and what it would own in its drafted line (its newest Fins while there's no draft), and "An Apex for web?"
 * for an Apex whose Fins work in two projects. Which Threads and Apexes are suggested, and × quieting one for good, is
 * the host's (`test-apex-suggestions.ts`).
 */

const lead = { key: suggestionKey({ thread: "t-release" }), thread: "t-release", conversation: "c-release", title: "Release prep", days: 4, fins: ["screens", "changelog", "store-shots"] }
assert.equal(leadTitle(lead), "Make Release prep an Apex?", "the Thread, asked as a question")
assert.equal(leadWords(lead), "Started Fins on 4 days in the last 2 weeks", "why it's suggested")
assert.equal(leadLine("Release trains and the changelog.\nCovers: the release branches, the changelog.", lead), "Release trains and the changelog.", "what it would own: the draft's first line")
assert.equal(leadLine(undefined, lead), "screens · changelog · store-shots", "no draft (no utility model): its newest Fins")
assert.equal(leadLine("  \nCovers: x", lead), "screens · changelog · store-shots", "nor an empty first line")

const split = { key: suggestionKey({ apex: "t-clients", folder: "/w/web" }), apex: "t-clients", name: "Clients", areas: [{ folder: "/w/mako", name: "mako", fins: 7 }, { folder: "/w/web", name: "web", fins: 4 }] }
assert.equal(splitTitle(split), "An Apex for web?", "named for the second project")
assert.equal(splitLine(split), "Its Fins work in mako (7) and web (4). Each could be its own Apex.")

console.log("apex suggestion words: Make <Thread> an Apex? with why and its drafted line, An Apex for <project>? with where its Fins work")
