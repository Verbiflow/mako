/** The element picker, end to end, in a real headless Chromium driven
 * through BrowserService with trusted CDP input (the pure stack and
 * source-map reading is packages/control/test/element-pick.mjs). A React 19 page served by Vite's dev server is picked
 * the way a person picks it (hover, click, Shift-click, type, Enter) and the
 * pick is checked field by field, including the component and its source
 * file; Esc, a navigation and Mako's own cancel must each leave the page as
 * it was. `--screenshots <dir>` keeps the overlay's frames.
 * Run: tsx scripts/test-element-pick.ts */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { mock } from "node:test"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import sharp from "sharp"
import { installElementPicker, reviewFunctionSource } from "@mako/control/browser"
import { BrowserService, startElementPick, type BorrowedTab, type ElementPickSession } from "@mako/control-runtime/browser"
import { BrowserCommandSchema, type ElementPickOutcome } from "@mako/control-runtime/contracts"
import { HEADLESS_CHROME_ARGS } from "./lib/headless-chrome.ts"

const here = dirname(fileURLToPath(import.meta.url))
const shots = process.argv.includes("--screenshots") ? resolve(process.argv[process.argv.indexOf("--screenshots") + 1] ?? "") : undefined

/* ---------- the browser ---------- */

const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium")
if (!existsSync(executable)) {
  console.log(`Element pick browser checks skipped: no Chromium at ${executable}; set CHROMIUM_EXECUTABLE`)
  process.exit(0)
}

const root = await mkdtemp(join(tmpdir(), "mako-element-pick-"))
const { createServer } = await import("vite")
const { default: react } = await import("@vitejs/plugin-react")
const vite = await createServer({
  configFile: false,
  root: join(here, "fixtures/element-pick"),
  cacheDir: join(root, "vite"),
  plugins: [react()],
  logLevel: "silent",
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } },
})
await vite.listen()
const address = vite.httpServer?.address()
const origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(address).port}`

const chromium = spawn(
  executable,
  [...HEADLESS_CHROME_ARGS, "--remote-debugging-port=0", `--user-data-dir=${join(root, "profile")}`, "--no-first-run", "--no-default-browser-check", "--window-size=1200,820", "--hide-scrollbars", "--force-device-scale-factor=2", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] }
)
const endpoint = await new Promise<string>((done, fail) => {
  let stderr = ""
  // Chromium's own word that it listens is the signal; the wait is only a bound. A cold first start on a loaded Linux
  // runner took past 15 s, and failing then said nothing of why.
  const timeout = setTimeout(() => fail(new Error(`Chromium didn't say it listens within 60 s${chromium.exitCode === null ? "" : ` (it exited ${chromium.exitCode})`}: ${stderr.slice(-2_000)}`)), 60_000)
  chromium.once("error", fail)
  chromium.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-16_384)
    const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/)
    if (match) {
      clearTimeout(timeout)
      done(match[1]!)
    }
  })
})
const service = new BrowserService([{ id: "live", name: "Live Chromium", endpoint: async () => endpoint, requiresApproval: false }], { focusPolicy: "off" })
const signal = () => AbortSignal.timeout(20_000)
const valueOf = z.object({ result: z.object({ value: z.json().optional() }) })
const agent = (command: z.input<typeof BrowserCommandSchema>) => service.execute("agent", BrowserCommandSchema.parse(command), signal())

try {
  await service.connect("live")
  const opened = z.object({ tab: z.string() }).parse(
    await agent({ action: "open", browser: "live", url: `${origin}/`, background: false })
  )
  const tab = opened.tab
  // The page is the agent's: the picker must ride its binding, not claim the tab again.
  const agentTarget = z.object({ browser: z.string(), tab: z.string(), generation: z.string(), lease: z.string() }).parse(
    await agent({ action: "select", browser: "live", tab })
  )
  const borrowed = () => service.borrow("pick", "live", tab, signal())
  let probe: BorrowedTab = await borrowed()
  assert.equal(probe.shared, true, "a tab an agent holds is borrowed on its binding")
  const page = async (expression: string) =>
    valueOf.parse(await probe.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, signal())).result.value
  const waitFor = async (expression: string, what: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await page(expression)) return
      await new Promise((settle) => setTimeout(settle, 50))
    }
    throw new Error(`Timed out waiting for ${what}`)
  }
  await waitFor("document.querySelectorAll('article').length === 2", "the React fixture to render")
  const centre = async (selector: string) =>
    z.object({ x: z.number(), y: z.number() }).parse(
      await page(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    )
  const mouse = async (type: "mouseMoved" | "mousePressed" | "mouseReleased", point: { x: number; y: number }, modifiers = 0) =>
    probe.send("Input.dispatchMouseEvent", { type, ...point, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, modifiers }, signal())
  const click = async (selector: string, modifiers = 0) => {
    const point = await centre(selector)
    await mouse("mouseMoved", point, modifiers)
    await mouse("mousePressed", point, modifiers)
    await mouse("mouseReleased", point, modifiers)
  }
  const key = async (name: string, code: string, keyCode: number, text?: string, modifiers = 0) => {
    const down = { key: name, code, windowsVirtualKeyCode: keyCode, modifiers }
    await probe.send("Input.dispatchKeyEvent", text ? { ...down, type: "keyDown", text, unmodifiedText: text } : { ...down, type: "rawKeyDown" }, signal())
    await probe.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode, modifiers }, signal())
  }
  const type = async (text: string) => {
    for (const character of text) {
      const upper = character.toUpperCase()
      await key(character, /[a-z]/i.test(character) ? `Key${upper}` : character === " " ? "Space" : "", upper.charCodeAt(0), character)
    }
  }
  const shot = async (name: string) => {
    if (!shots) return
    const image = z.object({ data: z.string() }).parse(await probe.send("Page.captureScreenshot", { format: "png" }, signal()))
    await mkdir(shots, { recursive: true })
    await writeFile(join(shots, name), Buffer.from(image.data, "base64"))
  }
  const clicks = async () => Number(z.string().parse(await page("document.getElementById('clicks').textContent")).replace(/\D/g, ""))
  const clean = async () =>
    z.object({ overlay: z.number(), worlds: z.boolean() }).parse(
      await page("({ overlay: document.querySelectorAll('[data-mako-pick]').length, worlds: Object.keys(window).some((name) => name.includes('mako')) })")
    )
  const settled = (session: ElementPickSession) =>
    Promise.race([session.outcome, new Promise<never>((_, fail) => setTimeout(() => fail(new Error("The pick never settled")), 20_000))])
  const start = async () => {
    const session = await startElementPick(probe, { limit: 10, platform: "mac" })
    await waitFor("document.querySelectorAll('[data-mako-pick]').length === 1", "the overlay")
    return session
  }

  /* A pick of one element, with a comment, on the agent's tab. */
  const before = await clicks()
  let session = await start()
  await shot("01-armed.png")
  // An agent's input waits while the person points; its reads do not.
  await assert.rejects(
    agent({ action: "click", target: agentTarget, at: { x: 10, y: 10 } }),
    /pointing at an element/,
    "an agent's click is refused while the person picks in its tab"
  )
  const hoverPoint = await centre("article[aria-label='Team plan'] button")
  await mouse("mouseMoved", hoverPoint)
  await new Promise((settle) => setTimeout(settle, 150))
  await shot("02-hover.png")
  await click("article[aria-label='Team plan'] button")
  await new Promise((settle) => setTimeout(settle, 150))
  await shot("03-selected.png")
  await type("Make this the primary colour")
  await new Promise((settle) => setTimeout(settle, 100))
  await shot("04-comment.png")
  assert.equal(await clicks(), before, "the page received none of the pick's clicks")
  await key("Enter", "Enter", 13, "\r")
  let outcome: ElementPickOutcome = await settled(session)
  assert.equal(outcome.status, "picked", JSON.stringify(outcome))
  if (outcome.status !== "picked") throw new Error("unreachable")
  const { pick } = outcome
  assert.equal(pick.url, `${origin}/`)
  assert.equal(pick.title, "Element pick fixture")
  assert.equal(pick.comment, "Make this the primary colour")
  assert.equal(pick.send, false)
  assert.equal(pick.elements.length, 1)
  const [button] = pick.elements
  assert.ok(button)
  assert.equal(button.tag, "button")
  assert.equal(button.role, "button", "the role comes from the accessibility tree")
  assert.equal(button.name, "Start a trial", "and so does the accessible name")
  assert.equal(button.component, "PlanCard", "the component is the element's owner")
  assert.equal(button.label, "PlanCard")
  assert.equal(button.source?.file, "src/PlanCard.tsx", JSON.stringify(button.source))
  assert.equal(button.source?.line, 13, "the line of the button's JSX in the TSX, through Vite's source map")
  assert.equal(button.source?.column, 7)
  assert.ok(button.selector, "a selector was found")
  assert.equal(await page(`document.querySelectorAll(${JSON.stringify(button.selector)}).length`), 1, `${button.selector} matches exactly one element`)
  assert.equal(await page(`document.querySelector(${JSON.stringify(button.selector)}).textContent.trim()`), "Start a trial", "and it is the picked one")
  assert.match(button.html, /^<button type="button" class="cta">\n {2}Start a trial\n<\/button>$/, button.html)
  assert.match(button.styles, /^display: inline-block$|background-color: rgb\(36, 33, 30\)/m, button.styles)
  assert.match(button.styles, /border-radius: 8px/)
  assert.doesNotMatch(button.styles, /^-webkit-|^width:|inline-size|^border-(start|end)-/m, "logical duplicates, sizes and prefixed properties are left out")
  assert.ok(button.styles.length <= 4096 && button.html.length <= 4096)
  assert.ok(button.box.width > 40 && button.box.height > 20, JSON.stringify(button.box))
  assert.equal(button.image?.mimeType, "image/png")
  const crop = Buffer.from(button.image!.data, "base64")
  assert.equal(crop.subarray(1, 4).toString(), "PNG")
  const { imageSize } = await import("image-size")
  const size = imageSize(crop)
  // The runtime's screenshot path returns CSS pixels whatever the device scale.
  assert.ok(size.width <= button.box.width && size.width > button.box.width - 2, "the crop rounds inward")
  if (shots) {
    await writeFile(join(shots, "05-crop.png"), crop)
    const shown = { ...pick, elements: pick.elements.map((element) => ({ ...element, image: element.image && { mimeType: element.image.mimeType, bytes: Buffer.from(element.image.data, "base64").length } })) }
    await writeFile(join(shots, "payload.json"), `${JSON.stringify(shown, null, 2)}\n`)
  }
  assert.deepEqual(await clean(), { overlay: 0, worlds: false }, "the overlay left nothing in the page")
  // The comment field held the focus. A caret left where the overlay was costs Chrome a walk over the whole page on its
  // next frame: behind 20,001 empty elements, longer than a command's 20 s on a loaded runner.
  assert.equal(await page("getSelection().type"), "None", "the pick left no caret in the page")
  await click("h1")
  assert.equal(await clicks(), before + 1, "after the pick the page's clicks are its own again")
  await agent({ action: "click", target: agentTarget, at: { x: 5, y: 5 } })
  assert.equal(await clicks(), before + 1, "and the agent's input goes through once the person is done")
  console.log(`Element pick: one element picked on an agent's tab (${button.selector}, ${button.source?.file}:${button.source?.line}:${button.source?.column})`)

  /* Two elements with Shift-click, sent with ⌘↩. */
  const selected = await page(`getSelection().selectAllChildren(document.querySelector("h1")); getSelection().toString()`)
  probe = await borrowed()
  session = await start()
  await click("[data-testid=headline]")
  await click("article[aria-label='Starter plan'] .price", 8)
  await new Promise((settle) => setTimeout(settle, 150))
  await shot("06-multiple.png")
  await type("Tighten these")
  await key("Enter", "Enter", 13, "\r", 4)
  outcome = await settled(session)
  assert.equal(outcome.status, "picked", JSON.stringify(outcome))
  if (outcome.status !== "picked") throw new Error("unreachable")
  assert.equal(outcome.pick.send, true, "⌘↩ asks to send")
  assert.deepEqual(outcome.pick.elements.map((element) => element.selector), ["[data-testid=\"headline\"]", outcome.pick.elements[1]!.selector])
  assert.deepEqual(outcome.pick.elements.map((element) => element.component), ["App", "PlanCard"])
  assert.equal(outcome.pick.elements[1]?.source?.file, "src/PlanCard.tsx")
  assert.equal(outcome.pick.elements[1]?.source?.line, 12, "the price paragraph's JSX line")
  assert.equal(await clicks(), before + 1)
  assert.ok(selected, "the page had a selection before the pick")
  assert.equal(await page("getSelection().toString()"), selected, "the page's own selection is back after the pick")
  console.log("Element pick: Shift-click adds a second element and ⌘↩ marks the pick to send")

  /* Esc leaves no trace. */
  probe = await borrowed()
  session = await start()
  await mouse("mouseMoved", hoverPoint)
  await key("Escape", "Escape", 27)
  outcome = await settled(session)
  assert.deepEqual(outcome, { status: "cancelled", by: "person", reason: "Cancelled in the page." })
  assert.deepEqual(await clean(), { overlay: 0, worlds: false })

  /* Mako cancels. */
  probe = await borrowed()
  session = await start()
  session.cancel("Cancelled in Mako.")
  outcome = await settled(session)
  assert.deepEqual(outcome, { status: "cancelled", by: "mako", reason: "Cancelled in Mako." })
  assert.deepEqual(await clean(), { overlay: 0, worlds: false })

  /* The page navigates away mid-pick. */
  probe = await borrowed()
  session = await start()
  await page("setTimeout(() => location.reload(), 10)")
  outcome = await settled(session)
  assert.equal(outcome.status, "cancelled")
  if (outcome.status === "cancelled") assert.equal(outcome.by, "page", outcome.reason)
  probe = await borrowed()
  await waitFor("document.querySelectorAll('article').length === 2", "the reloaded page")
  assert.deepEqual(await clean(), { overlay: 0, worlds: false })
  await probe.release()
  console.log("Element pick: Esc, Mako's cancel and a navigation each end the pick and leave nothing behind")

  /* A host that stops asking (quit, crashed) can't end the pick; the overlay leaves on its own. */
  {
    const tree = z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) }).parse(await probe.send("Page.getFrameTree", {}, signal()))
    const world = z.object({ executionContextId: z.number() }).parse(
      await probe.send("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: "orphan" }, signal())
    )
    await probe.send("Runtime.evaluate", { contextId: world.executionContextId, expression: reviewFunctionSource(installElementPicker, { token: "orphan", limit: 10, platform: "mac", abandonMs: 600 }) }, signal())
    assert.equal((await clean()).overlay, 1)
    const counted = await clicks()
    await new Promise((settle) => setTimeout(settle, 1_200))
    assert.deepEqual(await clean(), { overlay: 0, worlds: false }, "an overlay nobody polls removes itself")
    await click("h1")
    assert.equal(await clicks(), counted + 1, "and the page has its clicks back")
    console.log("Element pick: an overlay its host stopped polling removes itself and gives the page its clicks back")
  }

  /* A tab nobody holds is claimed for the pick and released after it. */
  await agent({ action: "release", target: agentTarget })
  probe = await borrowed()
  assert.equal(probe.shared, false, "a tab nobody holds is claimed for the pick")
  session = await start()
  await click("article[aria-label='Starter plan'] button")
  await key("Enter", "Enter", 13, "\r")
  outcome = await settled(session)
  assert.equal(outcome.status, "picked")
  if (outcome.status === "picked") assert.equal(outcome.pick.comment, "")
  const after = z.object({ browser: z.string(), tab: z.string(), generation: z.string(), lease: z.string() }).parse(
    await agent({ action: "select", browser: "live", tab })
  )
  assert.equal(after.tab, tab, "the pick's claim was released, so an agent can take the tab")
  console.log("Element pick: an unheld tab is claimed for the pick and released afterwards")

  /* Selectors, HTML and styles at their edges: siblings alike, generated
   * names, an open shadow root, an embedded frame, a long list. */
  await agent({ action: "navigate", target: after, url: `${origin}/edge.html` })
  probe = await borrowed()
  await waitFor("document.querySelectorAll('#long li').length === 40 && !!document.querySelector('my-card').shadowRoot", "the edge page")
  const at = async (expression: string) =>
    z.object({ x: z.number(), y: z.number() }).parse(
      await page(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    )
  const press = async (point: { x: number; y: number }, modifiers = 0) => {
    await mouse("mouseMoved", point, modifiers)
    await mouse("mousePressed", point, modifiers)
    await mouse("mouseReleased", point, modifiers)
  }
  session = await start()
  await press(await at("document.querySelectorAll('.item')[1]"))
  await press(await at("document.querySelector('button')"), 8)
  await press(await at("document.querySelector('my-card').shadowRoot.querySelector('.inner')"), 8)
  const framePoint = await at("document.getElementById('embed')")
  await mouse("mouseMoved", framePoint)
  await new Promise((settle) => setTimeout(settle, 150))
  await shot("07-frame-hover.png")
  await press(framePoint, 8)
  // The list's own padding, left of its markers, is the list and not an entry.
  const list = z.object({ x: z.number(), y: z.number() }).parse(await page("(() => { const r = document.getElementById('long').getBoundingClientRect(); return { x: r.x + 6, y: r.y + r.height / 2 } })()"))
  await press(list, 8)
  await press(await at("document.querySelector('.styled')"), 8)
  await new Promise((settle) => setTimeout(settle, 150))
  await shot("08-edge-selection.png")
  await key("Enter", "Enter", 13, "\r")
  outcome = await settled(session)
  assert.equal(outcome.status, "picked", JSON.stringify(outcome))
  if (outcome.status !== "picked") throw new Error("unreachable")
  const [item, generated, inner, embed, long, styled] = outcome.pick.elements
  assert.ok(item && generated && inner && embed && long && styled, `six elements: ${outcome.pick.elements.map((element) => element.tag).join(", ")}`)
  assert.equal(await page(`document.querySelector(${JSON.stringify(item.selector)}).textContent`), "Two", `${item.selector} names the second of three alike siblings`)
  assert.equal(await page(`document.querySelectorAll(${JSON.stringify(item.selector)}).length`), 1)
  assert.ok(generated.selector && !generated.selector.includes("r5") && !generated.selector.includes("css-"), `a generated id or class is never the selector: ${generated.selector}`)
  assert.equal(inner.tag, "button")
  assert.match(inner.selector ?? "", /^my-card >>> /, `an open shadow root is pierced: ${inner.selector}`)
  const [hostPart, innerPart] = (inner.selector ?? "").split(" >>> ")
  assert.equal(await page(`document.querySelector(${JSON.stringify(hostPart)}).shadowRoot.querySelectorAll(${JSON.stringify(innerPart)}).length`), 1, "each part of a piercing selector matches one element in its own root")
  assert.equal(embed.tag, "iframe")
  assert.equal(embed.frame, true, "an embedded frame is picked whole, through its shield")
  assert.equal(embed.selector, "#embed")
  assert.match(long.html, /^<ul id="long">\n {2}<li>Entry 1<\/li>/, long.html)
  assert.match(long.html, /<!-- 16 more -->\n<\/ul>$/, "children past 24 are counted, not listed")
  assert.ok(long.html.length <= 4096)
  assert.match(styled.html, /^<p class="styled">\n {2}Styled\n {2}<b>bold<\/b>\n {2}text\n<\/p>$/, styled.html)
  for (const line of ["margin: 4px 8px", "padding: 12px", "border-radius: 6px", "color: rgb(10, 20, 30)", "background-color: rgb(250, 240, 230)"])
    assert.ok(styled.styles.split("\n").includes(line), `${line} in:\n${styled.styles}`)
  assert.ok(!styled.styles.includes("display:"), "a paragraph's default display is not named")
  assert.equal(await page("document.getElementById('embed').style.pointerEvents"), "", "the frame's own style was never touched")
  assert.deepEqual(await clean(), { overlay: 0, worlds: false })
  console.log(`Element pick: edge selectors ${[item, generated, inner, embed].map((element) => element.selector).join(" | ")}`)

  probe = await borrowed()
  session = await start()
  await click(".styled")
  await page('history.pushState({}, "", "?example=one#section")')
  assert.equal((await settled(session)).status, "cancelled", "a same-document navigation ends the pick")

  // A missing description must leave every later crop in its own slot.
  for (const missing of [0, 1]) {
    probe = await borrowed()
    await page(`document.querySelector(".row").innerHTML = '<span id="red" class="item" style="background:red">One</span><span id="green" class="item" style="background:lime">Two</span><span id="blue" class="item" style="background:blue">Three</span>'`)
    session = await start()
    await click("#red")
    await click("#green", 8)
    await click("#blue", 8)
    await page(`document.querySelectorAll(".item")[${missing}].remove()`)
    await shot(`09-missing-${missing}.png`)
    await key("Enter", "Enter", 13, "\r", 4)
    const sparse = await settled(session)
    assert.equal(sparse.status, "picked")
    if (sparse.status !== "picked") throw new Error("unreachable")
    assert.equal(sparse.pick.send, false, "a partial selection needs review")
    assert.equal(sparse.pick.omitted, 1)
    assert.equal(sparse.pick.url, `${origin}/edge.html`, "the chip omits query and fragment")
    const remaining = ["red", "green", "blue"].filter((_, slot) => slot !== missing)
    assert.deepEqual(sparse.pick.elements.map((item) => item.selector), remaining.map((id) => `#${id}`))
    for (const [index, entry] of sparse.pick.elements.entries()) {
      assert.ok(entry.image)
      const pixels = Buffer.from(entry.image.data, "base64")
      if (shots) await writeFile(join(shots, `10-missing-${missing}-${remaining[index]}.png`), pixels)
      const dominant = await sharp(pixels).extract({ left: 2, top: 2, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
      const colour = dominant[0] > 200 ? "red" : dominant[1] > 200 ? "green" : dominant[2] > 200 ? "blue" : "none"
      assert.equal(colour, remaining[index], "the crop shows the same tile as the selector")
    }
  }
  for (const change of [
    'document.querySelector("#blue").setAttribute("data-row", "next")',
    'document.querySelector("#blue").replaceWith(document.querySelector("#blue").cloneNode(true))',
    'document.querySelector("#blue").remove()',
  ]) {
    probe = await borrowed()
    session = await start()
    await click("#blue")
    await page(change)
    await key("Enter", "Enter", 13, "\r", 4)
    assert.equal((await settled(session)).status, "cancelled", "a changed selection is never looked up again")
  }
  probe = await borrowed()
  await page(`document.querySelector(".row").innerHTML = '<input id="field" type="password" value="example">' `)
  session = await start()
  await click("#field")
  await key("Enter", "Enter", 13, "\r")
  assert.equal((await settled(session)).status, "cancelled", "a private field produces no chip or crop")
  probe = await borrowed()
  await page('document.querySelector("my-card").setAttribute("data-private", "")')
  session = await start()
  await press(await at("document.querySelector('my-card').shadowRoot.querySelector('.inner')"))
  await key("Enter", "Enter", 13, "\r")
  assert.equal((await settled(session)).status, "cancelled", "a shadow child inherits the host's private marker")
  await page('history.replaceState({}, "", "/edge.html")')
  console.log("Element pick: original order and pixels across missing slots, changed nodes and private fields")

  /* The host's methods over the same service: the tab list, a pick by id,
   * its wait (repeatable after it ends) and a cancel. */
  const { ElementPicks } = await import("@mako/host/control/element-picks")
  const { ControlPreviews } = await import("@mako/host/control/previews")
  const previews = new ControlPreviews(service, async () => null, () => {})
  const picks = new ElementPicks(service, previews, "mac")
  const listed = await picks.targets()
  assert.deepEqual(listed.browsers.map((browser) => [browser.id, browser.status]), [["live", "connected"]])
  const listedTab = listed.tabs.find((entry) => entry.tab === tab)
  assert.deepEqual(listedTab && { title: listedTab.title, url: listedTab.url, inUse: listedTab.inUse }, { title: "Edge cases", url: `${origin}/edge.html`, inUse: true }, "the agent's tab is listed as in use")
  const started = await picks.start({ id: "pick-1", target: { browser: "live", tab } })
  assert.deepEqual(started, { status: "picking", title: "Edge cases", url: `${origin}/edge.html` })
  assert.deepEqual(await picks.start({ id: "pick-1", target: { browser: "live", tab } }), started, "a repeated start answers with the same pick")
  assert.deepEqual(await picks.wait("pick-1", 50), started, "a wait with nothing new says it is still picking")
  await press(await at("document.querySelector('.styled b')"))
  await type("Bolder")
  await key("Enter", "Enter", 13, "\r")
  const picked = await picks.wait("pick-1", 20_000)
  assert.equal(picked.status, "picked", JSON.stringify(picked))
  if (picked.status === "picked") {
    assert.equal(picked.pick.comment, "Bolder")
    assert.equal(picked.pick.elements[0]?.selector, "b", "the only <b> on the page needs nothing more")
  }
  assert.deepEqual(await picks.wait("pick-1", 50), picked, "the outcome reads the same again after a dropped connection")
  await picks.start({ id: "pick-2", target: { browser: "live", tab } })
  assert.equal(picks.cancel("pick-2")?.status, "cancelled")
  assert.deepEqual(await picks.wait("pick-2", 5_000), { status: "cancelled", by: "mako", reason: "Cancelled in Mako." })
  assert.deepEqual(await picks.wait("never", 50), { status: "cancelled", by: "mako", reason: "Mako no longer has this pick; start another." })
  await waitFor("!document.querySelector('[data-mako-pick]')", "cancel cleanup")
  previews.observe({ conversationId: "task", kind: "browser", operation: "open", target: "same title", status: "observed" })
  previews.browserTarget("task", after, () => {}, "agent")
  const source = previews.read("task", false)?.pickSource
  assert.ok(source)
  assert.ok(picks.sourceMatches("task", source))
  assert.equal((await picks.start({ id: "preview", conversation: "task", source })).status, "picking")
  previews.browserTarget("task", { ...after, tab: "other" }, () => {}, "agent")
  assert.equal((await picks.wait("preview", 1_000)).status, "cancelled")
  previews.browserTarget("task", after, () => {}, "agent")
  assert.equal(picks.sourceMatches("task", source), false)
  assert.equal((await picks.start({ id: "stale", conversation: "task", source })).status, "cancelled")
  await waitFor("!document.querySelector('[data-mako-pick]')", "preview switch cleanup")
  const starting = picks.start({ id: "starting", target: { browser: "live", tab } })
  picks.cancel("starting")
  assert.equal((await starting).status, "cancelled", "a late start cannot reinstall the overlay")
  await assert.rejects(service.borrow("pick", "live", tab, signal(), { ...after, lease: "another" }), /preview changed/)
  assert.deepEqual(await clean(), { overlay: 0, worlds: false })

  // A magenta field starts two pixels outside Save or overlaps its right edge by 20 px.
  // The same marker in an open shadow root must also count when it ignores pointer events.
  const magenta = async (png: string) => {
    const pixels = await sharp(Buffer.from(png, "base64")).removeAlpha().raw().toBuffer()
    let count = 0
    for (let i = 0; i < pixels.length; i += 3)
      if (pixels[i] > 230 && pixels[i + 1] < 30 && pixels[i + 2] > 230) count++
    return count
  }
  for (const dpr of [1, 2]) {
    await probe.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, mobile: false, deviceScaleFactor: dpr }, signal())
    assert.equal(await page("devicePixelRatio"), dpr)
    for (const kind of ["adjacent", "overlap", "shadow", "late", "empty", "failure", "mixed", "wrapped", "overflow", "budget"]) {
      probe = await borrowed()
      await page(`document.body.innerHTML = '<button id="save" style="position:absolute;left:30px;top:40px;width:140px;height:80px;border:0;background:#315949">Save</button><button id="other" style="position:absolute;left:320px;top:40px;width:80px;height:80px">Other</button><div id="host"></div>'`)
      const shadow = kind === "shadow"
      const overlap = shadow || kind === "overlap" || kind === "mixed" || kind === "wrapped"
      const marker = shadow ? "div data-private" : kind === "wrapped" ? "div" : "input"
      const parent = shadow ? 'document.querySelector("#host").attachShadow({mode:"open"})' : 'document.querySelector("#host")'
      await page(`${parent}.innerHTML = '<${marker} id="field" style="appearance:none;position:absolute;pointer-events:none;top:50px;left:${overlap ? 150 : 172}px;box-sizing:border-box;width:60px;height:42px;background:#ff00ff;border:0">' `)
      if (kind === "wrapped")
        await page('document.querySelector("#host").setAttribute("data-private", "")')
      if (kind === "overflow")
        await page(`document.querySelector("#host").innerHTML = '<div data-private style="position:absolute;pointer-events:none;top:50px;left:10px;width:1px;color:magenta;font:bold 32px monospace">PRIVATE</div>'`)
      if (kind === "budget")
        await page(`document.body.insertAdjacentHTML("beforeend", '<input hidden>'.repeat(256))`)
      if (shots && dpr === 1 && (kind === "adjacent" || kind === "overlap")) await shot(`11-${kind}.png`)
      const { screenshot } = probe
      let attempts = 0
      probe.screenshot = async (region, requestSignal) => {
        attempts++
        if (kind === "failure") throw new Error("Fixture capture unavailable")
        if (kind === "late") await page('document.querySelector("#field").style.left = "150px"')
        return screenshot(region, requestSignal)
      }
      session = await start()
      await click("#save")
      if (kind === "mixed") await click("#other", 8)
      if (kind === "empty") await page('document.body.insertAdjacentHTML("beforeend", "<style>#save { display:none }</style>")')
      await type("Review")
      await key("Enter", "Enter", 13, "\r", 4)
      const result = await settled(session)
      assert.equal(result.status, "picked", kind)
      if (result.status !== "picked") throw new Error("unreachable")
      const { elements, send, comment } = result.pick
      const image = elements[0]?.image
      const marked = image ? await magenta(image.data) : 0
      console.log(`Element crop: ${JSON.stringify({ dpr, kind, attempts, marked, images: elements.map((item) => Boolean(item.image)), send })}`)
      if (shots && image && kind === "adjacent") await writeFile(join(shots, `12-adjacent-${dpr}.png`), Buffer.from(image.data, "base64"))
      assert.equal(marked, 0, `${kind} at ${dpr}× must not leak the field`)
      assert.equal(comment, "Review")
      assert.equal(result.pick.omitted, undefined, "a missing image keeps its element")
      assert.deepEqual(elements.map((item) => item.selector), kind === "mixed" ? ["#save", "#other"] : ["#save"])
      assert.equal(send, kind === "adjacent", "only complete selections send")
      assert.equal(Boolean(image), kind === "adjacent")
      if (kind === "mixed") assert.ok(elements[1]?.image, "retain the other safe image")
      if (kind === "adjacent") {
        assert.ok(image)
        const dimensions = imageSize(Buffer.from(image.data, "base64"))
        assert.deepEqual([dimensions.width, dimensions.height], [140, 80])
      }
      assert.equal(attempts, ["empty", "overlap", "shadow", "wrapped", "overflow", "budget"].includes(kind) ? 0 : 1, "never capture a known unsafe region or retry")
    }
  }

  // One immutable picture in the desk, with the marked fields already gone.
  const reviewSource = previews.read("task", false)?.pickSource
  assert.ok(reviewSource)
  const freeze = (id: string) => picks.freeze({ id, conversation: "task", source: reviewSource })
  // Neither the slot nor its private wrapper has a box. The light DOM has no marker.
  const slotChecks = []
  for (const dpr of [1, 2]) {
    await probe.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, mobile: false, deviceScaleFactor: dpr }, signal())
    await page(`(() => {
      document.body.innerHTML = '<button id="behind" style="position:absolute;left:10px;top:60px;width:230px;height:70px">Behind</button>' +
        '<slot-card style="position:absolute;left:160px;top:70px;color:#f0f;font:bold 28px monospace">PRIVATE_TEXT' +
        '<span id="secret" style="display:block;width:250px;background:#f0f;color:white">PRIVATE_SPAN</span>' +
        '<span slot="public" id="visible" style="display:block;margin-top:40px;width:200px;background:#187456;color:white">Public</span></slot-card>'
      document.querySelector("slot-card").attachShadow({mode:"open"}).innerHTML =
        '<div data-private style="display:contents"><slot></slot></div><slot name="public"></slot>'
    })()`)
    const frame = await freeze(`slots-${dpr}`)
    if (shots) await writeFile(join(shots, `slots-${dpr}.png`), Buffer.from(frame.png, "base64"))
    const pickSlot = async (target: string) => {
      probe = await borrowed()
      const selection = await start()
      if (target === "text") await press({ x: 172, y: 85 })
      else await click(target)
      await key("Enter", "Enter", 13, "\r", 4)
      return settled(selection)
    }
    const text = await pickSlot("text")
    const span = await pickSlot("#secret")
    const behind = await pickSlot("#behind")
    const visible = await pickSlot("#visible")
    assert.ok(visible.status === "picked" && visible.pick.send && visible.pick.elements[0]?.image)
    assert.match(visible.pick.elements[0].html, /Public/)
    assert.doesNotMatch(JSON.stringify(visible.pick), /PRIVATE_TEXT|PRIVATE_SPAN/)
    assert.ok(behind.status === "picked")
    const check = {
      dpr, marked: await magenta(frame.png), targets: frame.targets.filter((t) => t.tag === "span").map((t) => t.width),
      text: text.status, span: span.status, privateChip: /PRIVATE_TEXT|PRIVATE_SPAN/.test(JSON.stringify([text, span])),
      overlap: Boolean(behind.pick.elements[0]?.image), sent: behind.pick.send,
    }
    console.log("Slotted content", JSON.stringify(check))
    slotChecks.push(check)
  }
  assert.deepEqual(slotChecks, [1, 2].map((dpr) => ({
    dpr, marked: 0, targets: [200], text: "cancelled", span: "cancelled", privateChip: false, overlap: false, sent: false,
  })))
  // The outer slot is itself assigned to an inner, manually controlled slot.
  // Both destinations have the same geometry. Reassignment doesn't mutate the light DOM.
  await page(`(() => {
    document.body.innerHTML = '<outer-card><span id="forwarded" style="display:block;width:180px;background:magenta">Forwarded</span></outer-card>'
    const outer = document.querySelector("outer-card").attachShadow({mode:"open"})
    outer.innerHTML = '<inner-card><slot></slot></inner-card>'
    const inner = outer.querySelector("inner-card").attachShadow({mode:"open",slotAssignment:"manual"})
    inner.innerHTML = '<slot></slot><div data-private style="display:contents"><slot></slot></div>'
    window.route = index => inner.querySelectorAll("slot")[index].assign(outer.querySelector("slot"))
    window.route(0)
  })()`)
  const forwarded = await freeze("forwarded")
  assert.ok(await magenta(forwarded.png) > 0, "the public slot is visible before reassignment")
  await page("window.route(1)")
  assert.equal(await picks.check(forwarded.id), "changed")
  const privateFrame = await freeze("forwarded-private")
  assert.equal(await magenta(privateFrame.png), 0)
  assert.deepEqual(privateFrame.targets, [])
  for (const [from, to] of [[1, 0], [0, 1], [0, 0]]) {
    await page(`window.route(${from})`)
    probe = await borrowed()
    session = await start()
    await click("#forwarded")
    await page(`window.route(1); window.route(${to})`)
    await key("Enter", "Enter", 13, "\r", 4)
    assert.equal((await settled(session)).status, "cancelled", "a reassigned selection releases neither a chip nor a crop")
  }
  await page(`window.route(0)
    document.body.insertAdjacentHTML("afterbegin", '<button id="under" style="position:absolute;left:160px;top:24px;width:180px;height:32px">Under</button>')
    document.querySelector("#forwarded").style.cssText += ";position:relative;pointer-events:none"`)
  probe = await borrowed()
  const capture = probe.screenshot
  let captures = 0
  probe.screenshot = async (region, requestSignal) => {
    captures++
    await page("window.route(1)")
    const image = await capture(region, requestSignal)
    await page("window.route(0)")
    return image
  }
  session = await start()
  await click("#under")
  await key("Enter", "Enter", 13, "\r", 4)
  const raced = await settled(session)
  assert.equal(captures, 1)
  assert.ok(raced.status === "picked" && !raced.pick.send && !raced.pick.elements[0]?.image,
    "a slot reassigned during capture cannot pass two identical bounds checks")
  await page(`document.body.innerHTML = "<slot-card></slot-card>".repeat(257)
    for (const card of document.querySelectorAll("slot-card")) card.attachShadow({mode:"open"})`)
  await assert.rejects(freeze("over-root-budget"), /freeze this view safely/)
  await page(`document.body.innerHTML = "<i></i>".repeat(20001)`)
  await assert.rejects(freeze("over-node-budget"), /freeze this view safely/)
  await page(`document.body.innerHTML = '<div style="height:1300px"></div>'
    const container = document.body.firstElementChild
    for (let i = 0; i < 10; i++) {
      const button = document.createElement("button")
      button.id = "tile-" + i
      button.textContent = "Tile " + i
      button.style.cssText = "position:absolute;left:" + (24 + i % 5 * 143) + "px;top:" + (160 + Math.floor(i / 5) * 94) + "px;width:120px;height:64px;border:0;background:#187456;color:white"
      container.append(button)
    }
    const hidden = "display:block;position:absolute;top:370px;width:60px;height:40px;border:0;background:#ff00ff;pointer-events:none"
    for (const [i, tag] of ["input","section","iframe","my-widget","div"].entries()) {
      const marker = document.createElement(tag)
      marker.style.cssText = hidden + ";left:" + (i * 100 + 30) + "px"
      if (i === 0) marker.value = "FIELD_MARKER"
      if (i === 1) marker.setAttribute("data-private", "PRIVATE_MARKER")
      if (i === 3) marker.attachShadow({mode:"closed"})
      if (i === 4) {
        marker.style.background = "none"
        marker.attachShadow({mode:"open"}).innerHTML = '<span data-private style="display:block;background:#f0f;width:60px;height:40px">PRIVATE_MARKER</span>'
      }
      container.append(marker)
    }
    container.insertAdjacentHTML("beforeend", '<div data-private style="position:absolute;left:60px;top:470px;width:1px;color:magenta;font:bold 32px monospace">PRIVATE</div>')
    scrollTo(0, 100)`)
  // Expire the actual deadlines used by the host and runtime without making every test wait 15 seconds.
  const deadlines = new Map<number, AbortController[]>()
  const timeout = AbortSignal.timeout
  const timers = mock.method(AbortSignal, "timeout", (ms: number) => {
    if (![15_000, 12_000, 3000].includes(ms)) return timeout(ms)
    const controller = new AbortController()
    const calls = deadlines.get(ms) ?? []
    calls.push(controller)
    deadlines.set(ms, calls)
    return AbortSignal.any([controller.signal, timeout(ms)])
  })
  const frozen = await freeze("frame-1").finally(() => timers.mock.restore())
  for (const ms of [3000, 12_000, 15_000]) {
    const calls = deadlines.get(ms)
    assert.ok(calls?.length, `missing ${ms} ms deadline`)
    for (const controller of calls) controller.abort()
    assert.equal(await picks.check("frame-1"), "same", `the ${ms} ms deadline ended a ready review`)
  }
  console.log("Frozen review: completed checks and capture and borrow deadlines leave the review active")
  assert.equal(frozen.y, 100)
  assert.equal(frozen.width, 800)
  assert.equal(frozen.targets.filter((target) => target.tag === "button").length, 10)
  assert.equal(frozen.targets.find((target) => target.tag === "button")?.y, 60)
  assert.equal(frozen.masks.length, 8)
  assert.equal(await magenta(frozen.png), 0, "no private pixels reach the review")
  assert.doesNotMatch(JSON.stringify(frozen), /PRIVATE_MARKER|FIELD_MARKER|tile-0/)
  assert.equal(await picks.check("frame-1"), "same")
  if (shots) await writeFile(join(shots, "frozen.json"), JSON.stringify(frozen))
  // The agent claimed this tab and the page has since changed its route: like any agent, it observes before input.
  await agent({ action: "observe", target: after })
  await agent({ action: "click", target: after, at: { x: 4, y: 4 } })
  await page('document.querySelector("#tile-0").textContent = "Recycled"')
  assert.equal(await picks.check("frame-1"), "changed")
  const next = await freeze("frame-2")
  assert.notEqual(next.id, frozen.id)
  assert.equal(await picks.check("frame-1"), "gone")
  await page("scrollTo(0, 160)")
  assert.equal(await picks.check("frame-2"), "changed")
  await freeze("frame-3")
  await probe.send("Emulation.setDeviceMetricsOverride", { width: 750, height: 600, mobile: false, deviceScaleFactor: 1 }, signal())
  assert.equal(await picks.check("frame-3"), "changed")
  await freeze("frame-4")
  await probe.send("Emulation.setDeviceMetricsOverride", { width: 750, height: 600, mobile: false, deviceScaleFactor: 2 }, signal())
  assert.equal(await picks.check("frame-4"), "changed", "a density change alone invalidates the review")
  await freeze("frame-5")
  await page('document.querySelector("#tile-1").replaceWith(document.querySelector("#tile-1").cloneNode(true))')
  assert.equal(await picks.check("frame-5"), "changed", "even an identical replacement needs review")
  await freeze("frame-6")
  previews.browserTarget("task", { ...after, tab: "other" }, () => {}, "agent")
  assert.equal(await picks.check("frame-6"), "gone")
  await assert.rejects(freeze("stale-frame"), /preview changed/)
  previews.browserTarget("task", after, () => {}, "agent")
  const closing = picks.freeze({ id: "discard", target: { browser: "live", tab } })
  picks.cancel("discard")
  await assert.rejects(closing)
  assert.equal(await picks.check("discard"), "gone")
  for (const ms of [15_000, 12_000, 3000]) {
    const id = `timeout-${ms}`
    const request = { id, target: { browser: "live", tab } }
    if (ms === 3000) await picks.freeze(request)
    const expired = mock.method(AbortSignal, "timeout", (delay: number) => delay === ms ? AbortSignal.abort() : timeout(delay))
    try {
      if (ms !== 3000) await assert.rejects(picks.freeze(request))
      assert.equal(await picks.check(id), "gone", "an expired operation still fails closed")
    } finally {
      expired.mock.restore()
    }
  }
  await picks.freeze({ id: "before-navigation", target: { browser: "live", tab } })
  await agent({ action: "navigate", target: after, url: origin })
  await waitFor("document.querySelectorAll('article').length === 2", "the new document")
  assert.equal(await picks.check("before-navigation"), "gone", "never reuse a frame in the next document")
  console.log("Frozen review: marked and opaque areas masked, isolated pin map, free agent input, scroll, reuse, scale, preview switch and cancellation")

  const current = previews.read("task", false)?.pickSource
  assert.ok(current && picks.sourceMatches("task", current))
  await service.releaseOwner("agent")
  assert.equal(picks.sourceMatches("task", current), false, "the last frame can outlive the tab lease")
  previews.close()
  picks.close()
  console.log("Element pick: the host's targets, start, wait and cancel over a live tab")
} finally {
  service.close()
  const exited = new Promise((settle) => chromium.once("exit", settle))
  chromium.kill()
  await exited
  await vite.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
}
