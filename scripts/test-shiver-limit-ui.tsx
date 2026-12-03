import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { LimitNoticeRow } from "../src/components/viewer/limit-notice"
import type { PersonAsk } from "../src/state/fin-asks"

const ask: PersonAsk = { fin: "21111111-1111-4111-8111-111111111111", title: "Usage", harness: "claude",
  question: "Claude Code ran out until Tue 1:00 PM PST. 2 Fins wait for the reset.", ask: { kind: "report", id: "limit:fixture", options: [] },
  limit: { id: "limit:fixture", harness: "claude", line: "Claude Code ran out until Tue 1:00 PM PST. 2 Fins wait for the reset.", waiting: { count: 2, at: 1_900_000_000_000, resets: true } } }
const draw = (value: PersonAsk) => renderToStaticMarkup(<LimitNoticeRow apex="fixture" ask={value} compact={false} />)
const held = draw(ask)
assert.match(held, /data-limit-auto="1900000000000"/)
assert.match(held, /is out until [^·]+ · <span data-limit-count="2">2 Fins wait<\/span>.*They go on by themselves at the reset/, "what's out until when, how many Fins wait, and that they go on by themselves")
assert.doesNotMatch(held, /<button|Got it|Wait until|Resume/, "waiting work is never a dismissal task, and offers a place only once the host names one")
const one = draw({ ...ask, limit: { ...ask.limit!, waiting: { ...ask.limit!.waiting!, count: 1 } } })
assert.match(one, /1 Fin waits.*It goes on by itself at the reset/)
const unknown = draw({ ...ask, limit: { ...ask.limit!, waiting: { ...ask.limit!.waiting!, resets: false } } })
assert.match(unknown, /Next try at.*by itself/)
assert.doesNotMatch(unknown, /on by themselves|<button/)
// What moved is the transcript's line: a notice with nothing waiting draws nothing, and has nothing to acknowledge.
assert.equal(draw({ ...ask, limit: { ...ask.limit!, waiting: undefined } }), "", "no card once nothing waits")
assert.equal(draw({ ...ask, limit: undefined }), "", "nor for a notice an older host sends without its waits")
console.log("PASS: a notice while work waits says the reset and that it goes on by itself; with nothing waiting it draws nothing, and never asks for Got it")
