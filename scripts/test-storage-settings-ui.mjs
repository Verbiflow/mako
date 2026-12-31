import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, frames, navigate, press } from "./lib/test-window.mjs"
import { uiVite } from "./lib/ui-vite.mjs"

if (!process.versions.electron) {
  const root = testScratch("mako-storage-settings-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    server: {
      host: "127.0.0.1", port: Number(process.env.PORT) || 0,
      fs: { allow: [process.cwd(), await realpath("node_modules/@fontsource-variable/geist")] },
    },
  })
  try {
    await server.listen()
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "storage-settings", main: fileURLToPath(import.meta.url) }))
    const env = { ...withoutAccounts(process.env), HOME: root, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
    delete env.ELECTRON_RUN_AS_NODE
    process.exitCode = await runElectronCheck("Storage settings", [root], { env, ms: 90_000 })
  } finally {
    await server.close()
  }
} else {
  void check()
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  app.setPath("userData", join(process.env.MAKO_UI_TEST_ROOT, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1200, height: 860, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (condition) => {
    for (const end = Date.now() + 15_000; Date.now() < end;) {
      if (await evaluate(condition)) return
      await evaluate("new Promise(done => requestAnimationFrame(() => done(true)))")
    }
    throw new Error(`Not found: ${condition}`)
  }
  const open = (id) => evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: '${id}' }))`)
  try {
    await navigate(window, process.env.MAKO_UI_TEST_URL + "?mock")
    await until('!!document.querySelector("[data-rail-top]")')
    await evaluate(`{
      window.calls = []
      window.gate = Promise.withResolvers()
      for (const name of ["planStorage", "storage", "worktreeRetention", "threadScratch", "snapshotBudget", "setWorktreeRetention"]) {
        const original = window.mako[name]
        window.mako[name] = (...args) => {
          calls.push(name === "storage" ? name + ":" + args[0] : name)
          if (name === "setWorktreeRetention" && window.saving) {
            const preview = original(...args)
            window.writes.push(args[0])
            return window.saving.promise.then(() => preview)
          }
          if (name !== "worktreeRetention") return original(...args)
          return window.gate.promise.then(() => original(...args))
        }
      }
      true
    }`)
    const reads = ["worktreeRetention", "planStorage", "storage:true", "threadScratch", "snapshotBudget"]
    const expectCalls = async (step, expected) => {
      await frames(page)
      const calls = await evaluate("window.calls.splice(0)")
      console.log(step, calls.join(", ") || "no storage calls")
      assert.deepEqual(calls.sort(), expected.slice().sort(), step)
    }
    const leave = async () => {
      await open("appearance")
      await until('!document.querySelector("[data-settings-part=storage]")')
    }
    const retention = '!!document.querySelector("[data-setting-row=worktrees-when-done] select")'
    await open("updates")
    await until('!!document.querySelector("[data-settings-part=updates]")')
    await expectCalls("Updates", [])
    await open("maintenance#diagnostics")
    await until('!!document.querySelector("#diagnostics[data-setting-reveal]")')
    await expectCalls("Diagnostics", [])
    await leave()
    await press(page, "[data-settings-section=maintenance]")
    await until('!!document.querySelector("[data-settings-part=updates]")')
    await expectCalls("Maintenance", [])

    // Let the disk report arrive before retention. The late days used to remount all three controls.
    await press(page, "[data-settings-section=storage]")
    await until('!!document.querySelector("[data-storage-retention]")')
    await evaluate("gate.resolve()")
    await until(retention)
    await expectCalls("Storage", reads)
    const review = "[data-storage-review]"
    assert.equal(await evaluate('!!document.querySelector("[data-storage-review]")'), true)
    await evaluate(`{
      window.removals = []
      const remove = window.mako.reclaimStorage
      window.mako.reclaimStorage = async (...args) => {
        removals.push(args)
        const report = await remove(...args)
        const latest = report.reclaims[0]
        const [set] = latest.removed
        const kept = { ...set, class: "keep", reviewedSet: false, parts: ["second"], bytes: set.bytes / 2, reason: "A turn needs this checkpoint." }
        const partial = { ...latest, removed: [{ ...set, parts: ["first"], bytes: set.bytes / 2 }], kept: [kept] }
        const stale = { ...latest, at: new Date(Date.now() - 10000).toISOString(), removed: [], unmatched: 1 }
        return { ...report, reclaims: [partial, stale], plan: { ...report.plan, items: [...report.plan.items, kept] } }
      }
      const review = document.querySelector("[data-storage-review]")
      review.style.width = "300px"
      review.querySelector("summary").focus()
    }`)
    for (const type of ["keyDown", "keyUp"]) {
      await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32 })
    }
    await until('!!document.querySelector("[data-family][open] [data-reclaim-item]")')
    assert.match(await evaluate('document.querySelector("[data-family][open]").innerText'), /phone-open-2/)
    assert.equal(await evaluate('document.querySelectorAll("[data-family] [role=checkbox]").length'), 0)
    assert.equal(await evaluate('document.querySelectorAll("[data-storage-review] [aria-checked=true]").length'), 0)
    const check = review + " [role=checkbox]"
    await press(page, check)
    await press(page, review + " button", { text: "Review selection" })
    assert.equal(await evaluate(`(() => {
      const review = document.querySelector("[data-storage-review]")
      return review.scrollWidth === review.clientWidth
    })()`), true, "a narrow confirmation and expanded family fit")
    await press(page, review + " button", { text: "Cancel" })
    assert.deepEqual(await evaluate("removals"), [])
    await press(page, review + " button", { text: "Review selection" })
    await press(page, review + " button", { text: "Remove checkpoints" })
    assert.deepEqual(await evaluate("removals"), [["now", ["snapshots:fixture"]]])
    await until('document.querySelector("[data-storage-reclaims]").innerText.includes("1 checkpoint removed (3.1 GB estimated). 1 checkpoint left for review.")')
    assert.match(await evaluate('document.querySelector("[data-storage-reclaims]").innerText'), /Nothing matched the current preview/)
    assert.equal(await evaluate('document.querySelectorAll("[data-storage-review] [role=checkbox]").length'), 0)
    await evaluate('document.querySelector("[data-storage-review]").style.width = ""')
    const period = `document.querySelector('[aria-label="Quiet period on this device"]')`
    assert.equal(await evaluate(`${period}.value`), "7")
    assert.equal(await evaluate(`document.querySelectorAll('[data-setting-row="quiet-period-on-this-device"]').length`), 1)
    // A second edit while Keep all waits for its preview must preserve the keep flag.
    const mode = `document.querySelector('[aria-label="Worktrees when work is done"]')`
    await evaluate(`{
      window.saving = Promise.withResolvers()
      window.writes = []
      const worktrees = ${mode}
      worktrees.value = "keep"
      worktrees.dispatchEvent(new Event("change", { bubbles: true }))
    }`)
    await until("writes.length === 1")
    await evaluate(`{
      const days = ${period}
      days.value = "14"
      days.dispatchEvent(new Event("change", { bubbles: true }))
    }`)
    await expectCalls("Only Keep all has reached the host", ["setWorktreeRetention"])
    await evaluate("saving.resolve()")
    await until(`${period}.value === "14" && ${mode}.value === "keep"`)
    assert.deepEqual(await evaluate("writes"), [{ kind: "mode", mode: "preview", finishedFins: false }, { kind: "days", days: 14 }])
    await evaluate("window.saving = undefined")
    await expectCalls("Change days", ["setWorktreeRetention", "planStorage"])
    await evaluate(`{
      const days = ${period}
      days.value = "custom"
      days.dispatchEvent(new Event("change", { bubbles: true }))
    }`)
    await until('!!document.querySelector("[name=days]")')
    await evaluate('document.querySelector("[name=days]").value = "21"')
    await expectCalls("Editing custom days", [])
    await press(page, "#storage form button", { text: "Save" })
    await until(`${period}?.value === "21"`)
    await expectCalls("Save custom days", ["setWorktreeRetention", "planStorage"])
    for (const link of ["storage", "maintenance#quiet-period-on-this-device", "maintenance#storage", "maintenance#worktrees-when-done"]) {
      await leave()
      await open(link)
      await until(retention)
      await until('!!document.querySelector("#storage[data-setting-reveal], #storage [data-setting-reveal]")')
      assert.equal(await evaluate(`${period}.value`), "21")
      await expectCalls(link, reads)
    }
    // A second visit joins a pending inspection. A failure releases it so the retry can read again.
    await leave()
    await evaluate("window.gate = Promise.withResolvers(); true")
    await open("maintenance#worktrees-when-done")
    await until('!!document.querySelector("[data-setting-row=worktrees-when-done][data-setting-reveal]")')
    assert.equal(await evaluate(retention), false)
    await expectCalls("Waiting for retention", reads)
    await leave()
    await open("storage")
    await until('!!document.querySelector("[data-storage-retention]")')
    await expectCalls("Reopen during inspection", reads.filter((name) => name !== "worktreeRetention"))
    await until('!!document.querySelector("#storage[data-setting-reveal]")')
    await evaluate("gate.reject(new Error('fixture')); window.gate = Promise.withResolvers(); gate.resolve()")
    await until('!!document.querySelector("#storage [data-mend]")')
    await press(page, "#storage [data-mend] button", { text: "Read again" })
    await until(retention)
    await expectCalls("Retry retention", ["worktreeRetention"])
    await leave()
    await open("updates")
    await until('!!document.querySelector("#updates")')
    await press(page, '[aria-label="Search settings"]')
    await page.insertText("che")
    await until(`!!document.querySelector('[data-settings-row="storage#rewind-checkpoints"]')`)
    await expectCalls("Incomplete search", [])
    await evaluate(`document.querySelector('[aria-label="Search settings"]').select()`)
    await page.insertText("rewind")
    await expectCalls("No reads until a selection", [])
    page.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
    page.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
    await until('!!document.querySelector("[data-setting-row=rewind-checkpoints][data-setting-reveal]")')
    await expectCalls("Search for Rewind", reads)
    assert.equal(await evaluate('document.activeElement === document.querySelector("main[aria-label=Storage]")'), true)
    assert.equal(await evaluate(`document.querySelector('[aria-label="Search settings"]').value`), "")
    await leave()
    await open("updates")
    await until('!!document.querySelector("#updates")')
    await expectCalls("Updates after a previous search", [])
    // Count page renders separately from updates inside it, without a timing threshold.
    await evaluate(`import("/src/components/settings/settings-dialog.tsx").then(({ SETTINGS_SECTIONS }) => {
      const skills = SETTINGS_SECTIONS.find(section => section.id === "skills")
      window.skillRenders = 0
      skills.Component = new Proxy(skills.Component, {
        apply(component, receiver, args) {
          window.skillRenders++
          return Reflect.apply(component, receiver, args)
        }
      })
    })`)
    // Keep page headings on the same gutter as Inbox, even beyond the reading width.
    for (const width of [1512, 1920, 430]) {
      await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false })
      for (const [id, selector] of [["rules", "#account-rules"], ["skills", "#skills input"]]) {
        await open(id)
        await until(`!!document.querySelector("${selector}")`)
        await frames(page)
        const aligned = await evaluate(`(() => {
          const main = document.querySelector("${selector}").closest("main")
          const left = main.querySelector("h2").getBoundingClientRect().left - main.getBoundingClientRect().left
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
          return Math.abs(left - Math.max(rem, Math.min(innerWidth * 0.02, 2 * rem))) < 1 && main.scrollWidth <= main.clientWidth
        })()`)
        assert.ok(aligned, `${id} at ${width} stays on the left gutter without overflow`)
      }
      if (width === 430) {
        assert.ok(await evaluate(`(() => {
          const field = document.querySelector("#skills input")
          const refresh = field.parentElement.querySelector("button")
          return field.nextElementSibling.getBoundingClientRect().top >= refresh.getBoundingClientRect().bottom
        })()`), "the skill count fits below Refresh")
      }
    }
    await press(page, "#skills input")
    await page.insertText("draft")
    const renders = await evaluate("window.skillRenders")
    assert.ok(renders > 0)
    // At phone width the same menu and search reach every page, including the theme controls.
    await press(page, '[aria-label="Settings sections"]')
    await until('!!document.querySelector("[data-settings-section=appearance]")?.offsetWidth')
    assert.equal(await evaluate('document.querySelectorAll("[data-settings-section=appearance]").length'), 1)
    await press(page, '[aria-label="Search settings"]')
    await page.insertText("woodblock")
    await until(`!!document.querySelector('[data-settings-row="appearance#art-style"]')`)
    assert.equal(await evaluate("window.skillRenders"), renders, "search leaves the active page alone")
    assert.equal(await evaluate('document.querySelector("#skills input").value'), "draft")
    if (process.env.MAKO_UI_SHOTS) {
      await mkdir(process.env.MAKO_UI_SHOTS, { recursive: true })
      await frames(page)
      await writeFile(join(process.env.MAKO_UI_SHOTS, "settings-search.png"), (await capturedPage(page)).toPNG())
    }
    page.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
    page.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
    await until('!!document.querySelector("[data-setting-row=art-style][data-setting-reveal]")')
    assert.equal(await evaluate(`document.querySelector('[aria-label="Settings sections"]').getAttribute("aria-expanded")`), "false")
    assert.equal(await evaluate('document.activeElement === document.querySelector("main[aria-label=Appearance]")'), true)
    await press(page, '[aria-label="Search settings"]')
    await page.insertText("cloud")
    await until(`!!document.querySelector('[data-settings-row="integrations#cloud-access"]')`)
    const key = async (keyCode) => {
      page.sendInputEvent({ type: "keyDown", keyCode })
      page.sendInputEvent({ type: "keyUp", keyCode })
      await frames(page)
    }
    await key("Down")
    assert.equal(await evaluate("document.activeElement.dataset.settingsRow"), "integrations#cloud-access")
    await key("Up")
    assert.equal(await evaluate("document.activeElement.ariaLabel"), "Search settings")
    await press(page, '[aria-label="Clear search"]')
    assert.equal(await evaluate("document.activeElement.value"), "")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 820, deviceScaleFactor: 1, mobile: false })
    for (const id of await evaluate('[...document.querySelectorAll("[data-settings-section]")].map(button => button.dataset.settingsSection)')) {
      await open(id)
      await until(`!!document.querySelector('[data-settings-section="${id}"][aria-current]')`)
      await frames(page)
      assert.ok(await evaluate(`(() => {
        const main = document.querySelector("main[aria-label]")
        return main.clientWidth > 0 && main.scrollWidth <= main.clientWidth
      })()`), `${id} fits a narrow window`)
    }
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
}
