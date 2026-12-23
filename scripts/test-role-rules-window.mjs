import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage } from "./lib/test-window.mjs"

/**
 * Settings › Models' fields for the person's standing rules, the production section on the mock bridge, driven with
 * trusted input: a rule typed and saved on blur, read back from the bridge, each Preview opened with its rough token
 * count, and dark and light captures. `node scripts/test-role-rules-window.mjs [evidence folder]`.
 */
if (!process.versions.electron) {
  const { createServer } = await import("vite")
  const root = testScratch("mako-role-rules-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: Number(process.env.MAKO_UI_PORT ?? 0), hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ main: fileURLToPath(import.meta.url) }))
  const evidence = resolve(process.argv[2] ?? join(root, "evidence"))
  const env = { ...process.env, MAKO_ROLE_RULES_URL: server.resolvedUrls.local[0], MAKO_ROLE_RULES_ROOT: root, MAKO_ROLE_RULES_EVIDENCE: evidence }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("exit", done)
      child.once("error", fail)
    })
  } finally {
    await server.close()
  }
} else {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_ROLE_RULES_ROOT
  const evidence = process.env.MAKO_ROLE_RULES_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  await mkdir(evidence, { recursive: true })
  const window = new BrowserWindow({ show: false, width: 820, height: 1000, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  // On Linux a window never shown is never mapped, and Chromium there let synthetic input to it go nowhere: a press into
  // a field, a press elsewhere and an Escape each failed CI's runner in turn, never a Mac. Shown without focus, it takes
  // them; on a Mac it stays hidden, as every other check's window does.
  if (process.platform === "linux") window.showInactive()
  const page = window.webContents
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  // What the check is doing, which its 60-second limit names: two runs on Linux CI hit it and said nothing more.
  let step = "the page loads"
  // A capture waits for the window to paint: its animations to end and two frames to follow, as long as any condition
  // here. Both were waits in the page with no end, so a window that painted no frames (CI's Linux Electron before it
  // composited in software, #1568) held the check to its 60-second limit without a word.
  const capture = async (name, selector) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "start" }); window.scrollBy(0, -24)`)
    // The person's rules close what an agent reads: the captures show the end of an open preview.
    await evaluate(`document.querySelectorAll("[data-role-preview] pre").forEach((pre) => { pre.scrollTop = pre.scrollHeight })`)
    const painted = await evaluate(`window.__painted ?? (window.__painted = 0, requestAnimationFrame(function paint() { window.__painted += 1; requestAnimationFrame(paint) }), 0)`)
    await until(`!document.getAnimations().some((animation) => animation.playState === "running") && window.__painted >= ${painted + 2}`, `${name}: its animations end and the window paints two frames`)
    step = `${name}: the window's capture`
    await writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, what = code) => {
    step = what
    const end = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        const seen = await evaluate(`window.mako.finDefaults().then((reading) => JSON.stringify({ policy: reading.policy, focus: document.activeElement?.closest("[data-role-rules]")?.getAttribute("data-role-rules") ?? document.activeElement?.tagName }))`).catch(() => "unreadable")
        throw new Error(`UI condition timed out: ${what}; the page had ${seen}`)
      }
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  // A press aims where the target was on a painted frame, and only once it held still for two: the fields render
  // before the readings above them land and move them (16 px when those come half a second late), and a press sent
  // before the page's first frame can reach nothing. Still isn't enough for a toast: it renders below the window and
  // slides in only once its effect has run and its transition moves, and a window that paints no frames for a while
  // holds the transition at its start. Two reads there agreed on a button below the window (CI's Linux runner,
  // "covers ... at {x:732,y:994}: nothing"), so the target must also be in the window with no transition moving it.
  const settle = (selector) => evaluate(`(async () => {
      const found = document.querySelector(${JSON.stringify(selector)})
      found.scrollIntoView({ block: "center" })
      // A frame, or a tenth of a second where the window paints none.
      const frame = () => new Promise((done) => {
        const read = () => { clearTimeout(timer); done(found.getBoundingClientRect()) }
        const timer = setTimeout(read, 100)
        requestAnimationFrame(read)
      })
      const moving = () => document.getAnimations().some((animation) => animation.playState === "running" && animation.effect?.target?.contains(found))
      const inView = (box) => box.x + box.width / 2 >= 0 && box.x + box.width / 2 < innerWidth && box.y + box.height / 2 >= 0 && box.y + box.height / 2 < innerHeight
      let before = await frame()
      for (let frames = 0; frames < 60; frames += 1) {
        const now = await frame()
        if (now.x === before.x && now.y === before.y && now.width === before.width && now.height === before.height && inView(now) && !moving()) break
        before = now
      }
      return { x: Math.round(before.x + before.width / 2), y: Math.round(before.y + before.height / 2) }
    })()`)
  // A press is the page's own click on a target proved uncovered where it stands. Synthetic presses were the last of this
  // check's input through the runner: CI's Linux runner dropped them now and then (#1207, #1214, #1217, #1220 moved the
  // field's focus, its blur and Escape to the page for it), and a toggle that never got its press left the preview
  // shut, "UI condition timed out: [data-role-preview=forFins]", with the page otherwise as it should be. What a press
  // checks here is what the toggle opens, not the runner's input.
  const press = async (selector) => {
    const point = await settle(selector)
    const at = await evaluate(`(() => { const found = document.querySelector(${JSON.stringify(selector)}); const top = document.elementFromPoint(${point.x}, ${point.y}); return found.contains(top) ? "" : top?.outerHTML.slice(0, 120) ?? "nothing" })()`)
    if (at) throw new Error(`Something covers ${selector} at ${JSON.stringify(point)}: ${at}`)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click(), true`)
    return point
  }
  const field = (role) => `[data-role-rules=${role}] textarea`
  // Typing goes wherever focus is, so a field is typed into only once it has focus. Nothing may cover the field where
  // it's pressed; the field then takes focus from the page itself. CI's Linux runners sometimes never delivered a
  // synthetic press to the page at all (none recorded, focus left on the body), which is the runner's input, not
  // the window's: a native textarea takes focus on a click it receives.
  const focusField = async (role) => {
    const selector = JSON.stringify(field(role))
    const point = await settle(field(role))
    const at = await evaluate(`document.elementFromPoint(${point.x}, ${point.y}) === document.querySelector(${selector}) ? "" : document.elementFromPoint(${point.x}, ${point.y})?.outerHTML.slice(0, 120) ?? "nothing"`)
    if (at) throw new Error(`Something covers the ${role} field at ${JSON.stringify(point)}: ${at}`)
    // As a click below a short rule leaves it: the caret after its last word.
    await evaluate(`(() => { const found = document.querySelector(${selector}); found.focus(); found.setSelectionRange(found.value.length, found.value.length) })()`)
    assert.ok(await evaluate(`document.activeElement === document.querySelector(${selector})`), `the ${role} field takes focus`)
  }
  // Leaving a field is what saves it. Focus leaves it from the page itself, as it does for a click elsewhere: a synthetic
  // press there sometimes never reached the page on CI's Linux runner, and the save it was for never ran.
  const leaveField = async () => {
    await evaluate("document.activeElement?.blur(), true")
    assert.ok(await evaluate("!document.activeElement?.matches('[data-role-rules] textarea')"), "focus left the field")
  }
  const preview = (role) => `[data-role-rules=${role}] button[aria-expanded]`
  const theme = (light) => evaluate(`document.documentElement.classList.toggle("light", ${light})`)
  const saved = () => evaluate("window.mako.finDefaults().then((reading) => reading.policy)")
  const timer = setTimeout(() => {
    console.error(`The role rules UI check exceeded its 60-second limit at: ${step}`)
    app.exit(1)
  }, 60_000)
  try {
    await window.loadURL(`${process.env.MAKO_ROLE_RULES_URL}scripts/role-rules.html`)
    await until(`document.querySelector(${JSON.stringify(field("forFins"))}) !== null`, "the fields render")
    const labels = await evaluate(`[...document.querySelectorAll("[data-role-rules] label")].map((label) => label.innerText)`)
    assert.deepEqual(labels, ["For every Fin", "For every Thread that starts Fins", "For every Apex"])
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field("forFins"))}).placeholder`), "Run the tests you touch before you report")
    const below = await evaluate(`document.querySelector("[aria-label='Your rules for Fins']").compareDocumentPosition(document.querySelector("[data-role-rules]")) & Node.DOCUMENT_POSITION_FOLLOWING`)
    assert.ok(below, "the fields sit under the model rules")

    /* Typed and saved on blur, as a rule saves. */
    await focusField("forFins")
    await page.debugger.sendCommand("Input.insertText", { text: "Run the tests you touch before you report.\nNever push to main." })
    await focusField("forLeads")
    await page.debugger.sendCommand("Input.insertText", { text: "Ask me before starting more than four Fins." })
    await leaveField()
    await until(`window.mako.finDefaults().then((reading) => reading.policy.forLeads === "Ask me before starting more than four Fins.")`, "both saved")
    assert.equal((await saved()).forFins, "Run the tests you touch before you report.\nNever push to main.")
    assert.deepEqual((await saved()).rules.length, 3, "the model rules are kept")

    /* Escape reverts and saves nothing. */
    await focusField("forLeads")
    await page.debugger.sendCommand("Input.insertText", { text: " Or five." })
    // Escape goes to the field from the page, as its focus and blur do: the runner's synthetic keys need a focused window,
    // and Linux CI's is shown without focus. What's checked is the field's own answer to Escape.
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })), true`)
    await until(`document.activeElement !== document.querySelector(${JSON.stringify(field("forLeads"))})`, "Escape leaves the field")
    await new Promise((done) => setTimeout(done, 200))
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field("forLeads"))}).value`), "Ask me before starting more than four Fins.", "the field shows the saved words")
    assert.equal((await saved()).forLeads, "Ask me before starting more than four Fins.", "and the host holds them, not the discarded edit")

    /* The fields are the kit's, raised like every Settings field. */
    const tone = (selector) => evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`)
    assert.equal(await tone(field("forFins")), await evaluate(`(() => { const probe = document.createElement("div"); probe.className = "bg-raised"; document.body.append(probe); const color = getComputedStyle(probe).backgroundColor; probe.remove(); return color })()`), "raised, not sunken")
    assert.deepEqual(await evaluate(`[...document.querySelectorAll("[data-role-rules] button[aria-expanded]")].map((button) => button.innerText.trim())`), ["What every Fin reads", "What every Thread that starts Fins reads"])

    /* Each toggle shows only what the rules add, with a rough count. */
    await press(preview("forFins"))
    await until(`document.querySelector("[data-role-preview=forFins]") !== null`)
    const fin = await evaluate(`document.querySelector("[data-role-preview=forFins]").innerText`)
    assert.equal(fin.replace(/^~\d+(\.\d+)?K? tokens\n/, ""), "The person's rules for every Fin:\nRun the tests you touch before you report.\nNever push to main.", "a rough count, then the rule alone")
    await capture("fins-preview-dark.png", "[data-role-rules=forFins]")
    await press(preview("forFins"))
    await press(preview("forLeads"))
    await until(`document.querySelector("[data-role-preview=forLeads]") !== null`)
    const apex = await evaluate(`document.querySelector("[data-role-preview=forLeads]").innerText`)
    assert.ok(apex.includes("The person's rules for every Thread that starts Fins:\nAsk me before starting more than four Fins.\nThe person's rules for picking a Fin's harness and model"), "the lead rules, then the model rules")
    assert.ok(!apex.includes("agents_*"), "never Mako's own paragraph")
    await capture("apex-preview-dark.png", "[data-role-rules=forFins]")

    /* Light. */
    await theme(true)
    await capture("apex-preview-light.png", "[data-role-rules=forFins]")
    await press(preview("forLeads"))
    await press(preview("forFins"))
    await capture("fins-preview-light.png", "[data-role-rules=forFins]")
    await capture("fields-light.png", "[aria-label='Your rules for Fins']")
    await theme(false)
    await press(preview("forFins"))
    await capture("fields-dark.png", "[aria-label='Your rules for Fins']")

    /* A save that doesn't go keeps the person's words in the field, marked unsaved; leaving the field again saves them. */
    await evaluate(`window.__saveRoleRules = window.mako.saveRoleRules; window.mako.saveRoleRules = () => Promise.reject(new Error("The host refused it.")); true`)
    await focusField("forLeads")
    await page.debugger.sendCommand("Input.insertText", { text: " Or five." })
    await leaveField()
    await until(`document.querySelector("[data-role-unsaved=forLeads]") !== null`, "the field is marked unsaved")
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field("forLeads"))}).value`), "Ask me before starting more than four Fins. Or five.", "the typed words stay")
    assert.equal((await saved()).forLeads, "Ask me before starting more than four Fins.", "the host still holds what it saved")
    await capture("unsaved-dark.png", "[data-role-rules=forLeads]")
    await evaluate(`window.mako.saveRoleRules = window.__saveRoleRules; true`)
    await focusField("forLeads")
    await leaveField()
    await until(`window.mako.finDefaults().then((reading) => reading.policy.forLeads === "Ask me before starting more than four Fins. Or five.")`, "saved on the next blur")
    await until(`document.querySelector("[data-role-unsaved=forLeads]") === null`, "the mark goes once saved")

    /* Newer rules from elsewhere (another device, an agent's approved proposal), as the host's fin-defaults event
       brings them: an untouched field takes them, and leaving it saves nothing over them. */
    const elsewhere = (role, words) => evaluate(`import("/src/state/fin-defaults.ts").then(async ({ finDefaultsStore }) => { finDefaultsStore.set({ reading: await window.mako.saveRoleRules(${JSON.stringify(role)}, ${JSON.stringify(words)}), failed: false }); return true })`)
    const value = (role) => evaluate(`document.querySelector(${JSON.stringify(field(role))}).value`)
    await elsewhere("forLeads", "Ask me before starting more than five Fins.")
    await until(`document.querySelector(${JSON.stringify(field("forLeads"))}).value === "Ask me before starting more than five Fins."`, "the untouched field takes the newer rules")
    await focusField("forLeads")
    await leaveField()
    await new Promise((done) => setTimeout(done, 200))
    assert.equal((await saved()).forLeads, "Ask me before starting more than five Fins.", "leaving an untouched field saves nothing over newer rules")

    /* A field being edited keeps the person's words; leaving it saves neither, and one line offers the choice. */
    await focusField("forFins")
    await page.debugger.sendCommand("Input.insertText", { text: " Lint too." })
    await elsewhere("forFins", "Changed on the phone.")
    await until(`document.querySelector("[data-role-newer=forFins]") !== null`, "the newer rules are offered")
    assert.equal(await value("forFins"), "Run the tests you touch before you report.\nNever push to main. Lint too.", "the person's words stay")
    await leaveField()
    await new Promise((done) => setTimeout(done, 200))
    assert.equal((await saved()).forFins, "Changed on the phone.", "leaving the field saves neither")
    await capture("newer-dark.png", "[data-role-rules=forFins]")
    await press("[data-role-newer=forFins] [data-newer-keep]")
    await until(`window.mako.finDefaults().then((reading) => reading.policy.forFins === ${JSON.stringify("Run the tests you touch before you report.\nNever push to main. Lint too.")})`, "Keep yours saves the person's words")
    await until(`document.querySelector("[data-role-newer=forFins]") === null`, "the line goes once they chose")
    await focusField("forFins")
    await page.debugger.sendCommand("Input.insertText", { text: " And types." })
    await elsewhere("forFins", "Changed on the phone again.")
    await until(`document.querySelector("[data-role-newer=forFins]") !== null`, "newer rules offered again")
    await press("[data-role-newer=forFins] [data-newer-take]")
    await until(`document.querySelector(${JSON.stringify(field("forFins"))}).value === "Changed on the phone again." && document.querySelector("[data-role-newer=forFins]") === null`, "Use the newer puts the newer rules in the field")
    await leaveField()
    await new Promise((done) => setTimeout(done, 200))
    assert.equal((await saved()).forFins, "Changed on the phone again.", "and saves nothing of the discarded words")

    // The toast can outlive both the failed edit and the sign-in that made it.
    const spend = "document.querySelector('[data-cloud-spend]')"
    const retry = "[data-sonner-toast]:not([data-removed=true]) [data-button]"
    await evaluate(`(async () => {
      const { applyPreferences } = await import("/src/state/account-preferences.ts")
      const { RuntimeDisconnectedError } = await import("/packages/host/src/contracts/host-connection.ts")
      window.showSpend = (localScope, cents) => applyPreferences({ localScope, "cloud.dailySpendCents": cents })
      window.spendCalls = []
      window.mako.setPreference = async (...args) => {
        window.spendCalls.push(args)
        if (window.spendCalls.length === 1) throw new RuntimeDisconnectedError(false)
        return {}
      }
    })()`)
    for (const owner of ["other", "local", "same"]) {
      await evaluate("window.spendCalls = []; window.showSpend('same', 2000)")
      await until(`${spend}.value === "20"`)
      await evaluate(`${spend}.select()`)
      await page.debugger.sendCommand("Input.insertText", { text: "35.50" })
      await leaveField()
      await until(`document.querySelector("${retry}")?.textContent === "Try again"`, "the real retry action appears")
      await evaluate(`window.showSpend("${owner}", 1000)`)
      await until(`${spend}.value === "10"`)
      await press(retry)
      await until(`!document.querySelector("${retry}")`, "the retry action leaves")
      const edit = ["cloud.dailySpendCents", 3550, "same"]
      assert.deepEqual(await evaluate("window.spendCalls"), owner === "same" ? [edit, edit] : [edit])
      assert.equal(await evaluate(`${spend}.value`), owner === "same" ? "35.50" : "10")
    }
    await evaluate(`${spend}.select()`)
    await page.debugger.sendCommand("Input.insertText", { text: "42" })
    await evaluate("window.showSpend('other', 3550)")
    await until(`${spend}.value === "35.50"`, "an equal ceiling on another account retires the draft")
    await leaveField()
    assert.equal(await evaluate("window.spendCalls.length"), 2)

    /* The phone: the same two rules, saved to the account they follow (every Mac hears them), with the same toggles. */
    window.setSize(390, 844)
    await window.loadURL(`${process.env.MAKO_ROLE_RULES_URL}scripts/phone-fins.html`)
    const phone = (role) => `textarea[data-role-rules=${role}]`
    // Focus and leave a phone field from the page, as the desk's are (`focusField`, `leaveField`).
    const focusPhone = async (role) => {
      await press(phone(role))
      await evaluate(`(() => { const found = document.querySelector(${JSON.stringify(phone(role))}); found.focus(); found.setSelectionRange(found.value.length, found.value.length) })()`)
      assert.ok(await evaluate(`document.activeElement === document.querySelector(${JSON.stringify(phone(role))})`), `the phone's ${role} field takes focus`)
    }
    await until(`document.querySelector(${JSON.stringify(phone("forFins"))}) !== null`, "the phone's fields render")
    await focusPhone("forFins")
    await page.debugger.sendCommand("Input.insertText", { text: "Run the tests you touch before you report." })
    await focusPhone("forLeads")
    await page.debugger.sendCommand("Input.insertText", { text: "Ask me before starting more than four Fins." })
    await leaveField()
    await until(`window.accountPreferences()["fins.forFins"] === "Run the tests you touch before you report." && window.accountPreferences()["fins.forLeads"] === "Ask me before starting more than four Fins."`, "the phone saved both to the account")
    assert.equal((await saved()).rules.length, 3, "the model rules are kept")
    const toggles = await evaluate(`[...document.querySelectorAll("button[aria-expanded]")].map((button) => button.innerText.trim())`)
    assert.deepEqual(toggles, ["What every Fin reads", "What every Thread that starts Fins reads"])
    await press(`button[aria-expanded]`)
    await until(`document.querySelector("[data-role-preview=forFins]") !== null`)
    assert.equal((await evaluate(`document.querySelector("[data-role-preview=forFins]").innerText`)).replace(/^~\d+(\.\d+)?K? tokens\n/, ""), "The person's rules for every Fin:\nRun the tests you touch before you report.", "the same preview as the desk")
    await capture("phone-dark.png", phone("forFins"))
    await window.loadURL(`${process.env.MAKO_ROLE_RULES_URL}scripts/phone-fins.html?theme=light`)
    await until(`document.querySelector(${JSON.stringify(phone("forFins"))}) !== null`)
    await focusPhone("forFins")
    await page.debugger.sendCommand("Input.insertText", { text: "Run the tests you touch before you report." })
    await leaveField()
    await press(`button[aria-expanded]`)
    await until(`document.querySelector("[data-role-preview=forFins]") !== null`)
    await capture("phone-light.png", phone("forFins"))

    /* A rule's sheet (`Sheet` with no chip of its own): wide, it opens at the row pressed; on a phone, from the bottom;
       nothing behind it dims in either (docs/design-rules.md, "A popover at its control"). Pressed by pointer, which is
       what `pressedAnchor` notes. */
    const pointerPress = async (selector) => {
      const point = await settle(selector)
      for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
    }
    const clear = `getComputedStyle(document.querySelector(".web-sheet-backdrop")).backgroundColor === "rgba(0, 0, 0, 0)"`
    for (const [width, height] of [[1180, 820], [390, 844]]) {
      window.setSize(width, height)
      await window.loadURL(`${process.env.MAKO_ROLE_RULES_URL}scripts/phone-fins.html`)
      await until(`document.querySelector("[data-fin-rule='2']") !== null`, "the rules render")
      await pointerPress("[data-fin-rule='2']")
      await until(`document.querySelector(".web-sheet") !== null`, "the rule's sheet opens")
      assert.ok(await evaluate(clear), `nothing dims behind the sheet at ${width} px`)
      if (width > 768) {
        const { sheet, row } = await evaluate(`(() => { const box = (node) => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left } }; return { sheet: box(document.querySelector(".web-sheet")), row: box(document.querySelector("[data-fin-rule='2']")) } })()`)
        assert.equal(await evaluate(`document.querySelector(".web-sheet").dataset.form`), "dialog")
        assert.ok(Math.min(Math.abs(sheet.bottom - row.top), Math.abs(sheet.top - row.bottom)) <= 12, `wide, the sheet opens at the row pressed: ${JSON.stringify({ sheet, row })}`)
      } else {
        assert.equal(await evaluate(`document.querySelector(".web-sheet").dataset.form`), "sheet")
      }
    }
    console.log("PASS: the kit's fields under the model rules, saved on blur, Escape discards, newer rules taken untouched and offered while edited, each toggle with only what the rules add, a save that fails keeps the words marked unsaved; the same on the phone; desk and phone captures in light and dark")
  } finally {
    clearTimeout(timer)
    window.destroy()
    app.quit()
  }
}
