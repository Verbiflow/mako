import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { Exchange } from "../src/components/transcript/exchange"
import { TranscriptSourceContext } from "../src/components/transcript/source-context"
import { attachmentReference } from "../src/lib/attachment-references"
import type { Attachment } from "../src/lib/attachments"
import { writeDraft } from "../src/lib/context/draft"
import type { Exchange as ExchangeData } from "../src/lib/exchanges"

/**
 * A text file and a picture sent with a message, drawn once each in the person's bubble (`Prompt`). The host keeps a
 * sent file as a copy of its own (`LiveAssets.retainPrompt`), so the message's attachments name that copy while its
 * words' context block names the staged file: the text file is its chip in the words and nothing more; the picture is
 * its chip and its picture.
 */
// The desk's window reads idle time and its matchMedia as it lays out; a static render has neither.
Reflect.set(globalThis, "window", { requestIdleCallback: () => 0, cancelIdleCallback: () => undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })

const notes: Attachment = { id: "notes", index: 1, name: "packing-notes.txt", mimeType: "text/plain", size: 22, kind: "text", stagedPath: "/tmp/mako-attachments/packing-notes.txt" }
const map: Attachment = { id: "map", index: 2, name: "trail-map.png", mimeType: "image/png", size: 68, kind: "image", stagedPath: "/tmp/mako-attachments/trail-map.png" }
const sent = writeDraft({ draft: `What do these say? ${attachmentReference(notes)} ${attachmentReference(map)}`, records: [notes, map] }).text
/** Each file as the host keeps it: a copy named by its content, under another folder. */
const kept = (file: Attachment) => ({ type: "attachment" as const, name: file.name, mimeType: file.mimeType, source: { kind: "file" as const, path: `/tmp/mako-assets/0f3a9c1e-${file.name}` } })
const exchange: ExchangeData = {
  id: "sent",
  prompt: { id: "sent", role: "user", timestamp: Date.parse("2026-11-20T10:00:00.000Z"), blocks: [{ type: "text", text: sent }, kept(notes), kept(map)] },
  response: [],
  system: [],
}
const html = renderToStaticMarkup(
  <TranscriptSourceContext value={{ threadPath: "/fixture/sent-attachments" }}>
    <Exchange exchange={exchange} />
  </TranscriptSourceContext>
)
const bubble = html.slice(html.indexOf("group/prompt"))
assert.ok(html.includes("group/prompt"), "the person's bubble is drawn")
const paths = Array.from(bubble.matchAll(/data-copy-file="([^"]+)"/g), (match) => match[1]!)
assert.deepEqual(paths.filter((path) => path.endsWith("packing-notes.txt")), ["/tmp/mako-attachments/packing-notes.txt"], "the text file draws once, as its chip in the words")
assert.equal(paths.filter((path) => path.endsWith("trail-map.png")).length, 2, "the picture draws as its chip and as itself")

console.log("Sent attachments: a sent text file and picture draw once each in the person's bubble, though the host keeps them under other paths")
