import assert from "node:assert/strict"
import type { Element, Root } from "hast"
import { unified } from "unified"
import { visit } from "unist-util-visit"
import { parseProse } from "../src/lib/parsed-markdown"
import { markdownFileTarget, plainMediaPaths } from "../src/lib/file-citations"
import { inlineFileLinks, inlineFileSpellings, pageLink, withPageQuery } from "../src/lib/inline-file-links"
import { rehypeAssetGroups } from "../src/lib/markdown-asset-groups"
import { VideoPlayback, type PlaybackDocument, type PlayableVideo } from "../src/lib/video-playback"
import { MediaGallery } from "../src/components/viewer/media-gallery-store"
import { MEDIA_GRID_TILES, mediaBox, mediaGridColumns, mediaRows, naturalSize, tileAspect, visualAsset } from "../src/components/viewer/media-tile-layout"

/**
 * What the transcript decides about media without a window: which paths in
 * prose become previews, how a collection lays out, and when a video
 * pauses. Rendering is covered by the screenshots of the fixture page.
 */

// Withdrawing one preview must dismiss its lightbox even if other items remain.
{
  const gallery = new MediaGallery()
  const seen: (string | null)[] = []
  let requests = 0
  const item = { name: "picture.png", element: () => null, request: () => { requests++ }, retry: () => false }
  gallery.subscribe(() => seen.push(gallery.current))
  gallery.set("one", item)
  gallery.set("two", item)
  gallery.open("one")
  gallery.set("one", { ...item, error: "Unavailable" })
  gallery.delete("one")
  gallery.open("one")
  assert.deepEqual(seen, ["one", "one", null])
  assert.equal(gallery.snapshot(), -1)
  gallery.open("two")
  assert.equal(requests, 2)
}

function elements(tree: Root, tag: string): Element[] {
  const found: Element[] = []
  visit(tree, "element", (node: Element) => { if (node.tagName === tag) found.push(node) })
  return found
}
const firstParagraph = (markdown: string) => elements(parseProse(markdown), "p")[0]
const links = (markdown: string) => elements(parseProse(markdown), "a").map((node) => String(node.properties.href))

// Plain-text paths to media and pages link, outside code and links; other paths stay prose.
assert.deepEqual(plainMediaPaths("Saved to /tmp/shots/home.png."), [{ index: 9, path: "/tmp/shots/home.png" }])
assert.deepEqual(plainMediaPaths("See ~/Desktop/flow.mp4, ./out/report.html and ../site/index.htm!").map((found) => found.path), ["~/Desktop/flow.mp4", "./out/report.html", "../site/index.htm"])
assert.deepEqual(plainMediaPaths("Edit /etc/hosts and /src/app.ts, then open https://example.test/a.png or a/b.png"), [])
assert.deepEqual(plainMediaPaths("(/private/tmp/x/rec.webm)").map((found) => found.path), ["/private/tmp/x/rec.webm"])
const report = "D:\\Review\\report.md"
const driveImage = "D:\\Review\\shot.png"
for (const href of [report, "D:/Review/report.md", "file:///D:/Review/report.md", "vscode://file/D:/Review/report.md"]) {
  const [link] = links("[Report](" + href + "#L7)")
  assert.equal(markdownFileTarget(link)?.path, report)
  assert.equal(markdownFileTarget(link)?.line, 7)
}
assert.equal(markdownFileTarget(links("Read `D:\\Review files\\report.md`")[0])?.path, "D:\\Review files\\report.md")
assert.deepEqual(inlineFileLinks(firstParagraph("Saved to D:\\Review\\shot.png and /tmp/shot.png.")), [driveImage, "/tmp/shot.png"])
assert.deepEqual(inlineFileLinks(firstParagraph("Saved to D:/Review/shot.png.")), [driveImage])
assert.deepEqual(plainMediaPaths("https://example.com/D:/shot.png and D:\\Review\\report.md"), [])
for (const href of ["file://server/share/a.png", "D://server/a.png", "D:%5C%5Cserver/a.png", "D:report.md", "D:/a.md:stream", "D:/a%00.png", "\\\\server\\share\\a.png", "https://example.com/a.png", "javascript:alert(1)"]) {
  assert.equal(markdownFileTarget(href), null, href)
}
assert.deepEqual(plainMediaPaths("no paths here"), [])
assert.deepEqual(links("The screenshot is at /tmp/shots/home.png and the run at ~/runs/flow.mp4."), ["/tmp/shots/home.png", "~/runs/flow.mp4"])
assert.deepEqual(links("Code keeps it: `/tmp/a.png`, and\n\n```\n/tmp/b.png\n```"), ["/tmp/a.png"], "a backticked path links as before; a code block stays code")
assert.deepEqual(links("[home](/tmp/x.png) and https://example.test/y.png"), ["/tmp/x.png", "https://example.test/y.png"], "a link's own text is never linked again")
assert.deepEqual(inlineFileLinks(firstParagraph("Saved to /tmp/shots/home.png.")), ["/tmp/shots/home.png"], "a plain path previews like a backticked one")

// A bare name previews only as a picture, video or audio the host resolves through the Thread's touches.
assert.deepEqual(inlineFileSpellings(firstParagraph("Made `home.png` and `notes.md`, see `/tmp/flow.mp4`.")), [
  { spelling: "home.png", bare: true },
  { spelling: "/tmp/flow.mp4", bare: false },
])
assert.deepEqual(inlineFileLinks(firstParagraph("Made `home.png` and `/tmp/flow.mp4`.")), ["/tmp/flow.mp4"], "bare names wait on the host")
assert.deepEqual(inlineFileSpellings(firstParagraph("Edited `utils.ts`.")), [], "a bare source file stays a link")

// A page's link keeps what it asks of the page, apart from the page's name: the page is read without it, shown with it.
assert.deepEqual(markdownFileTarget("file:///work/walk/objview.html?f=chair.glb&webgl=1"), { path: "/work/walk/objview.html", line: undefined, endLine: undefined, query: "?f=chair.glb&webgl=1" })
assert.deepEqual(markdownFileTarget("walk/viewer.html?model=chair.json#top"), { path: "walk/viewer.html", line: undefined, endLine: undefined, anchor: "top", query: "?model=chair.json" })
assert.equal(markdownFileTarget("file:///work/shots/home.png?v=2")?.query, undefined, "only a page's link carries a query")
assert.deepEqual(inlineFileSpellings(firstParagraph("See [a](walk/viewer.html?id=1) and [b](walk/viewer.html?id=2).")), [
  { spelling: "walk/viewer.html", bare: false, query: "?id=1" },
  { spelling: "walk/viewer.html", bare: false, query: "?id=2" },
], "one page asked two things is two pages")
assert.deepEqual(pageLink("walk/viewer.html?id=1"), { path: "walk/viewer.html", query: "?id=1" })
assert.deepEqual(pageLink("shots/odd?name.png"), { path: "shots/odd?name.png" }, "a picture's `?` is its name's")
assert.equal(withPageQuery("mako-app://desk/__mako_file/asset/p/s/viewer.html?client=c1", "?id=1"), "mako-app://desk/__mako_file/asset/p/s/viewer.html?id=1&client=c1")
assert.equal(withPageQuery("https://files.example/file/asset/p/s/viewer.html", "?id=1"), "https://files.example/file/asset/p/s/viewer.html?id=1")

// One list item's files are found as a paragraph's are.
const item = elements(parseProse("- Home: /tmp/shots/home.png\n- Flow: `./out/flow.mp4`"), "li")
assert.deepEqual(item.map((node) => inlineFileSpellings(node).map((entry) => entry.spelling)), [["/tmp/shots/home.png"], ["./out/flow.mp4"]])

// A list of files and nothing else is one gallery; a list with words beside its files stays a list.
const grouped = (markdown: string) => {
  return unified().use(rehypeAssetGroups).runSync(parseProse(markdown))
}
const gallery = grouped("Shots:\n\n- /tmp/a.png\n- /tmp/b.png\n- `/tmp/c.mp4`\n\nDone.")
assert.equal(elements(gallery, "ul").length, 0)
assert.deepEqual(elements(gallery, "p").filter((node) => node.properties.dataAssetGroup).map((node) => node.children.filter((child) => child.type === "element").length), [3])
assert.equal(elements(grouped("- Home: /tmp/a.png\n- Pricing: /tmp/b.png"), "ul").length, 1)
assert.equal(elements(grouped("- /tmp/a.png\n\n- /tmp/b.png"), "ul").length, 0, "a loose list of files is a gallery too")
assert.equal(elements(grouped("- /tmp/a.png"), "ul").length, 1, "one file keeps its bullet")

// A collection of pictures and videos is a grid; one with any other file keeps its chips.
assert.equal(visualAsset({ id: "1", name: "home.png" }), true)
assert.equal(visualAsset({ id: "2", name: "flow.mp4" }), true)
assert.equal(visualAsset({ id: "3", name: "image", mimeType: "image/webp" }), true)
assert.equal(visualAsset({ id: "4", name: "report.pdf" }), false)
assert.equal(visualAsset({ id: "5", name: "report.html" }), false)
assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 12].map(mediaGridColumns), [1, 2, 3, 2, 3, 3, 3, 3])
assert.equal(MEDIA_GRID_TILES, 6)
// A grid's tiles take their pictures' own shapes, sharing each row's height: a portrait screenshot beside two wide ones stays whole.
const shot = (id: string, width: number, height: number) => ({ id, name: `${id}.png`, size: { width, height } })
const [row] = mediaRows([shot("a", 1280, 800), shot("b", 750, 1000), shot("c", 1280, 800)])
assert.deepEqual(row?.tiles.map((tile) => [tile.item.id, tile.aspect]), [["a", 1.6], ["b", 0.75], ["c", 1.6]])
assert.equal(row?.filler, 0)
assert.equal(tileAspect(undefined), 1.6, "an unknown size holds a screenshot's usual shape")
assert.equal(tileAspect({ width: 300, height: 3000 }), 0.75, "a very tall picture crops to the narrowest tile")
assert.equal(tileAspect({ width: 6000, height: 600 }), 21 / 9, "a panorama crops to the widest")
const five = mediaRows(["a", "b", "c", "d", "e"].map((id) => shot(id, 1600, 1000)))
assert.deepEqual(five.map((each) => [each.tiles.length, each.filler]), [[3, 0], [2, 1.6]], "a short last row keeps the rows' height, its missing tile's share left empty")
assert.deepEqual(mediaRows([shot("a", 1600, 1000), shot("b", 1600, 1000), shot("c", 1600, 1000), shot("d", 1600, 1000)]).map((each) => each.tiles.length), [2, 2])

// Video: nothing loads until near, one plays at a time, off screen, hidden or unmounted pauses.
class FakeVideo implements PlayableVideo {
  paused = true
  preload = "auto"
  pauses = 0
  play() { this.paused = false }
  pause() { this.paused = true; this.pauses += 1 }
}
class FakeDocument implements PlaybackDocument<FakeVideo> {
  hidden = false
  fullscreenElement: { contains(video: FakeVideo): boolean } | null = null
  listeners = new Set<() => void>()
  addEventListener(_type: "visibilitychange", listener: () => void) { this.listeners.add(listener) }
  removeEventListener(_type: "visibilitychange", listener: () => void) { this.listeners.delete(listener) }
  hide(hidden: boolean) { this.hidden = hidden; for (const listener of this.listeners) listener() }
}
const page = new FakeDocument()
const playback = new VideoPlayback(page)
const first = new FakeVideo()
const second = new FakeVideo()
const one = playback.attach(first)
const two = playback.attach(second)
assert.equal(first.preload, "none", "nothing loads before it's near the viewport")
one.near()
assert.equal(first.preload, "metadata")
assert.equal(second.preload, "none")
first.play()
one.playing()
second.play()
two.playing()
assert.deepEqual([first.paused, second.paused], [true, false], "starting one pauses the other")
two.shown(false)
assert.equal(second.paused, true, "scrolled out of view, it pauses")
second.play()
two.playing()
two.shown(true)
assert.equal(second.paused, false, "scrolling back never starts or stops it")
page.hide(true)
assert.equal(second.paused, true, "a hidden window pauses it")
page.hide(false)
second.play()
two.playing()
page.fullscreenElement = { contains: (video: FakeVideo) => video === second }
page.hide(true)
two.shown(false)
assert.equal(second.paused, false, "fullscreen keeps playing when the window hides")
page.fullscreenElement = { contains: (video: FakeVideo) => video === first }
first.play()
one.playing()
assert.equal(second.paused, true)
page.hide(true)
assert.equal(first.paused, false, "a video inside the fullscreen element counts as fullscreen")
page.fullscreenElement = null
page.hide(false)
one.release()
assert.equal(first.paused, true, "unmounting pauses it")
second.play()
two.playing()
assert.equal(second.paused, false, "the one left plays on its own")
two.release()
assert.equal(page.listeners.size, 0, "the last player gone, nothing listens")

console.log("Media view: plain and bare media paths preview through the host, list items like paragraphs, grids for media only, and videos load late and pause off screen, hidden and unmounted, one at a time")

// A picture never draws larger than its own pixels, one to a device pixel: a
// 320×160 chart is 320 CSS pixels wide on a 1x display and 160 on a 2x one,
// in the lightbox's Fit, inline and in a tile alike. Only Actual size draws
// exactly this, whatever the box.
assert.deepEqual(naturalSize(320, 160, 1), { width: 320, height: 160 })
assert.deepEqual(naturalSize(320, 160, 2), { width: 160, height: 80 })
assert.deepEqual(naturalSize(2704, 1694, 2), { width: 1352, height: 847 })
assert.deepEqual(naturalSize(100, 100, 1.5), { width: 66.67, height: 66.67 })
assert.equal(naturalSize(undefined, 160, 2), undefined, "unknown until its size is")
assert.equal(mediaBox(1200, 2400, 3, true).width, "min(100%, 30rem, 15.000rem, 400px, 20.000svh)", "a portrait leaves room for the answer on a phone")
assert.equal(mediaBox(1200, 2400, 3).width, "min(100%, 30rem, 15.000rem, 400px)", "desktop retains the original fit")
assert.equal(mediaBox(320, 160, 2).width, "min(100%, 30rem, 60.000rem, 160px)", "inline: no wider than its device pixels")
assert.equal(mediaBox(320, 160).width, "min(100%, 30rem, 60.000rem, 320px)")
