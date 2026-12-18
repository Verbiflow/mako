/** The desk's side of an element pick, without React or a host: ordering the
 * chooser's tabs, turning a pick into composer context (one chip per
 * element, the comment once), and the start, wait and settle loop over a
 * stand-in bridge. Run: tsx --tsconfig tsconfig.app.json scripts/test-element-pick-state.ts */
import assert from "node:assert/strict"
import { pinInputs, pinProblem, targetAt } from "@/lib/frozen-pins"
import type { ElementPick, ElementPickState, FreezeStatus } from "@mako/host/contracts/element-picks"
import type { PickGuard } from "@/state/element-picks"
import type { ContextInput } from "@/lib/context-detail"

const added: ContextInput[] = []
const calls: string[] = []
let surfaced = 0
let accept = true
let text = ""
const destinations: Array<string | undefined> = []
const sends: PickGuard[] = []
let frameStatus: FreezeStatus = "same"
let capture: Promise<void> | undefined
const button = { tag: "button", x: 10, y: 10, width: 20, height: 20 }
const region = { tag: "region", x: 40, y: 20, width: 12, height: 40 }
let hostSource = "a"
let startGate: Promise<ElementPickState> | undefined
let finish: ((state: ElementPickState) => void) | undefined
const events = new EventTarget()
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: Object.assign(events, {
    mako: {
      elementPickSource: async (conversation: string, source: string) => conversation === "c1" && source === hostSource,
      checkElementFrame: async () => frameStatus,
      freezeElementPick: async ({ id }: { id: string }) => {
        await capture
        return { id, x: 0, y: 100, width: 100, height: 100, png: "FRAME_BYTES",
          targets: [button], masks: [{ x: 75, y: 25, width: 20, height: 30 }] }
      },
      startElementPick: async (request: { id: string }) => {
        calls.push(`start ${"target" in request ? "tab" : "conversation"}`)
        if (startGate) return startGate
        return { status: "picking", title: "Pricing", url: "http://localhost:5173/pricing" }
      },
      waitElementPick: (id: string) => {
        calls.push(`wait ${id.length > 0}`)
        return new Promise<ElementPickState>((resolve) => { finish = resolve })
      },
      cancelElementPick: async () => {
        calls.push("cancel")
        return null
      },
      surfaceWindow: async () => { surfaced++ },
    },
  }),
})
events.addEventListener("mako:add-context", (event) => {
  if (!(event instanceof CustomEvent) || !accept) return
  if (event instanceof AddContextEvent) destinations.push(event.conversation)
  added.push(event.detail)
  text += event.detail.label
  event.preventDefault()
})

const { AddContextEvent } = await import("../src/state/composer-context.ts")
const { controlPreviewStore } = await import("../src/state/control-preview.ts")
const { bindPickComposer, orderTabs, pickContexts, elementPicks, elementPicksStore, tabHost } = await import("../src/state/element-picks.ts")

const tabs = [
  { browser: "chrome", tab: "a", title: "Docs", url: "https://docs.example.com/", inUse: false },
  { browser: "chrome", tab: "b", title: "App", url: "http://localhost:20140/pricing", inUse: false },
  { browser: "chrome", tab: "c", title: "Other port", url: "http://localhost:3000/", inUse: true },
]
const ordered = orderTabs(tabs, { host: "mako-thread.thread.localhost", port: 20140 })
assert.deepEqual(ordered.app.map((tab) => tab.tab), ["b"], "a loopback tab on the app's port is the Thread's app, whatever loopback name it uses")
assert.deepEqual(ordered.other.map((tab) => tab.tab), ["a", "c"], "the rest keep the browser's order")
assert.deepEqual(orderTabs(tabs).app, [], "without a running app nothing is first")
assert.equal(tabHost("http://localhost:20140/pricing"), "localhost:20140")

const element = (label: string, extra: Partial<ElementPick["elements"][number]> = {}): ElementPick["elements"][number] => ({
  tag: "button",
  selector: "button.cta",
  html: "<button class=\"cta\">\n  Save\n</button>",
  styles: "display: inline-block",
  box: { x: 1, y: 2, width: 30, height: 20 },
  label,
  frame: false,
  ...extra,
})
const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64")
const single: ElementPick = {
  url: "http://localhost:5173/",
  title: "Plans",
  comment: "Make it the primary colour",
  send: false,
  elements: [element("PlanCard", { role: "button", name: "Start a trial", component: "PlanCard", source: { file: "src/PlanCard.tsx", line: 13, column: 7 }, image: { data: png, mimeType: "image/png" } })],
}
const [one] = pickContexts(single)
assert.ok(one)
assert.equal(one.label, "PlanCard")
assert.equal(one.text, undefined)
assert.deepEqual(one.detail, {
  kind: "element",
  url: "http://localhost:5173/",
  title: "Plans",
  tag: "button",
  selector: "button.cta",
  role: "button",
  name: "Start a trial",
  html: single.elements[0]!.html,
  styles: "display: inline-block",
  box: { x: 1, y: 2, width: 30, height: 20 },
  component: "PlanCard",
  source: { file: "src/PlanCard.tsx", line: 13, column: 7 },
  comment: "Make it the primary colour",
}, "one element carries the comment on its own chip")
assert.equal(one.image?.type, "image/png")
assert.equal(one.image?.name, "PlanCard.png")
assert.deepEqual(new Uint8Array(await one.image!.arrayBuffer()), new Uint8Array(Buffer.from(png, "base64")), "the crop's bytes reach the file")

const several = pickContexts({ ...single, comment: "Align these", elements: [element("button#save"), element("h1 “Plans”", { tag: "h1" })] })
assert.deepEqual(several.map((input) => input.label), ["button#save", "h1 “Plans”"], "one chip per element")
assert.deepEqual(several.map((input) => "comment" in input.detail ? input.detail.comment : undefined), [undefined, undefined], "several elements don't repeat the comment")
assert.deepEqual(several.map((input) => input.text), [undefined, "Align these"], "it follows the last chip once")
assert.equal(several[0]!.image, undefined, "no crop, no file")

const preview = (source: string) => controlPreviewStore.set({ previews: {
  c1: { pickSource: source, frame: null, activity: { conversationId: "c1", kind: "browser", operation: "read", target: "tab", status: "observed", updatedAt: 1 } },
} })
preview("a")
let approval: string | undefined
const destination = { conversation: "c1", approval: () => approval, current: () => true, text: () => text, send: (guard: PickGuard) => sends.push(guard) }
const leave = bindPickComposer(destination)
const tab = { browser: "chrome", tab: "b" }
const source = { conversation: "c1", source: "a" }
const success = { status: "picked", pick: { ...single, send: true } } satisfies ElementPickState

// The loop: start, wait, settle into chips, bring the window back.
const running = elementPicks.start({ browser: "chrome", tab: "b" }, "App")
await new Promise((resolve) => setTimeout(resolve, 10))
assert.deepEqual(elementPicksStore.get().active && { place: elementPicksStore.get().active!.place, starting: elementPicksStore.get().active!.starting }, { place: "Pricing", starting: false })
finish?.({ status: "picked", pick: single })
await running
assert.equal(elementPicksStore.get().active, undefined)
assert.equal(added.length, 1)
assert.equal(added[0]!.label, "PlanCard")
assert.equal(surfaced, 1, "Mako comes back to the front with the chip")
assert.deepEqual(calls, ["start tab", "wait true"])

// Cancelled in the page by the person: nothing is added and the window stays where they are.
const cancelled = elementPicks.start(source, "this task’s tab")
await new Promise((resolve) => setTimeout(resolve, 10))
elementPicks.cancel()
assert.equal(elementPicksStore.get().active, undefined, "Cancel clears the line at once")
finish?.(success)
await cancelled
assert.equal(added.length, 1)
assert.equal(surfaced, 1)
assert.ok(calls.includes("start conversation") && calls.includes("cancel"))

assert.deepEqual(destinations, ["c1"])
const flushing = () => new Promise<void>((resolve) => setImmediate(resolve))

// Even a successful response that outruns cancellation must die with its destination.
const old = elementPicks.start(tab, "App")
await flushing()
const late = finish
const newer = elementPicks.start(tab, "App")
await flushing()
late?.(success)
await old
assert.ok(elementPicksStore.get().active)
assert.equal(added.length, 1)
finish?.(success)
await newer
assert.equal(sends.length, 1)
assert.ok(sends[0].current())
text += "changed"
assert.equal(sends[0].current(), false, "typing before send invalidates the captured draft")

const switched = elementPicks.start(source, "Preview")
await flushing()
preview("b")
finish?.(success)
await switched
assert.equal(added.length, 2, "a different preview cannot receive a late result")
const before = calls.length
await elementPicks.start(source, "Old preview")
assert.equal(calls.length, before)
preview("a")
const delayedFrame = elementPicks.start(source, "Preview")
await flushing()
hostSource = "b"
finish?.(success)
await delayedFrame
assert.equal(added.length, 2, "even if the desk still shows the old source, the host knows the tab changed")
hostSource = "a"
const accepted = elementPicks.start(source, "Preview")
await flushing()
finish?.(success)
await accepted
assert.ok(sends[1].current())
assert.ok(await sends[1].verify())
hostSource = "b"
assert.equal(await sends[1].verify(), false, "a host switch while staging stops the send before a new frame arrives")
preview("b")
assert.equal(sends[1].current(), false, "a source switch while staging stops the send")

const gate = Promise.withResolvers<ElementPickState>()
startGate = gate.promise
const pending = elementPicks.start(tab, "App")
leave()
const leaveB = bindPickComposer({ ...destination, conversation: "c2" })
gate.resolve(success)
await pending
startGate = undefined
assert.equal(added.length, 3, "no late chip in another Thread")
leaveB()

const leaveAgain = bindPickComposer(destination)
const staged = elementPicks.start(tab, "App")
await flushing()
finish?.(success)
await staged
assert.ok(sends[2].current())
leaveAgain()
const release = bindPickComposer(destination)
assert.equal(sends[2].current(), false, "returning to the same key does not revive a send")
accept = false
const refused = elementPicks.start(tab, "App")
await flushing()
finish?.(success)
await refused
assert.equal(added.length, 4)
assert.equal(surfaced, 4)
assert.equal(sends.length, 3)
accept = true
const partial = elementPicks.start(tab, "App")
await flushing()
finish?.({ status: "picked", pick: { ...success.pick, omitted: 1 } })
await partial
assert.equal(sends.length, 3, "an incomplete pick is a draft even if a host asks to send")
assert.equal(added.length, 5)
// A host can still ask to send when an image was lost. Keep the safe chips and comment.
for (const picks of [[element("Save")], [element("Save"), single.elements[0]!]]) {
  const incomplete = elementPicks.start(tab, "App")
  await flushing()
  finish?.({ status: "picked", pick: { ...success.pick, elements: picks } })
  await incomplete
  assert.equal(sends.length, 3, "a missing image always needs review")
  assert.deepEqual(added.slice(-picks.length).map((chip) => chip.label), picks.map((item) => item.label))
}
assert.ok(added.at(-1)?.image)
assert.equal(added.at(-1)?.text, single.comment)
const complete = elementPicks.start(tab, "App")
await flushing()
finish?.(success)
await complete
assert.equal(sends.length, 4, "a later complete pick still sends once")
assert.ok(destinations.every((id) => id === "c1"))
release()
console.log("Element pick state: ordered chips, cancellation, supersession, preview and draft switches, refused, partial and missing-image picks")

const { attachmentReference } = await import("../src/lib/attachment-references.ts")
const { writeDraft } = await import("../src/lib/context/draft.ts")
preview("a")
const end = bindPickComposer(destination)
text = ""
await elementPicks.freeze(source, "Preview")
const review = elementPicksStore.get().frozen!
const { frame } = review
const pins = [button, region].map((target, index) => ({
  id: String(index), frame: frame.id, target, image: new Blob([Buffer.from(png, "base64")], { type: "image/png" }),
  note: index ? "Lower this" : "Raise this",
}))
assert.equal(targetAt([{ ...button, width: 30 }, button], 11, 11), button)
assert.match(pinProblem(frame, { ...button, x: 60 }, [])!, /hidden/)
assert.match(pinProblem(frame, { ...button, x: -1 }, [])!, /inside/)
assert.match(pinProblem(frame, { ...button, x: 0, width: 70, height: 90 }, [])!, /smaller/)
assert.match(pinProblem(frame, button, pins)!, /already/)
assert.match(pinProblem(frame, button, Array(5).fill(pins).flat())!, /Remove/)
await assert.rejects(review.deliver([{ ...pins[0]!, frame: "wrong" }], "same", true))
const evidence = { ...button, component: "Cart", role: "button", source: { file: "src/Cart.tsx", line: 12, extra: "private" },
  selector: "button.save", html: "private", styles: "private", name: "private", url: "private" }
const captured = { ...frame, targets: [evidence] }
const chosen = { ...pins[0]!, target: evidence }
assert.equal(pinInputs(captured, [chosen])[0]!.detail.source, undefined)
const detailed = pinInputs(captured, [{ ...chosen, includeDetails: true }])[0]!
assert.deepEqual(detailed.detail.source, { file: "src/Cart.tsx", line: 12 })
assert.equal(detailed.detail.selector, "button.save")
assert.doesNotMatch(JSON.stringify(detailed.detail), /private/)
assert.throws(() => pinInputs(frame, [chosen]), /frozen view/)
assert.throws(() => pinInputs(frame, [pins[0]!, { ...pins[1]!, id: pins[0]!.id }]))
const unsafe = { ...evidence, selector: "a".repeat(201), source: { file: "../private.ts" }, component: "x".repeat(81) }
const limited = pinInputs({ ...frame, targets: [unsafe] }, [{ ...chosen, target: unsafe, includeDetails: true }])[0]!
assert.equal(limited.detail.component, undefined)
assert.equal(limited.detail.selector, null)
assert.equal(limited.detail.source, undefined)
const inputs = pinInputs(frame, pins)
assert.deepEqual(inputs[0]!.feedback, { kind: "pin", id: "0", frame: frame.id })
assert.deepEqual(inputs[0]!.detail.box, { x: 10, y: 110, width: 20, height: 20 })
const records = inputs.map(({ detail, image, label, feedback }, i) => ({
  feedback,
  id: String(i), index: i + 1, name: image.name, mimeType: image.type, detail, contextLabel: label,
  kind: "image" as const, stagedPath: "/tmp/" + image.name,
}))
const message = writeDraft({ draft: records.map(attachmentReference).join(" "), records })
assert.deepEqual(message.files.map((file) => file.name), ["pin-1.png", "pin-2.png"])
assert.match(message.text, /pin-1.png.*Raise this.*pin-2.png.*Lower this/s)
assert.doesNotMatch(message.text, /FRAME_BYTES|selector|https?:/)
assert.ok(!message.text.includes(frame.id))
const { revisePin, recoverFeedback, sameFeedbackDraft } = await import("../src/state/feedback-delivery")
const { savedAttachment } = await import("../src/lib/draft-persistence")
const { promptClipboard, parsePromptClipboard } = await import("../src/lib/prompt-clipboard")
const first = records[0]!
const changed = revisePin({ ...first, preview: "blob:expired" }, "Make it wider", false)
assert.equal(changed.feedback?.id, first.feedback?.id)
assert.notEqual(changed.feedback?.editId, first.feedback?.editId)
assert.notEqual(changed.id, first.id)
assert.equal(changed.stagedPath, first.stagedPath)
assert.equal(changed.preview, undefined)
assert.equal(first.detail.comment, "Raise this")
assert.deepEqual(savedAttachment(changed).feedback, changed.feedback)
assert.ok(!sameFeedbackDraft(records, [changed, records[1]!]))
const rejected = recoverFeedback({ id: "refused", key: "c1", text: "Original words " + records.map(attachmentReference).join(" "), attachments: records }, [changed])
assert.equal(rejected.text, "Original words " + attachmentReference(records[1]!))
assert.deepEqual(rejected.attachments, [records[1]])
const copied = promptClipboard(attachmentReference(changed), [changed])
assert.ok(!copied.html.includes(frame.id))
assert.equal(parsePromptClipboard(copied.text, copied.html)?.attachments[0]?.feedback, undefined)
const count = added.length
frameStatus = "changed"
assert.equal(await review.deliver(pins, "same", true), "changed")
assert.equal(added.length, count, "a late change needs explicit review")
accept = false
assert.equal(await review.deliver(pins, "changed", true), "changed")
assert.equal(elementPicksStore.get().frozen, review, "if the composer declines the chips, the pins stay editable")
accept = true
await Promise.all([review.deliver(pins, "changed", true), review.deliver(pins, "changed", true)])
assert.equal(elementPicksStore.get().frozen, undefined)
assert.equal(sends.length, 5)
assert.equal(added.length, count + 2)
for (const [i, chip] of added.slice(count).entries()) {
  assert.deepEqual(chip.detail, inputs[i]!.detail)
  assert.deepEqual(await chip.image!.arrayBuffer(), await inputs[i]!.image.arrayBuffer())
}
assert.ok(await sends[4].verify())
approval = "plan-decision"
assert.equal(sends[4].current(), false, "an approval arriving during staging stops the automatic send")
approval = undefined
preview("b")
assert.equal(await sends[4].verify(), false, "source changed during staging")
sends[4].finish?.()
preview("a")
frameStatus = "same"
await elementPicks.freeze(tab, "App")
const draft = elementPicksStore.get().frozen!
assert.ok(draft.hasDraft)
const moved = pins.map((pin) => ({ ...pin, frame: draft.frame.id }))
assert.equal(await draft.deliver(moved, "same", true), "gone", "cannot send over an existing draft")
assert.equal(await draft.deliver(moved.slice(1), "same", false), "same")
assert.equal(added.at(-1)?.label, "Pin 1 · region", "removing a pin keeps the rest in order")
assert.equal(sends.length, 5)
text = ""
await elementPicks.freeze(source, "Preview")
const stale = elementPicksStore.get().frozen!
preview("b")
assert.equal(await stale.deliver(pins.map((pin) => ({ ...pin, frame: stale.frame.id })), "same", true), "gone")
const delayed = Promise.withResolvers<void>()
capture = delayed.promise
const lateFreeze = elementPicks.freeze(tab, "App")
end()
const releaseOther = bindPickComposer({ ...destination, conversation: "c2" })
delayed.resolve()
await lateFreeze
assert.equal(elementPicksStore.get().frozen, undefined)
assert.equal(added.length, count + 3)
assert.ok(destinations.every((id) => id === "c1"))
releaseOther()
console.log("Frozen pins: bounds and masks, exact message and files, duplicate send, existing draft, delayed capture and preview switch")
