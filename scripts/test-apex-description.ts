import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { APEX_LINE_CHARS, descriptionRefusal } from "@mako/host/contracts/apexes"
import { DescriptionCount, DescriptionField } from "../src/components/apexes/description-field.tsx"
import { AREA_LABEL, gatheredWords, sizingLine } from "../src/lib/apex-sizing.ts"
import { wordChange, wordDiff } from "../src/lib/word-diff.ts"

/**
 * An Apex's description where the person writes it (the New Apex form and the Overview, `description-field.tsx`) and
 * where its Apex proposes another (`apex-overview-parts.tsx`): the form says how big an Apex is, with examples from the
 * person's own projects; the field draws its first line as the title over the quieter lines below it; its count stays
 * quiet until the last forty characters, and a first line past its room says by how much and isn't made; a proposal
 * reads as the words it adds and takes away.
 */

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&")

// How big an Apex is, with the person's own projects first, then examples; the first is the name's placeholder.
assert.equal(AREA_LABEL, "What area does this own?")
assert.deepEqual(sizingLine(["api", " web ", "api"]), { line: "An Apex owns an ongoing area, like api, web or Mobile app. A one-off task is just a Thread.", first: "api" })
assert.equal(sizingLine([]).line, "An Apex owns an ongoing area, like Mobile app, Billing or Releases. A one-off task is just a Thread.")
assert.equal(sizingLine(["a", "b", "c"]).line, "An Apex owns an ongoing area, like a, b or Mobile app. A one-off task is just a Thread.", "two of the person's, then one example")
// Promote folder to Apex says the folder's Threads become its Fins.
assert.equal(gatheredWords(1), "Its Thread becomes this Apex's Fin, with its history.")
assert.equal(gatheredWords(3), "Its 3 Threads become this Apex's Fins, with their history.")

// The field: its placeholder teaches the shape in three lines; the mirror draws the first line as the title, the rest after it.
const field = renderToStaticMarkup(createElement(DescriptionField, { value: "The iOS and Android apps.\nCovers: apps/mobile.\nNot: the API (Backend).", onChange: () => {}, label: AREA_LABEL }))
const placeholder = /placeholder="([^"]*)"/.exec(field)?.[1]?.replace(/&#x27;/g, "'")
assert.equal(placeholder?.split("\n").length, 3, "three lines: what it owns, Covers:, Not:")
assert.match(placeholder!, /^[^\n]+\nCovers: [^\n]+\nNot: /)
assert.match(field, /aria-label="What area does this own\?"/)
assert.match(field, /<span class="[^"]*text-foreground[^"]*">The iOS and Android apps\.<\/span>\nCovers: apps\/mobile\.\nNot: the API \(Backend\)\./, "the first line its own, the title; the rest below it")
assert.match(renderToStaticMarkup(createElement(DescriptionField, { value: "Just a line", onChange: () => {} })), /<span class="[^"]*">Just a line<\/span>​<\/div>/, "a line alone has nothing below it")

// The count: quiet while there's room, the line's near its end, and past it the form isn't made.
const count = (value: string) => text(renderToStaticMarkup(createElement(DescriptionCount, { value })))
assert.equal(count(""), "", "an empty one counts nothing")
assert.equal(count("a".repeat(APEX_LINE_CHARS - 41)), "", "with room left, the count stays quiet")
assert.equal(count("a".repeat(110)), "110/140", "the line's count, 30 from its end")
assert.equal(count("a".repeat(145)), "First line 145/140", "past its room, by how much")
assert.equal(count(`${"a".repeat(145)}\nCovers: x`), "First line 145/140", "the line's, whichever part is typed")
assert.equal(count(`Line\n${"b".repeat(570)}`), "570/600", "below the line, the rest's count near its end")
assert.equal(descriptionRefusal("a".repeat(110)), undefined, "a line within its room is made")
assert.ok(descriptionRefusal("a".repeat(145)), "a line past its room isn't")

// A proposed description, word by word: what it adds and takes away, and how much in a few words.
const before = "Phone and iPad polish before 0.9: notices, sheets, chips, dictation.\nCovers: the web client's phone and iPad forms, sheets, chips and dictation.\nNot: the desk (Desk), the host (Host)."
const proposed = "Phone and iPad polish before 0.9: notices, sheets, chips, dictation and widgets.\nCovers: the web client's phone and iPad forms, sheets, chips, dictation and the home-screen widgets.\nNot: the desk (Desk), the host (Host)."
const runs = wordDiff(before, proposed)
assert.equal(runs.filter((run) => run.mark !== "remove").map((run) => run.text).join(""), proposed, "kept and added, it reads as the proposal")
assert.equal(runs.filter((run) => run.mark !== "add").map((run) => run.text).join(""), before, "kept and removed, as the description it has")
assert.ok(runs.filter((run) => run.mark === "add").map((run) => run.text).join(" ").includes("widgets"), "the words it adds are marked")
assert.match(wordChange(runs), /^\+\d+ words, −\d+$/)
assert.equal(wordChange(wordDiff("one two three", "one two three four")), "+1 word")
assert.equal(wordChange(wordDiff("one two three", "one three")), "−1")
assert.equal(wordChange(wordDiff("one two", "one  two")), "reworded", "spacing alone changes no word")

console.log("apex description: how big an Apex is, the line as the title, the count quiet until the end, a proposal word by word")
