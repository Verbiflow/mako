import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { Prose } from "../src/components/transcript/markdown"
import { fileToken, hasThreadToken, threadToken, toggleThreadToken, tokenize } from "../src/lib/mentions"
import { readSent } from "../src/lib/context/sent"
import { sentDraft, writeDraft } from "../src/lib/context/draft"
import { threadsStore } from "../src/state/threads"
import { ReferenceOverlay } from "../src/components/composer/reference-overlay"
import { draftView, editDraftView, spanInside, threadLabel, toDraftOffset, toViewOffset } from "../src/lib/draft-view"
import { threadLabelKey, threadLabelMap } from "../src/lib/thread-references"
import type { ThreadRef } from "../src/lib/types"

/**
 * A referenced conversation goes out as a marker and an item, and comes back
 * in the transcript as the chip it was typed as. These checks render the
 * production prose with what a send writes, and an older prompt's appendix,
 * and assert the chip, without a host.
 */

// SAFETY: this renderer fixture supplies every ThreadRef field read by token resolution and chip rendering; unrelated catalog metadata is deliberately absent.
const referenced = {
  path: "/cursor/agents/abc/store.db",
  harness: "cursor",
  nativeId: "9a8d2fbd-58be-4e11-841b-00f294b98f71",
  title: "For Mako Local Control MCP and even the browser use",
  cwd: "/repo",
  updatedAt: "2026-09-16T08:00:00.000Z",
} as ThreadRef
threadsStore.set({ threads: [referenced] })
const token = threadToken(referenced.harness, referenced.nativeId)
const render = (raw: string) => {
  const read = readSent(raw)
  return renderToStaticMarkup(<Prose text={read.body} sent={{ items: read.items, records: new Map() }} />)
}

// Rendering and copying a workspace chip must preserve its kind even when
// Markdown sees escapes, formatting or another reference inside the name.
for (const path of [
  "reports/Q4 plan.md", "reports/Q4 archive/", "thread:mock:id", "ctx:local",
  'reports/Q4 "draft" \\ @thread:mock:id', 'reports/**bold** "quoted" plan.md', "a\\*b",
]) {
  const spelling = fileToken(path)
  const html = render(writeDraft({ draft: "Check " + spelling + " then compare @reports/Q4", records: [] }).text)
  const copies = [...html.matchAll(/data-copy-reference="([^"]*)"/g)].map((hit) =>
    hit[1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"))
  assert.deepEqual(copies, [spelling, "@reports/Q4"], path)
  assert.deepEqual(tokenize(copies.join(" ")).flatMap((part) => part.kind === "file" ? [part.path] : []), [path, "reports/Q4"])
}

/* What a send writes ---------------------------------------------------------- */

const sent = writeDraft({
  draft: `I thought ${token} fixed this?`,
  records: [],
  conversations: new Map([[token, { ref: token.slice(1), thread: referenced, context: { kind: "file", file: "/Users/you/.mako/transcripts/865c90e6/transcript.md", note: "<mako_transcript>\nThis conversation's history (Cursor, 3 turns) is in /Users/you/.mako/transcripts/865c90e6/transcript.md.\n</mako_transcript>", title: referenced.title, harness: "cursor" } }]]),
}).text
assert.equal(sentDraft(readSent(sent)).text, `I thought ${token} fixed this?`, "Reuse puts the token back")
const prose = render(sent)
assert.match(prose, /data-copy-reference="@thread:cursor:9a8d2fbd/, "the chip copies as the token")
assert.match(prose, />For Mako Local Control MCP and even the browser use</, "and shows the catalog's title")
assert.doesNotMatch(prose, /Conversation 1/, "the marker never reaches the screen")
assert.doesNotMatch(prose, /transcript bundle|mako_context/i, "nor does the item")
assert.match(prose, / fixed this\?/, "sentence punctuation after the chip stays prose")

/* A prompt from before the format ------------------------------------------- */

const oldSent = [
  "I thought [Referenced conversation 1] fixed this?",
  "",
  "---",
  `[Referenced conversation 1] ${referenced.title} (cursor) — ${token}`,
  "",
  "Local transcript bundle: /Users/you/.mako/transcripts/865c90e6/transcript.md",
].join("\n")
const oldProse = render(oldSent)
assert.match(oldProse, /data-copy-reference="@thread:cursor:9a8d2fbd/, "an older prompt's heading token draws the same chip")
assert.doesNotMatch(oldProse, /Referenced conversation/)

const legacySent = [
  "Compare [Referenced conversation 1] with [Referenced conversation 2].",
  "",
  "---",
  "[Referenced conversation 1] Older thread (claude)",
  "",
  "Local transcript bundle: /tmp/a/transcript.md",
  "",
  "[Referenced conversation 2] Untitled conversation",
  "",
  "This referenced conversation is unavailable or no longer exists. Do not infer its contents.",
].join("\n")
const legacyProse = render(legacySent)
assert.match(legacyProse, />Older thread</, "the heading's title is the chip")
assert.match(legacyProse, />Untitled conversation</, "an unavailable reference still reads as a chip")
assert.doesNotMatch(legacyProse, /Referenced conversation/, "the placeholder never reaches the screen")
assert.doesNotMatch(legacyProse, /data-copy-reference="@thread/, "a chip without a token copies as its text")
assert.match(legacyProse, /Compare <span/, "the words around the chips stay")
assert.match(legacyProse, /<\/span> with <span/, "in order")

/* A marker nobody wrote ------------------------------------------------------ */

const plain = render("Literally [Referenced conversation 9] and [Conversation 9: x]")
assert.match(plain, /\[Referenced conversation 9\] and \[Conversation 9: x\]/, "text that only looks like a marker is left alone")

/* A new tab's transcript chips add and remove the token --------------------- */

const added = toggleThreadToken("Pick up where", referenced.harness, referenced.nativeId)
assert.equal(added, `Pick up where ${token} `, "a chip adds the token at the end, spaced")
assert.ok(hasThreadToken(added, referenced.harness, referenced.nativeId))
assert.equal(toggleThreadToken(added, referenced.harness, referenced.nativeId), "Pick up where ", "and takes it out again with its space")
const other = threadToken(referenced.harness, `${referenced.nativeId}0`)
assert.equal(hasThreadToken(`${other} `, referenced.harness, referenced.nativeId), false, "a longer id with the same start is another conversation")
assert.equal(toggleThreadToken(`${token} then ${token} and ${other}`, referenced.harness, referenced.nativeId), `then and ${other}`, "every copy of the token goes, and only that one")

/* The composer shows a conversation as its label ---------------------------- */

const labels = threadLabelMap(threadLabelKey(`see ${token}`, [referenced]))
const label = threadLabel(referenced.title)
assert.equal(label, "@For Mako Local Control MCP and even the browser…", "a long title is cut to the label's length")
assert.equal(threadLabel("  two\nlines  "), "@two lines", "a label is one line")
assert.equal(threadLabel(undefined), "@Untitled conversation")
assert.equal(threadLabelKey(`${threadToken("cursor", "nobody")} `, [referenced]), "", "a token naming nothing has no label")
assert.equal(threadLabelMap(threadLabelKey(`${threadToken("cursor", "nobody")} `, [], false)).get(threadToken("cursor", "nobody")), "@Conversation", "before the catalog loads, a conversation is a chip without its title")

const draft = `see ${token} and fix it`
const view = draftView(draft, labels)
assert.equal(view.text, `see ${label} and fix it`, "the textarea holds the label, not the token")
const [span] = view.spans
assert.ok(span)
assert.equal(toDraftOffset(view, view.text.length), draft.length, "the end maps to the end")
assert.equal(toViewOffset(view, draft.length), view.text.length)
assert.equal(toDraftOffset(view, span.viewEnd), span.draftEnd, "a label's edges are the token's")
assert.equal(toViewOffset(view, span.draftStart + 5), span.viewEnd, "inside a token lands on the label's end")
assert.equal(toDraftOffset(view, span.viewStart + 3, true), span.draftStart, "or its start")
assert.equal(spanInside(view, span.viewStart), undefined, "an edge isn't inside")
assert.ok(spanInside(view, span.viewStart + 1))

const typed = (next: string, caret: number) => editDraftView(draft, view, next, caret)
const after = view.text.slice(0, span.viewEnd) + "!" + view.text.slice(span.viewEnd)
assert.deepEqual(typed(after, span.viewEnd + 1), { draft: `see ${token}! and fix it`, caret: span.draftEnd + 1 }, "typing after a label types after the token")
const doubled = view.text.slice(0, view.text.length - 1) + "tt"
assert.equal(typed(doubled, view.text.length).draft, `${draft}t`, "a repeated letter is placed at the caret")
const backspaced = view.text.slice(0, span.viewEnd - 1) + view.text.slice(span.viewEnd)
assert.deepEqual(typed(backspaced, span.viewEnd - 1), { draft: "see  and fix it", caret: 4 }, "deleting into a label removes the conversation, not one character of its id")
const inside = view.text.slice(0, span.viewStart + 4) + "x" + view.text.slice(span.viewStart + 4)
assert.equal(typed(inside, span.viewStart + 5).draft, "see x and fix it", "typing inside a label replaces the conversation")
const selected = view.text.slice(0, 2) + view.text.slice(span.viewStart + 3)
assert.equal(typed(selected, 2).draft, "se and fix it", "a selection reaching into a label takes all of it")
assert.equal(typed(view.text.replace("fix", "mend"), view.text.indexOf("fix") + 4).draft, `see ${token} and mend it`, "prose edits leave the token alone")
const replacedAll = editDraftView("/", draftView("/", new Map()), "please run /", 12, { start: 0, end: 1 })
assert.deepEqual(replacedAll, { draft: "please run /", caret: 12 }, "the caret is where the textarea put it, even when a replacement keeps a character")
const beforeChip = editDraftView(draft, view, "x" + view.text, 1)
assert.equal(beforeChip.caret, 1, "typing before a chip leaves the caret before it")
const afterWords = editDraftView(draft, view, view.text + "!", view.text.length + 1)
assert.equal(afterWords.caret, afterWords.draft.length, "and at the end it ends there")
assert.equal(
  editDraftView(draft, view, "see @For", 8, { start: 0, end: view.text.length }).draft,
  "see @For",
  "replacing everything with text that begins like the label keeps every typed character"
)
assert.equal(
  editDraftView(draft, view, "see @For", 8).draft,
  "see  and fix it".slice(0, 4),
  "without the selection the same text reads as an edit inside the label"
)
assert.equal(
  editDraftView(draft, view, `${view.text}and more`, view.text.length + 8, { start: 0, end: view.text.length }).draft,
  `${draft}and more`,
  "a replacement that keeps a label's characters keeps the conversation"
)
const partly = view.text.slice(0, span.viewStart + 3) + view.text.slice(span.viewStart + 9)
assert.equal(
  editDraftView(draft, view, partly, span.viewStart + 3, { start: span.viewStart + 3, end: span.viewStart + 9 }).draft,
  "see  and fix it",
  "deleting a selection inside a label removes the conversation"
)
const over = view.text.slice(0, span.viewStart + 3) + "zz" + view.text.slice(span.viewStart + 9)
assert.equal(
  editDraftView(draft, view, over, span.viewStart + 5, { start: span.viewStart + 3, end: span.viewStart + 9 }).draft,
  "see zz and fix it",
  "typing over part of a label replaces the conversation with what was typed"
)

const painted = renderToStaticMarkup(<ReferenceOverlay text={draft} attachments={[]} labels={labels} />)
// The agent's mark is positioned over the transparent "@", so it takes no width.
const mark = /<(svg|span) class="[^"]*absolute top-1\/2 left-0[^"]*"[^>]*>[\s\S]*?<\/\1>/
assert.match(painted, mark, "the agent's mark sits over the @")
const glyphs = painted.replace(mark, "").replace(/<[^>]+>/g, "")
assert.equal(glyphs.replaceAll("&amp;", "&"), view.text, "the painted layer draws exactly the textarea's characters")
assert.doesNotMatch(painted, /thread:cursor/, "no hidden token takes width")
const unresolved = renderToStaticMarkup(<ReferenceOverlay text={`a ${threadToken("cursor", "nobody")}`} attachments={[]} labels={new Map()} />)
assert.match(unresolved, /thread:cursor:nobody/, "a token naming nothing stays as typed")


// The rail, an already open picker and the next draft all see the same rename, before the host answers.
{
  const { mentionAt, replaceMention, threadReferenceId } = await import("../src/lib/mentions")
  const { matchingTranscripts, topReferences, transcriptIndex } = await import("../src/lib/reference-search")
  const { findThreadReference, prefetchThreadReferences, prepareThreadReferences } = await import("../src/lib/thread-references")
  const { applyThreadTitles, loadThreadTitles, renameThreadTitle, threadTitle } = await import("../src/state/thread-titles")
  const { composerMention, referenceName, useReferenceLabelKey } = await import("../src/state/reference-names")
  const { draftsStore } = await import("../src/state/drafts")
  const { DraftThreads } = await import("../src/components/rail/draft-threads")
  const { listLive, unlistLive } = await import("../src/state/live-recovery")
  const thread = crypto.randomUUID()
  const original = { ...referenced, threadId: thread }
  const target: ThreadRef = { ...original, title: "Separate Session", identity: "chats:" + original.nativeId, path: "/repo/other", copyOnly: true }
  const duplicate = { ...original, threadId: crypto.randomUUID(), nativeId: "other", path: "/repo/duplicate" }
  const catalog = [original, target, duplicate]
  threadsStore.set({ threads: catalog, loaded: true })
  const index = () => transcriptIndex(catalog, (ref) => ref.threadId, () => undefined)
  const opened = index()
  const paths: string[] = []
  const title = "Payment retry policy"
  const first = Promise.withResolvers<{ thread: string; title: string }>()
  const second = Promise.withResolvers<{ thread: string; title: string }>()
  const refused = Promise.withResolvers<{ thread: string; title: string }>()
  const alsoRefused = Promise.withResolvers<{ thread: string; title: string }>()
  const slow = Promise.withResolvers<{ thread: string; title: string }>()
  const fast = Promise.withResolvers<{ thread: string; title: string }>()
  let savedChecks = 0
  const savedId = "saved-v1:" + crypto.randomUUID() + ":" + "a".repeat(64)
  const writes = [first, second, refused, alsoRefused, slow, fast]
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: {
    cloudHistory: async ({ id }: { id: string }) => {
      savedChecks++
      if (id === threadReferenceId(target)) return { kind: "reference", title: "Renamed saved Thread", id: savedId }
      return id === savedId ? { kind: "reference", title: "Renamed saved Thread" } : { kind: "changed" }
    },
    renameThread: () => writes.shift()!.promise,
    threadTitles: async () => [{ thread, title: "Before restart" }, { thread: duplicate.threadId, title }],
    threadContexts: async (requested: string[]) => {
      paths.push(...requested)
      return requested.map(() => ({ kind: "file", title: target.title, harness: target.harness, file: "/example", note: "Fixture" }))
    },
  } } })
  const { prefsStore } = await import("../src/state/prefs")
  prefsStore.set({ titleOverrides: { [original.path]: "Legacy rename", [duplicate.path]: "Outdated override" } })
  await loadThreadTitles()
  assert.equal(referenceName(original), "Before restart", "a newer persisted rename wins over a legacy override")
  applyThreadTitles([{ thread, title: "Generated name", source: "auto" }, { thread: duplicate.threadId, title }])
  const search = (query: string, entries = opened) => matchingTranscripts(entries, query, (id, path) => threadTitle(id, path)).map(({ item }) => item.ref)
  assert.deepEqual(search("Legacy rename"), [original])
  assert.deepEqual(search("Generated name"), [target])
  assert.deepEqual(search("Outdated override"), [])
  const rename = (title: string) => renameThreadTitle({ thread, path: original.path, title, shown: threadTitle(thread) ?? "" })
  const many = transcriptIndex([target, ...Array.from({ length: 4_999 }, (_, i) => ({
    ...duplicate, threadId: "thread-" + i, path: "/test/" + i, nativeId: "session-" + i,
  }))], (ref) => ref.threadId, () => undefined)
  search("Generated name", many)
  let reads = 0
  const snapshot = (id?: string, path?: string) => {
    reads++
    return threadTitle(id, path)
  }
  for (const query of ["", "g", "ge", "gen", "generated name"]) matchingTranscripts(many, query, snapshot)
  assert.equal(reads, many.length, "a phrase consults the title snapshot once per candidate")
  const beforeRename = many.map((row) => row.folded)
  const earlier = rename("Temporary name")
  const latest = rename(title)
  const text = "See @" + title
  const mention = mentionAt(text, text.length)
  assert.ok(mention)
  assert.deepEqual(search(mention.query), catalog, "duplicate titles remain distinct, including the second Session")
  assert.deepEqual(search(mention.query, index()), catalog, "an immediate new Thread sees the same rows")
  assert.deepEqual(search("Separate Session"), [target], "a native Session name still locates that transcript")
  assert.deepEqual(search("Temporary name"), [])
  assert.deepEqual(search(title, many), [target])
  assert.equal(many.filter((row, i) => row.folded !== beforeRename[i]).length, 1, "only the renamed key changes in 5,000 rows")
  assert.deepEqual(paths, [], "no transcript is read to rename or search")
  const selected = threadToken(target.harness, threadReferenceId(target))
  const inserted = replaceMention(text, mention, selected)
  assert.equal(inserted.text, "See " + selected + " ")
  assert.equal(findThreadReference(catalog, target.harness, threadReferenceId(target)), target)
  function DraftChip() {
    const labels = threadLabelMap(useReferenceLabelKey(inserted.text))
    return <ReferenceOverlay text={inserted.text} attachments={[]} labels={labels} />
  }
  assert.match(renderToStaticMarkup(<DraftChip />), /Payment retry policy/)
  assert.match(render(sent), /Payment retry policy/, "a sent reference follows the Thread name")
  const { tabsStore } = await import("../src/state/tabs")
  const before = tabsStore.get()
  tabsStore.set({ tabs: [{ id: "reused", cwd: "/fixture", title: "", working: false, streaming: false, unread: false }] })
  draftsStore.set({ drafts: [
    { key: "project:/fixture", text: inserted.text, updatedAt: 1 },
    { key: "reused", text: "Unattributed", updatedAt: 2 },
    { key: "listed:" + JSON.stringify(["other", "device", "/fixture"]), text: "Another account", updatedAt: 3 },
  ] })
  const draftList = renderToStaticMarkup(<DraftThreads />)
  tabsStore.set(before)
  assert.doesNotMatch(draftList, /Unattributed|Another account/, "a reused tab ID or folder cannot establish ownership")
  assert.match(draftList, /See @Payment retry policy/)
  assert.doesNotMatch(draftList, /@thread:/)
  await loadThreadTitles()
  assert.equal(referenceName(target), title, "a reload during a pending rename keeps the new name")
  applyThreadTitles([{ thread, title: "Temporary name" }])
  first.resolve({ thread, title: "Temporary name" })
  await earlier
  assert.equal(referenceName(target), title, "the older broadcast and reply cannot displace a pending rename")
  assert.deepEqual(search(title), catalog)
  applyThreadTitles([{ thread, title }])
  second.resolve({ thread, title })
  await latest
  const third = rename("Refused name")
  const fourth = rename("Second refusal")
  refused.reject(new Error("First refusal"))
  await third
  assert.equal(referenceName(target), "Second refusal")
  alsoRefused.reject(new Error("Second refusal"))
  await fourth
  assert.equal(referenceName(target), title, "two refusals restore the last confirmed name")
  const older = rename("Slow response")
  const newer = rename("Build #2422")
  fast.resolve({ thread, title: "Build #2422" })
  await newer
  slow.resolve({ thread, title: "Slow response" })
  await older
  assert.equal(referenceName(target), "Build #2422")
  for (const text of ["@Build #2422", "@Bui #2422", "@Build #2422 ", "@ Bui #24"]) {
    assert.equal(composerMention(text, text.length)?.query, text.slice(1))
  }
  assert.equal(composerMention("@Build #13", 10)?.sigil, "#")
  assert.equal(composerMention("@file.md #42", 12)?.sigil, "#")
  const exact = "AuthenticationServiceRefactor"
  const collisions = Array.from({ length: 9 }, (_, i) => ({
    ...duplicate, path: "/collision/" + i, nativeId: "other-" + i, title: "AuthenticationServiceRefacto-r " + i, threadId: "collision-" + i,
  }))
  applyThreadTitles([{ thread, title: exact }])
  const { fuzzyScore } = await import("../src/lib/fuzzy")
  const files = collisions.map((row) => ({ score: fuzzyScore(exact.toLowerCase(), row.title.toLowerCase() + ".ts")!, path: row.title }))
  for (const count of [600, 5_000]) {
    const refs = [...collisions, ...many.slice(1, count - 9).map((row) => row.ref), target]
    const crowded = transcriptIndex(refs, (ref) => ref.threadId, () => undefined)
    const hits = matchingTranscripts(crowded, exact, threadTitle).map(({ score, item }) => ({ score, path: item.ref.path }))
    assert.equal(topReferences([...hits, ...files])[0]?.path, target.path, "an exact name beats high-scoring fuzzy titles and paths")
  }
  prefetchThreadReferences(selected, catalog)
  applyThreadTitles([{ thread, title: "Other window" }])
  const sentAgain = await prepareThreadReferences(selected, catalog, referenceName)
  const savedToken = threadToken(target.harness, savedId)
  prefetchThreadReferences(savedToken, catalog)
  assert.equal(savedChecks, 0, "an unsubmitted draft does not read an archive")
  const savedDraft = savedToken + " " + savedToken
  const conversations = await prepareThreadReferences(savedDraft, catalog)
  assert.equal(savedChecks, 1)
  const savedMessage = writeDraft({ draft: savedDraft, records: [], conversations })
  assert.match(savedMessage.text, /Renamed saved Thread/)
  assert.match(savedMessage.text, /thread_history/)
  assert.doesNotMatch(savedMessage.text, /bundle is unavailable/)
  assert.deepEqual(savedMessage.files, [])
  const cold = { ...target, sessionId: crypto.randomUUID(), copyOnly: undefined, archived: true, cold: true as const }
  prefetchThreadReferences(selected, [cold])
  assert.equal(savedChecks, 1)
  const resolved = await prepareThreadReferences(selected, [cold])
  assert.equal(resolved.get(selected)?.ref, savedToken.slice(1))
  const short = threadToken(target.harness, "chats:")
  assert.equal((await prepareThreadReferences(short, [cold])).get(short)?.unavailable, true)
  assert.deepEqual(paths, [target.path], "only the picked transcript was read, once")
  assert.equal(sentAgain.get(selected)?.context?.title, "Other window")
  assert.deepEqual(search("Other window"), [original, target])
  const samePath = [target, { ...duplicate, path: target.path }]
  assert.equal(threadLabelKey(selected, samePath), "")
  assert.equal((await prepareThreadReferences(selected, samePath, referenceName)).get(selected)?.context, null)
  assert.deepEqual(paths, [target.path], "decorating a reference cannot read a shared path")
  assert.deepEqual(search("Other window", transcriptIndex(samePath, (ref) => ref.threadId, () => undefined)), [])
  const firstPath = Promise.withResolvers<{ thread: string; title: string }>()
  const secondPath = Promise.withResolvers<{ thread: string; title: string }>()
  writes.push(firstPath, secondPath)
  const legacy = { [original.path]: "First override", [target.path]: "Second override" }
  prefsStore.set({ titleOverrides: legacy })
  const one = rename("First edit")
  const two = renameThreadTitle({ thread, path: target.path, title: "Second edit", shown: "First edit" })
  applyThreadTitles([{ thread, title: "Generated during rename", source: "auto" }])
  firstPath.reject(new Error("Refused"))
  await one
  assert.equal(referenceName(original), "Second edit")
  secondPath.reject(new Error("Refused"))
  await two
  assert.deepEqual(prefsStore.get().titleOverrides, legacy)
  assert.equal(referenceName(original), "First override")
  assert.equal(referenceName(target), "Second override")
  const pending = Promise.withResolvers<{ thread: string; title: string }>()
  writes.push(pending)
  const overtaken = rename("Third edit")
  applyThreadTitles([{ thread, title: "Other window" }])
  pending.reject(new Error("Refused"))
  await overtaken
  assert.equal(referenceName(original), "Other window")
  assert.equal(prefsStore.get().titleOverrides[original.path], undefined)
  Reflect.deleteProperty(globalThis, "window")
  const id = crypto.randomUUID()
  const listing = {
    threadId: thread, sessionId: crypto.randomUUID(), elsewhere: "Other device", revision: 0, createdAt: 1,
    session: { id, harness: target.harness, cwd: "/repo", status: "ready" as const, connection: "hibernated" as const, modes: [], currentMode: null, configOptions: [] },
    threadTitle: "Published title", quietSince: 2,
  }
  listLive([listing])
  assert.deepEqual(search("Published title"), [original, target])
  listLive([{ ...listing, threadTitle: "After reconnect" }])
  assert.match(renderToStaticMarkup(<DraftChip />), /After reconnect/)
  unlistLive([id])
  const { peerReferenceId } = await import("@mako/host/contracts/cloud-history")
  const { referenceAccount } = await import("./lib/peer-reference")
  const { matchingPeers, peerReferences } = await import("../src/state/peer-references")
  referenceAccount("fixture", "reader")
  const source = { account: "fixture", device: "desktop", thread: crypto.randomUUID(), session: crypto.randomUUID(), conversation: id, generation: 2 }
  const fork = { ...listing, threadId: source.thread, sessionId: source.session, quietSince: undefined, accountListed: true as const,
    threadTitle: "Payment improvements", session: { ...listing.session, title: "Payment improvemnets", cwd: "/worktrees/retry" },
    rail: { source, project: { folder: "/repo" }, worktree: { branch: "retry" } } }
  listLive([fork])
  const peerToken = threadToken(fork.session.harness, peerReferenceId(source, fork.session.harness))
  for (const phrase of ["Payment improvements", "payment improvemnets", "pay imp", "retry", "repo"]) {
    const hits = matchingPeers(peerReferences(), phrase, new Set())
    assert.equal(hits.length, 1)
    const hit = hits[0]!.item
    const text = "See @" + phrase
    const picked = replaceMention(text, composerMention(text, text.length)!, threadToken(hit.harness, hit.id))
    assert.equal(picked.text, "See " + peerToken + " ")
  }
  assert.equal(matchingPeers(peerReferences(), "Payment", new Set([source.session])).length, 0)
  function PeerChip() {
    return <ReferenceOverlay text={peerToken} attachments={[]} labels={threadLabelMap(useReferenceLabelKey(peerToken))} />
  }
  assert.match(renderToStaticMarkup(<PeerChip />), /Payment improvements/)
  prefetchThreadReferences(peerToken, catalog)
  const peerDraft = await prepareThreadReferences(peerToken, catalog)
  const peerSent = writeDraft({ draft: peerToken, records: [], conversations: peerDraft })
  assert.match(peerSent.text, /thread_history/)
  assert.match(render(peerSent.text), /Payment improvements/)
  assert.equal(sentDraft(readSent(peerSent.text)).text, peerToken)
  assert.deepEqual(paths, [target.path])
  referenceAccount("other", "reader")
  assert.equal((await prepareThreadReferences(peerToken, catalog)).get(peerToken)?.unavailable, true)
  referenceAccount("fixture", "reader")
  listLive([{ ...fork, readRefusal: "sharing" }])
  assert.equal(matchingPeers(peerReferences(), "Payment", new Set())[0]?.item.blocked, "No longer shared")
  assert.equal((await prepareThreadReferences(peerToken, catalog)).get(peerToken)?.unavailable, true)
  unlistLive([id])
  listLive([{ ...fork, listedRefusal: "placement" }])
  const match = () => matchingPeers(peerReferences(), "Payment", new Set())[0]?.item
  assert.equal(match()?.blocked, "Session moved", "a first listing admits a refused row")
  listLive([{ ...fork, readRefusal: null, rail: { ...fork.rail, source: { ...source, generation: 3 } } }])
  assert.equal(match()?.blocked, "Session moved", "another placement cannot restore access")
  listLive([{ ...fork, readRefusal: null }])
  assert.ok(match() && !match()?.blocked, "an inactive row recovers without opening its transcript")
  listLive([{ ...fork, readRefusal: "sharing" }])
  listLive([{ ...fork, rail: { ...fork.rail, source: { ...source, generation: 3 } } }])
  assert.ok(match() && !match()?.blocked, "a replacement does not inherit the refusal")
  unlistLive([id])
  listLive([{ ...fork, readRefusal: "sharing" }])
  assert.equal(match()?.blocked, "No longer shared")
  unlistLive([id])
  // A quiet owner is said, not refused: linking reads nothing, and thread_history checks access when it reads.
  listLive([{ ...fork, quietSince: 5 }])
  const quiet = matchingPeers(peerReferences(), "Payment", new Set())[0]?.item
  assert.equal(quiet?.blocked, undefined)
  assert.equal(quiet?.status, "Offline")
  assert.equal((await prepareThreadReferences(peerToken, catalog)).get(peerToken)?.peerTitle, "Payment improvements")
  unlistLive([id])
  listLive([{ ...fork, rail: { ...fork.rail, source: { ...source, generation: 3 } } }])
  assert.equal((await prepareThreadReferences(peerToken, catalog)).get(peerToken)?.unavailable, true)
  unlistLive([id])
  // The host qualifies both window addresses when a second Session uses the same journal ID.
  const { createHash } = await import("node:crypto")
  const { account, device, generation, thread: ownerThread, session } = source
  const digest = createHash("sha256").update(JSON.stringify([account, device, generation, ownerThread, session, id, fork.session.harness])).digest("hex")
  const view = `peer-view:${session}:${digest}:${id}`
  const qualified = { ...fork, session: { ...fork.session, id: view } }
  listLive([qualified])
  assert.equal(matchingPeers(peerReferences(), "Payment", new Set())[0]?.item.id, peerReferenceId(source, fork.session.harness))
  unlistLive([view])
  listLive([{ ...qualified, rail: { ...fork.rail, source: { ...source, generation: 3 } } }])
  assert.equal(matchingPeers(peerReferences(), "Payment", new Set()).length, 0, "an old window cannot select a new placement")
  unlistLive([view])
  assert.deepEqual(search("After reconnect"), [])
  assert.deepEqual(search("Other window"), [original, target])
  applyThreadTitles([{ thread, title: null }, { thread: duplicate.threadId, title: null }])
  assert.equal(search("Other window").length, 0)
  threadsStore.set({ threads: [referenced] })
}
console.log("thread reference ui ok")
