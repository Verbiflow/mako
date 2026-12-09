import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { ThreadRef } from "../src/lib/types"
import type { ThreadsState } from "../src/state/thread-state"
import { openingHoldsSend } from "../src/state/thread-viewing"
import { enterWaitsQuietly, failedReadShows, openingHeldNotice, sendWaitingWords, sendWaitsForFreshRead } from "../src/lib/opening-send"
import { ComposerActionButton } from "../src/components/composer/composer-action-button"

/**
 * Sending to a conversation while it opens (`opening-send.ts`, `openingHoldsSend`): one painted from the last read
 * takes a send at once while its fresh read is under way; with nothing on screen yet the send button turns and says
 * what it waits on, and Enter says nothing; a failed read says so once, with its reason, that the draft is kept, and
 * Retry; a cached conversation whose refresh fails keeps its saved messages under one quiet line, and its send; a
 * session only Mako's copy keeps, routed by the window, waits for its fresh read on the button.
 * `test-thread-opening.ts` drives the store through the same opens.
 */
const ref = (path: string, more: Partial<ThreadRef> = {}): ThreadRef => ({ path, harness: "claude", nativeId: path, ...more })
const viewed = (path: string, more: Partial<ThreadRef> = {}): NonNullable<ThreadsState["viewing"]> => ({ ref: ref(path, more), entries: [], pageStart: 0, totalEntries: 0, hasEarlier: false })
const cached = "/mock/claude.jsonl"
const fresh = "/mock/codex.jsonl"
const copy = "/mock/claude-kept-copy.jsonl"

/** The send button as the composer draws it, with a draft typed. */
function button(waiting: string | undefined) {
  const markup = renderToStaticMarkup(<ComposerActionButton action="send" ready stopping={false} waiting={waiting} onSend={() => {}} onStop={() => {}} />)
  return {
    label: /aria-label="([^"]*)"/.exec(markup)?.[1],
    busy: /aria-busy="([^"]*)"/.exec(markup)?.[1],
    disabled: /<button[^>]*\sdisabled=""/.test(markup),
  }
}

// Painted from the last read, its fresh read under way: the send goes now, the button offers it, nothing to wait on.
{
  const state = { viewing: viewed(cached), opening: { kind: "loading" as const, ref: ref(cached) } }
  const held = openingHoldsSend(state)
  assert.equal(held, null, "a conversation on screen takes a send while it refreshes")
  assert.equal(sendWaitingWords(held, false), undefined)
  assert.deepEqual(button(sendWaitingWords(held, false)), { label: "Send", busy: undefined, disabled: false }, "the send button offers to send while the fresh read lands")
  assert.equal(sendWaitsForFreshRead(state), false, "the host routes it by path, so it doesn't wait")
}

// Nothing on screen yet: the send button turns and says what it waits on; Enter adds no notice and sends nothing.
{
  const state = { viewing: viewed(cached), opening: { kind: "loading" as const, ref: ref(fresh) } }
  const held = openingHoldsSend(state)
  assert.equal(held?.kind, "loading")
  assert.deepEqual(button(sendWaitingWords(held, false)), { label: "Loading this conversation…", busy: "true", disabled: true }, "the send button says what it waits on")
  assert.equal(enterWaitsQuietly(held), true, "Enter while it loads adds no notice")
  assert.equal(failedReadShows(state.viewing, state.opening), null)
}

// Its read fails with nothing on screen: the viewer's error takes the column, and a send says so once, in its words.
{
  const opening = { kind: "failed" as const, ref: ref(fresh), error: "The host stopped answering" }
  const state = { viewing: viewed(cached), opening }
  const held = openingHoldsSend(state)
  assert.deepEqual(held, opening, "a failed read with nothing on screen holds a send with its reason")
  assert.equal(enterWaitsQuietly(held), false, "Enter on a failed read says why")
  assert.equal(sendWaitingWords(held, false), undefined, "a failed read is not called loading on the button")
  assert.equal(failedReadShows(null, opening), "unread", "with nothing of it on screen, the viewer's error takes the column")
  assert.equal(failedReadShows(state.viewing, opening), "unread")
  const notice = openingHeldNotice(held!)
  assert.equal(notice.title, "Could not load this conversation", "in the viewer's words")
  assert.equal(notice.description, "The host stopped answering. Your draft is saved.", "it says why, and that the draft is kept")
  assert.doesNotMatch(`${notice.title} ${notice.description}`, /Wait for this conversation to load/, "a failed read is not called loading")
  assert.equal(notice.retry, "Retry loading", "it offers Retry")
  assert.equal(openingHeldNotice({ ...opening, error: "Timed out." }).description, "Timed out. Your draft is saved.", "a reason's own full stop isn't doubled")
  assert.deepEqual(openingHeldNotice({ kind: "loading", ref: ref(fresh) }), { title: "Wait for this conversation to load before sending. Your draft is saved." })
}

// A cached conversation whose refresh fails: its saved messages stay, one quiet line says so, and it takes a send.
{
  const opening = { kind: "failed" as const, ref: ref(cached), error: "The host stopped answering" }
  const state = { viewing: viewed(cached), opening }
  assert.equal(failedReadShows(state.viewing, opening), "refresh", "the saved messages are not swapped for the error")
  const held = openingHoldsSend(state)
  assert.equal(held, null, "and a send still goes to them")
  assert.deepEqual(button(sendWaitingWords(held, false)), { label: "Send", busy: undefined, disabled: false }, "the send button offers to send")
  assert.equal(failedReadShows(state.viewing, null), null, "the line goes once it has refreshed")
}

// Mako's copy goes on from its transcript, a route the window picks from the ref: the send waits for the fresh read, on the button.
for (const more of [{ copyOnly: true }, { resumeUnavailable: "its harness can't resume it" }] satisfies Partial<ThreadRef>[]) {
  const state = { viewing: viewed(copy, more), opening: { kind: "loading" as const, ref: ref(copy) } }
  assert.equal(openingHoldsSend(state), null, "painted, it isn't held")
  assert.equal(sendWaitsForFreshRead(state), true, "but nothing goes before the read says where")
  assert.deepEqual(button(sendWaitingWords(null, true)), { label: "Sending once this conversation has loaded…", busy: "true", disabled: true }, "the send waits on the button, with no notice")
  assert.equal(sendWaitsForFreshRead({ viewing: state.viewing, opening: null }), false, "once read, it goes")
  assert.equal(sendWaitsForFreshRead({ viewing: state.viewing, opening: { kind: "loading", ref: ref(fresh) } }), false, "another conversation's read isn't its own")
}

console.log("Opening send: a conversation on screen takes a send while it refreshes; with nothing on screen the button waits and Enter is quiet; a failed open says why once, with Retry; a failed refresh keeps the saved messages and their send; a window-routed send waits on the button")
