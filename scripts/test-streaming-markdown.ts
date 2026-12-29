import assert from "node:assert/strict"
import { toHtml } from "hast-util-to-html"
import { growingFence, StreamCuts, streamPieces, streamingMarkdown } from "../src/lib/streaming-markdown"
import { startsWithText } from "../src/lib/text-head"
import { growingTable } from "../src/lib/growing-table"
import { parseProse } from "../src/lib/parsed-markdown"
import { LIVE_AHEAD_MS, LIVE_FRAME_MS } from "@mako/host/contracts/live-conversations"
import { STREAM_FRAME_MAX_MS, STREAM_FRAME_MIN_MS, STREAM_FRAME_MS, StreamFrames, streamFrameMs, type StreamClock } from "../src/lib/stream-frames"

// A worker reply for only the new rows joins to exactly what a full parse would have sent,
// including offsets under inline formatting, citation links and the newlines between rows.
{
  const header = "Name | Notes | Source\n:--- | :---: | ---:\n"
  let text = header + "| **First** | [later] | β 🚀 |\n".repeat(145)
  let tree = parseProse(text)
  for (const rows of [
    "| a\\|b | `code\\|span` | [example](https://example.com) |\n",
    "|\t**字**\t| `./src/main.ts:12` | ~~old~~ &amp; new |\n| missing |\n",
    "| x | ![alt](./a.png) | <https://example.com> | extra |\n",
    "|---|---|---|\n|\n| [later]: example | <b>hi</b> | 🚀 |\n",
  ]) {
    const before = structuredClone(tree)
    const next = text + rows
    const delta = growingTable({ text, tree }, next)
    assert.ok(delta)
    assert.equal(delta.text, header + rows)
    const joined = delta.join(structuredClone(parseProse(delta.text)))
    assert.deepEqual(tree, before)
    assert.ok(joined)
    assert.deepEqual(joined, parseProse(next))
    tree = joined
    text = next
  }
  const previous = { text, tree }
  for (const next of [
    text, text.slice(0, -1), text.replace("First", "Other") + "| row |\n",
    text + "| unfinished", text + "no leading pipe\n", text + "| cell\r\n",
    text + "| row |\n\n[later]: https://example.com\n", text + "| row |\n# Heading\n",
  ]) assert.equal(growingTable(previous, next), undefined)
  for (const prefix of [header, text.trimEnd(), "Intro\n\n" + text, "> quoted\n", "plain\n"]) {
    assert.equal(growingTable({ text: prefix, tree: parseProse(prefix) }, prefix + "| row |\n"), undefined)
  }
}

// What a streaming answer draws: whole structure, never half of one.
{
  const intro = "Here is the comparison:\n\n"
  // A table waits for its header and delimiter rows, then arrives a row at a time.
  assert.equal(streamingMarkdown(`${intro}| File | Lines |`), intro)
  assert.equal(streamingMarkdown(`${intro}| File | Lines |\n`), intro)
  assert.equal(streamingMarkdown(`${intro}| File | Lines |\n| --- | -`), intro)
  assert.equal(streamingMarkdown(`${intro}| File | Lines |\n| --- | --- |`), intro)
  const head = `${intro}| File | Lines |\n| --- | --- |\n`
  assert.equal(streamingMarkdown(head), head)
  assert.equal(streamingMarkdown(`${head}| app.ts | 4`), head)
  assert.equal(streamingMarkdown(`${head}| app.ts | 42 |\n`), `${head}| app.ts | 42 |\n`)
  // A header without pipes at its edge stays a paragraph until its delimiter would make it a heading.
  assert.equal(streamingMarkdown(`${intro}File | Lines\n--- |`), `${intro}File | Lines\n`)
  assert.equal(streamingMarkdown(`${intro}File | Lines\n--- | ---\nap`), `${intro}File | Lines\n--- | ---\n`)
  // A pipe in a sentence is not a table.
  const sentence = `${intro}Pipe it with \`a | b\` and go on`
  assert.equal(streamingMarkdown(sentence), sentence)
  assert.equal(streamingMarkdown(`${intro}| quoted pipe\nthen a word`), `${intro}| quoted pipe\nthen a word`)

  // A fence waits for its opening line; after that the code streams as code.
  assert.equal(streamingMarkdown(`${intro}\`\`\`type`), intro)
  assert.equal(streamingMarkdown(`${intro}\`\``), intro)
  assert.equal(streamingMarkdown(`${intro}~~~~py`), intro)
  const open = `${intro}\`\`\`typescript\nconst answer = 4`
  assert.equal(streamingMarkdown(open), open)
  // A closing fence shorter than the opener, or of the other character, closes nothing.
  const still = `${intro}\`\`\`\`md\n\`\`\`\n~~~\n| a | b |`
  assert.equal(streamingMarkdown(still), still)
  // After the fence closes, its lines are not mistaken for a table.
  const closed = `${intro}\`\`\`\n| a | b |\n\`\`\`\n\nDone`
  assert.equal(streamingMarkdown(closed), closed)

  // Paragraphs, lists and headings stream word by word.
  for (const text of ["I", "I'll look at what favicon the web UI", `${intro}- first\n- sec`, `${intro}## Head`, `${intro}1. one\n\n2. tw`, `${intro}**bold so f`])
    assert.equal(streamingMarkdown(text), text)
  // A last line that is only marks waits for the character that says what it is.
  assert.equal(streamingMarkdown("A paragraph\n-"), "A paragraph\n")
  assert.equal(streamingMarkdown("A paragraph\n==="), "A paragraph\n")
  assert.equal(streamingMarkdown(`${intro}- `), intro)
  assert.equal(streamingMarkdown(`${intro}- a`), `${intro}- a`)
  assert.equal(streamingMarkdown(""), "")
}

// Where a streaming answer's parse can be cut: only after a closed fence at the left edge and a blank line.
{
  const doc = "Intro\n\n```ts\nconst a = 1\n```\n\n- one\n\n- two\n\n```\nb\n```\n\nEnd"
  // Cut before each block of its own; a list with spaced items is one block, and so is a fence inside it.
  assert.deepEqual(streamPieces(doc), ["Intro\n\n", "```ts\nconst a = 1\n```\n\n", "- one\n\n- two\n\n", "```\nb\n```\n\n", "End"])
  // Prose and lists alone, most answers: cut before each paragraph, never before a list item (a list may go on there).
  assert.deepEqual(streamPieces("First.\n\nSecond.\n\n- a\n- b\n\nThird."), ["First.\n\n", "Second.\n\n- a\n- b\n\n", "Third."])
  // A loose list across blank lines is never cut.
  const loose = "1. one\n\n2. two\n\n   more of two\n\n3. three"
  assert.deepEqual(streamPieces(loose), [loose])
  // A fence inside a list item is not at the left edge: the list goes on after it.
  const nested = "- item\n\n  ```\n  code\n  ```\n\n  still the item\n- next"
  assert.deepEqual(streamPieces(nested), [nested])
  // A line leaving a nested fence's indent may end the item: nothing after it is cut.
  assert.deepEqual(streamPieces("- item\n\n  ```\n  a\n```\n\nAfter\n\nMore"), ["- item\n\n  ```\n  a\n```\n\nAfter\n\nMore"])
  // A fence still open is no cut; a fence closed with no blank line after it neither.
  assert.deepEqual(streamPieces("```\na\n\nb"), ["```\na\n\nb"])
  assert.deepEqual(streamPieces("```\na\n```\nb"), ["```\na\n```\nb"])
  assert.deepEqual(streamPieces("```\na\n```\n\n"), ["```\na\n```\n\n"])
  // A picture or a link alone may join the gallery above it: no cut before one.
  assert.deepEqual(streamPieces("![a](a.png)\n\n![b](b.png)\n\n[c](c.pdf)"), ["![a](a.png)\n\n![b](b.png)\n\n[c](c.pdf)"])
  // Indented text after a blank line goes on with the block above (an item, or indented code).
  assert.deepEqual(streamPieces("Para\n\n    code\n\nNext"), ["Para\n\n    code\n\n", "Next"])
  // A heading's underline never follows a blank line, so cutting there can't take it from its paragraph.
  assert.deepEqual(streamPieces("Title\n=====\n\nBody"), ["Title\n=====\n\n", "Body"])
  // Context that reaches across the document keeps it whole.
  for (const whole of [
    "See [docs][d].\n\n```\na\n```\n\n[d]: https://example.test",
    "Note[^1]\n\n```\na\n```\n\n[^1]: Footnote",
    "<details>\n\n```\na\n```\n\n</details>",
    "Text\r\n\r\n```\r\na\r\n```\r\n\r\nMore",
    "\uFEFFText\n\n```\na\n```\n\nMore",
  ])
    assert.deepEqual(streamPieces(whole), [whole])
  // Markup inside code is code: a fence of JSX still cuts.
  assert.equal(streamPieces("```tsx\n<div>\n[x]: y\n```\n\nAfter").length, 2)
  // Every piece rejoins to the answer exactly, at every length it streams through.
  for (let end = 0; end <= doc.length; end++) assert.equal(streamPieces(doc.slice(0, end)).join(""), doc.slice(0, end))
}

// Pieces parsed alone draw what the whole parse draws.
const html = (text: string) => toHtml(parseProse(text)).replace(/ data-source-line="\d+"/g, "").replace(/ id="[^"]*"/g, "").replace(/\n/g, "")
{
  const docs = [
    "Intro\n\n```ts\nconst a = 1\n```\n\n- one\n\n- two\n\n```\nb\n```\n\nEnd **bold**",
    "> quote\n```\ncode\n```\n\nSetext\n------\n\n| a | b |\n| - | - |\n| 1 | 2 |",
    "1. one\n```\ncode\n```\n\n2. two\n\n```\nx\n```\n\n---\n\n# Heading",
    "1. one\n\nA paragraph between.\n\n2. two\n\n> quote\n\n> another\n\n***\n\n- a\n\n  - nested\n\nEnd",
  ]
  for (const doc of docs) {
    const pieces = streamPieces(doc)
    assert.ok(pieces.length > 1, `expected cuts in ${JSON.stringify(doc)}`)
    assert.equal(pieces.map(html).join(""), html(doc))
  }
}

// The same on real answers, at the lengths they stream through: `MAKO_STREAM_CORPUS=<file.json>` names one, a list of
// `{ assistant }` turns (a transcript's prose, kept outside the repository).
if (process.env.MAKO_STREAM_CORPUS) {
  const { readFileSync } = await import("node:fs")
  const turns: Array<{ assistant: string }> = JSON.parse(readFileSync(process.env.MAKO_STREAM_CORPUS, "utf8")).turns
  let checked = 0
  for (const [index, { assistant }] of turns.entries()) {
    const step = Math.max(97, Math.floor(assistant.length / 12))
    for (let end = step; end < assistant.length + step; end += step) {
      const shown = streamingMarkdown(assistant.slice(0, end))
      const pieces = streamPieces(shown)
      if (pieces.length < 2) continue
      assert.equal(pieces.map(html).join(""), html(shown), `turn ${index} at ${end}`)
      checked += 1
    }
  }
  console.log(`streaming pieces: ${checked} cut prefixes of ${turns.length} real answers draw as the whole does`)
}

// A growing fence is literal text. Its visible tree agrees with remark even before a newline arrives.
{
  for (const opening of ["~~~ts", "````", "```c++"]) {
    const body = "\nexport const label = `résumé ✨\n\n\t| a | b |\n  value`\n\n"
    for (let i = 0; i <= body.length; i++) {
      const text = opening + "\n" + body.slice(0, i)
      const tree = growingFence(text)
      assert.ok(tree)
      assert.equal(toHtml(tree), toHtml(parseProse(text)))
    }
    const source = opening + "\nconst value = 42\n"
    const close = opening.match(/^[`~]+/)![0]
    for (let i = 1; i < close.length; i++) {
      const prefix = source + close.slice(0, i)
      assert.equal(streamingMarkdown(prefix), source)
      assert.equal(streamingMarkdown(prefix + "x"), prefix + "x")
    }
    assert.equal(growingFence(source + close), undefined)
    assert.equal(growingFence(source + close + "\n\nAfter"), undefined)
  }
  for (const text of ["~", "~~~ts", "  ~~~ts\nfoo", "~~~ts title\nfoo", "~~~ts\nfoo\r\n", "~~~ts\n\0", "> ~~~ts\n> foo"])
    assert.equal(growingFence(text), undefined)
  assert.match(toHtml(parseProse("Intro\n~~~ts\nconst x")), /data-partial-line/)
  assert.doesNotMatch(toHtml(parseProse("Intro\n~~~ts\nconst x\n")), /data-partial-line/)
  assert.doesNotMatch(toHtml(parseProse("Intro\n~~~ts\nconst x\n~~~")), /data-partial-line/)
}

// How a streaming answer repaints: the first token of a burst at once, then at most once a frame, the latest text each
// time; a pending paint survives later tokens; and a stop (StrictMode's simulated remount) leaves nothing that looks
// pending, so the next token paints.
{
  let now = 0
  const timers: Array<{ at: number; run: () => void; cleared: boolean }> = []
  const clock: StreamClock = {
    now: () => now,
    schedule: (run, ms) => {
      const timer = { at: now + ms, run, cleared: false }
      timers.push(timer)
      return () => void (timer.cleared = true)
    },
  }
  /** Moves the clock to `to`, running each timer due by then, in order. */
  const advance = (to: number) => {
    for (;;) {
      const due = timers.filter((timer) => !timer.cleared && timer.at <= to).sort((left, right) => left.at - right.at)[0]
      if (!due) break
      now = due.at
      due.cleared = true
      due.run()
    }
    now = to
  }
  const painted: Array<[number, string]> = []
  const frames = new StreamFrames((text) => painted.push([now, text]), clock)
  frames.next("I")
  advance(0)
  assert.deepEqual(painted, [[0, "I"]], "the first token paints at once, not a frame later")
  // A steady stream, a token every 4 ms: a paint every frame (three of the frames text is said ahead on, for a piece this
  // small), each the latest text.
  let text = "I"
  for (let at = 4; at <= 128; at += 4) {
    advance(at)
    text += ` t${at}`
    frames.next(text)
  }
  advance(400)
  const steady = Array.from({ length: Math.floor(128 / STREAM_FRAME_MIN_MS) + 2 }, (_, index) => index * STREAM_FRAME_MIN_MS)
  assert.deepEqual(painted.map(([at]) => at), steady, "at most once a frame under a steady stream")
  assert.equal(painted.at(-1)?.[1], text, "and the last paint is the latest text")
  assert.equal(frames.pending, false)
  // A paint that parses a big piece waits by that piece's size, whatever the text's own length.
  const big = new StreamFrames((shown) => painted.push([now, shown]), clock)
  big.next("a", 1_500)
  advance(400)
  big.next("ab", 1_500)
  assert.equal(big.pending, true)
  big.next("abc", 1)
  advance(449)
  assert.notEqual(painted.at(-1)?.[1], "abc", "a pending paint keeps its time, whatever comes meanwhile")
  advance(450)
  assert.deepEqual(painted.at(-1), [450, "abc"], "1,500 characters to parse paint every 50 ms")
  // A pause, then the next burst: its first token paints at once again.
  frames.next(`${text} after a tool call`)
  advance(600)
  assert.deepEqual(painted.at(-1), [450, `${text} after a tool call`])
  // StrictMode's remount: the cleanup stops a pending paint, the effect runs again, and that paint comes.
  frames.next(`${text} more`)
  frames.stop()
  frames.next(`${text} more`)
  advance(700)
  assert.deepEqual(painted.at(-1), [600, `${text} more`], "a stop leaves nothing that looks pending")
  frames.next("settled")
  frames.stop()
  advance(1_000)
  assert.notEqual(painted.at(-1)?.[1], "settled", "a stopped paint never comes")
  // A piece is parsed again on every paint: a small one paints every STREAM_FRAME_MIN_MS, a long one less often, never
  // less than every STREAM_FRAME_MAX_MS.
  assert.equal(streamFrameMs(500), STREAM_FRAME_MIN_MS)
  assert.equal(streamFrameMs(900), STREAM_FRAME_MIN_MS)
  assert.equal(streamFrameMs(1_500), STREAM_FRAME_MS)
  assert.equal(STREAM_FRAME_MIN_MS, 3 * LIVE_AHEAD_MS, "three of the frames text is said ahead on")
  assert.ok(streamFrameMs(5_000) > 80 && streamFrameMs(5_000) <= STREAM_FRAME_MAX_MS)
  assert.equal(streamFrameMs(1_000_000), STREAM_FRAME_MAX_MS)
  // The host sends a stream's batches on this frame (`LIVE_FRAME_MS`): each one paints as it lands, none waits on a paint.
  assert.equal(STREAM_FRAME_MS, LIVE_FRAME_MS)
  const paintedAt: number[] = []
  const batches = new StreamFrames(() => paintedAt.push(now), clock)
  const start = now
  for (let at = start + 1; at <= start + 501; at += LIVE_FRAME_MS) {
    advance(at)
    batches.next(`batch ${at}`)
    advance(at)
    assert.equal(paintedAt.at(-1), at, "a batch on the host's frame paints the moment it lands")
  }
}

// One answer's readings kept between its paints (`StreamCuts`) read only what each paint added, and say exactly what
// reading the whole text each time says: on every prefix of answers built from the lines that change a reading (fences
// open, closed and nested in a list, tables arriving, definitions, HTML, a carriage return, a byte-order mark), a paint
// at a time and now and then a text that doesn't go on from the last one.
{
  const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  const lines = ["Words of a paragraph.", "", "- item", "  - nested", "1. one", "   more of one", "```ts", "```", "~~~", "~~~~py", "  ```",
    "    indented code", "| a | b |", "| --- | --- |", "|---|", "--- | ---", "| x | y |", "> quote", "> ```", "[ref]: https://example.com",
    "[^1]: note", "<div>", "![shot](a.png)", "[link](b)", "# Heading", "===", "---", "-", "``", "  - ```js", "  const x = 1", "  ```",
    "carriage\r", "\uFEFFmark", "\t\ttab", " ", "a|b"]
  let paints = 0
  for (let seed = 1; seed <= 120; seed++) {
    const random = rng(seed)
    const doc = Array.from({ length: 5 + Math.floor(random() * 40) }, () => lines[Math.floor(random() * lines.length)]!).join("\n") + (random() < 0.5 ? "\n" : "")
    const drawnThenCut = new StreamCuts()
    const cutAlone = new StreamCuts()
    for (let at = 0; at <= doc.length; at += 1 + Math.floor(random() * 4)) {
      if (random() < 0.02) at = Math.floor(random() * at)
      const text = doc.slice(0, at)
      const drawn = streamingMarkdown(text)
      assert.equal(drawnThenCut.drawn(text), drawn, JSON.stringify(text))
      assert.deepEqual(drawnThenCut.pieces(drawn), streamPieces(drawn), JSON.stringify(drawn))
      assert.deepEqual(cutAlone.pieces(text), streamPieces(text), JSON.stringify(text))
      paints++
    }
  }
  assert.ok(paints > 5_000)
  assert.ok(startsWithText("abc", "ab") && startsWithText("ab", "ab") && startsWithText("ab", "") && !startsWithText("ab", "abc") && !startsWithText("abc", "ac"))
}

console.log("PASS: streaming markdown draws whole structure and cuts its parse only where what follows parses the same alone, and repaints the first token of a burst at once, then once a frame")
