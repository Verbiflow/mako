import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, frames, navigate, pageIdle, press, withMotion } from "./lib/test-window.mjs"

/**
 * The desk's anchored popovers (`AnchoredPopover`) on the fixture page `scripts/anchored-popover.html`, with the real
 * confirmation, Wait › At a time… and Restore a version: each opens at the control that asked, nothing dims the desk,
 * focus goes in and comes back, arrows and Return answer, Escape and a press outside close it, a list arriving after it
 * opened never moves it, and at a phone's width it is a sheet along the bottom with nothing dimmed. Screenshots, dark and
 * light, stay in the printed directory (or `--out`). `--shots` only takes them, asserting nothing: for a picture of a
 * build from before.
 *
 *   node scripts/test-anchored-popover-ui.mjs [--out <dir>] [--shots]
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-anchored-popover-ui-")
  const out = option("--out") ? resolve(option("--out")) : root
  await mkdir(out, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0 } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-anchored-popover-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_OUT: out, MAKO_UI_TEST_URL: server.resolvedUrls.local[0], MAKO_UI_TEST_SHOTS: args.includes("--shots") ? "1" : "" }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
  if (!process.exitCode) console.log(`Screenshots: ${out}`)
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const out = process.env.MAKO_UI_TEST_OUT
  const base = process.env.MAKO_UI_TEST_URL
  const shotsOnly = process.env.MAKO_UI_TEST_SHOTS === "1"
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1100, height: 720, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1100, 720)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Anchored popover UI verification exceeded its 120-second limit")
    app.exit(1)
  }, 120_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(out, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}`)
      }
      await frames(page, 1)
    }
  }
  const settled = async () => {
    await evaluate(`Promise.all(document.getAnimations().filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime)).map((each) => each.finished.catch(() => {}))).then(() => true)`)
    await pageIdle(page)
  }
  const key = async (name, code = name, keyCode) => {
    const text = name === "Enter" ? "\r" : undefined
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, ...(keyCode && { windowsVirtualKeyCode: keyCode }), ...(text && { text }) })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, ...(keyCode && { windowsVirtualKeyCode: keyCode }) })
  }
  const shot = async (name) => {
    await settled()
    await writeFile(join(out, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const rect = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null })()`)
  /** Whether anything covers the desk: a press in the transcript's middle lands on the transcript. */
  const deskUncovered = () => evaluate(`(() => { const main = document.querySelector("main"); const r = main.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 40, r.top + 30); return Boolean(top && main.contains(top)) && !document.querySelector("[data-slot=dialog-overlay]") })()`)
  /** The popover sits beside its anchor: its nearest edge within `gap` of the anchor's box, either axis. */
  const beside = (popover, anchor, gap = 24) => {
    const dx = Math.max(anchor.left - popover.right, popover.left - anchor.right, 0)
    const dy = Math.max(anchor.top - popover.bottom, popover.top - anchor.bottom, 0)
    return dx <= gap && dy <= gap
  }
  const focusIn = (selector) => evaluate(`Boolean(document.activeElement?.closest(${JSON.stringify(selector)}))`)
  const focused = () => evaluate(`document.activeElement?.textContent?.trim() || document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName`)

  for (const theme of ["dark", "light"]) {
    await navigate(window, `${base}scripts/anchored-popover.html?theme=${theme}`)
    await until(`document.querySelector("[data-fixture-remove]") !== null`, "the fixture desk")
    await settled()

    // A confirmation from a rail row's button opens at it, the desk still there.
    await press(page, "[data-fixture-remove]")
    await until(`document.querySelector("[data-confirm-dialog]") !== null`, "the confirmation")
    await shot(`confirm-row-${theme}`)
    if (!shotsOnly) {
      assert.ok(beside(await rect("[data-confirm-dialog]"), await rect("[data-fixture-remove]")), "the confirmation opens at the Remove button")
      assert.ok(await deskUncovered(), "nothing dims or covers the desk")
      assert.ok(await focusIn("[data-confirm-dialog]"), "focus is in the confirmation")
      await key("ArrowRight")
      assert.equal(await focused(), "Cancel", "an arrow steps to Cancel")
      await key("ArrowRight")
      assert.equal(await focused(), "Remove", "and on to Remove")
      await key("Escape")
      await until(`document.querySelector("[data-confirm-dialog]") === null`, "Escape closes it")
      assert.equal(await evaluate(`document.body.dataset.fixtureAnswer`), "false", "Escape answers no")
      assert.equal(await evaluate(`document.activeElement?.hasAttribute("data-fixture-remove")`), true, "focus is back on the Remove button")
      // Return on the focused answer answers it.
      await press(page, "[data-fixture-remove]")
      await until(`document.querySelector("[data-confirm-dialog]") !== null`, "the confirmation again")
      await key("ArrowLeft")
      assert.equal(await focused(), "Remove", "an arrow back from the panel steps to the last answer")
      await key("Enter", "Enter", 13)
      await until(`document.body.dataset.fixtureAnswer === "true"`, "Return on Remove answers yes")
      await until(`document.querySelector("[data-confirm-dialog]") === null`, "the answered confirmation closes")
      // A press outside closes it, and answers no.
      await press(page, "[data-fixture-remove]")
      await until(`document.querySelector("[data-confirm-dialog]") !== null`, "the confirmation a third time")
      await press(page, "main p")
      await until(`document.querySelector("[data-confirm-dialog]") === null && document.body.dataset.fixtureAnswer === "false"`, "a press outside closes it with no")
    } else {
      await key("Escape")
      await until(`document.querySelector("[data-confirm-dialog]") === null`, "closed")
    }

    // From a menu's row: the menu closes, the confirmation opens where it was and keeps focus.
    await press(page, "[data-fixture-menu]")
    await until(`document.querySelector("[data-fixture-discard]") !== null`, "the menu")
    await settled()
    await press(page, "[data-fixture-discard]")
    await until(`document.querySelector("[data-confirm-dialog]") !== null && document.querySelector("[data-fixture-discard]") === null`, "the menu's confirmation")
    await shot(`confirm-menu-${theme}`)
    if (!shotsOnly) {
      const menu = await rect("[data-fixture-menu]")
      const popover = await rect("[data-confirm-dialog]")
      assert.ok(popover.bottom <= menu.top + 4 && popover.top > 200, `the confirmation opens over the composer's menu, where the menu was: ${JSON.stringify(popover)}`)
      assert.ok(await focusIn("[data-confirm-dialog]"), `focus stays in the confirmation once the menu hands its own back: ${await focused()}`)
      assert.ok(await deskUncovered(), "nothing dims the desk")
    }
    await key("Escape")
    await until(`document.querySelector("[data-confirm-dialog]") === null`, "closed")

    // Wait › At a time… at the menu's row, its field focused.
    await press(page, "[data-fixture-menu]")
    await until(`document.querySelector("[data-fixture-wait]") !== null`, "the menu")
    await settled()
    await press(page, "[data-fixture-wait]")
    await until(`document.querySelector("[data-wait-at]") !== null && document.querySelector("[data-fixture-wait]") === null`, "the time popover")
    await shot(`wait-at-${theme}`)
    if (!shotsOnly) {
      assert.ok((await rect("[data-wait-at]")).bottom <= (await rect("[data-fixture-menu]")).top + 4, "it opens over the composer")
      await until(`document.activeElement?.getAttribute("aria-label") === "Send at"`, "its field has focus")
      assert.ok(await deskUncovered(), "nothing dims the desk")
    }
    await key("Escape")
    await until(`document.querySelector("[data-wait-at]") === null`, "Escape closes it")

    // Restore a version at the rail's foot: the list arrives after it opened and it never moves.
    await press(page, "[data-fixture-restore]")
    await until(`document.querySelector("[data-restore-versions]") !== null`, "the restore popover")
    await settled()
    if (!shotsOnly) {
      await evaluate(`(() => {
        const seen = window.__places = []
        const node = document.querySelector("[data-restore-versions]")
        const record = () => {
          if (!node.isConnected) return
          const r = node.parentElement.getBoundingClientRect()
          seen.push(Math.round(r.left) + "," + Math.round(r.top))
          if (seen.length < 90) requestAnimationFrame(record)
        }
        record()
        new MutationObserver(() => { const r = node.parentElement.getBoundingClientRect(); seen.push(Math.round(r.left) + "," + Math.round(r.top)) }).observe(node, { subtree: true, childList: true, characterData: true })
      })()`)
    }
    const before = await rect("[data-restore-versions]")
    await evaluate(`window.__answerVersions()`)
    await until(`document.querySelectorAll("[data-lost-version]").length === 3`, "the versions")
    await settled()
    await shot(`restore-${theme}`)
    if (!shotsOnly) {
      await until(`window.__places.length >= 90`, "frames recorded")
      const places = [...new Set(await evaluate(`window.__places`))]
      assert.deepEqual(places, [places[0]], `the popover never moved as its list arrived: ${places.join(" → ")}`)
      const after = await rect("[data-restore-versions]")
      assert.equal(after.top, before.top, "its top stays where it opened")
      assert.ok(after.bottom <= 720, `it stays in the window: ${JSON.stringify(after)}`)
      assert.ok(beside(after, await rect("[data-fixture-restore]")), "beside the row's button")
      // The press check: a row's Restore pressed where it was aimed.
      await press(page, "[data-lost-version] button")
      await until(`document.querySelectorAll("[data-lost-version]").length === 2`, "the pressed version restored")
    }
    await key("Escape")
    await until(`document.querySelector("[data-restore-versions]") === null`, "closed")
    if (!shotsOnly) await until(`document.activeElement?.hasAttribute("data-fixture-restore")`, "focus back on the row's button")
  }

  // A phone's width: a sheet along the bottom, its full width, nothing dimmed.
  atSize(window, 390, 760)
  for (const theme of ["dark", "light"]) {
    await navigate(window, `${base}scripts/anchored-popover.html?theme=${theme}`)
    await until(`document.querySelector("[data-fixture-remove]") !== null`, "the fixture desk")
    await settled()
    await press(page, "[data-fixture-remove]")
    await until(`document.querySelector("[data-confirm-dialog]") !== null`, "the phone's confirmation")
    await shot(`confirm-phone-${theme}`)
    if (!shotsOnly) {
      const sheet = await rect("[data-confirm-dialog]")
      const height = await evaluate("innerHeight")
      assert.ok(sheet.left === 0 && Math.round(sheet.right) === 390 && Math.abs(sheet.bottom - height) <= 1, `a sheet along the bottom: ${JSON.stringify(sheet)}`)
      assert.equal(await evaluate(`document.querySelector("[data-confirm-dialog]").dataset.anchoredForm`), "sheet")
      assert.equal(await evaluate(`!document.querySelector("[data-slot=dialog-overlay]") && document.elementFromPoint(20, 20)?.closest("[data-fixture-rail], main") !== null`), true, "nothing dims or covers the rest")
    }
    await key("Escape")
    await until(`document.querySelector("[data-confirm-dialog]") === null`, "closed")
  }

  clearTimeout(watchdog)
  console.log(shotsOnly ? "Anchored popovers: screenshots taken" : "Anchored popovers: at their control, nothing dimmed, keys, a press outside, held while their list arrives, a sheet on a phone")
  app.exit(0)
}
