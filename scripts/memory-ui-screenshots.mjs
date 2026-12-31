import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage } from "./lib/test-window.mjs"

// Settings › Rules & memory on the mock bridge's Apex scene with `&memory` (`?mock&app=apex&memory`): the account's rules, the
// person's everywhere and in two folders, the lessons agents saved, and the Apex's notes with what it learned. It checks
// what each group lists and says, edits a lesson, forgets one and puts it back, and writes light and dark screenshots
// into <out>. Run it under a scratch HOME: the mock reads nothing of the person's.
//
//   node scripts/memory-ui-screenshots.mjs <out> [--port 20041]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "memory-ui-screenshots")
  const port = Number(args[args.indexOf("--port") + 1]) || 20041
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ cacheDir: join(out, "vite-cache"), server: { fs: { allow: [process.cwd(), await realpath("node_modules/@fontsource-variable/geist")] }, host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-memory-ui-screenshots", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_MEMORY_SHOTS: out, MAKO_MEMORY_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Memory screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_MEMORY_SHOTS
  const base = process.env.MAKO_MEMORY_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 960, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code).catch((error) => {
    throw new Error(`${error.message}\n  in: ${code.slice(0, 300)}`)
  })
  page.on("console", (event) => {
    if (event.level === "error") console.error(`renderer: ${event.message}`)
  })
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    await writeFile(join(out, name), (await capturedPage(page)).toPNG())
  }
  // Read each row without its Edit and Forget actions.
  const UNACTIONED = "(node) => [...node.querySelectorAll('[data-memory-entry]')].concat(node.matches('[data-memory-entry]') ? [node] : []).reduce((words, row) => words.replace(row.querySelector('[data-memory-edit]')?.parentElement?.innerText ?? '\\u0000', ''), node.innerText).replace(/\\s+/g, ' ').trim()"
  const text = (selector) => evaluate(`(${UNACTIONED})(document.querySelector(${JSON.stringify(selector)}) ?? document.createElement('div'))`)
  const open = async (theme) => {
    nativeTheme.themeSource = theme
    await window.loadURL(`${base}?mock&app=apex&memory&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'memory' })); true")
    await until("document.querySelector('[data-settings-section=rules]')?.getAttribute('aria-current') === 'page'", "Settings › Rules & memory")
    await until("document.querySelectorAll('[data-memory-entry]').length > 0", "what agents remember")
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: '${theme}' }); return true })`)
    await until(`document.documentElement.classList.contains('light') === ${theme === "light"}`, `the ${theme} theme`)
  }

  for (const theme of ["light", "dark"]) {
    await open(theme)
    const groups = await evaluate("[...document.querySelectorAll('[data-memory-kind=rules] h3')].map((node) => node.innerText.trim())")
    assert.deepEqual(groups, ["Personal", "api", "mako", "Mobile polish"], "personal, each folder, each Apex")
    assert.match(await text("[data-role-rules=forApexes]"), /For every Apex.*changed 8 days ago/)
    assert.match(await evaluate("document.querySelector('[data-role-rules=forApexes] textarea').value"), /Keep the plan short/)
    assert.match(await text("[data-memory-entry='memory:m3']"), /commit messages Write the why.* “say why in the body, the subject is just what changed” You said it, saved by the agent in “Tidy the release checklist” · for you everywhere · saved 9 days ago/, "a lesson names the Thread whose agent saved it, and keeps the person's words when they said it")
    assert.match(await text("[data-memory-entry='memory:m7']"), /pull requests One change per pull request.*Decision · Saved by the agent in “Tidy the release checklist” · for you everywhere · replaces “pull request titles” · decided 4 days ago/, "a decision, and the lesson it replaced")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-memory-entry=\"memory:m6\"]'))"), false, "a replaced lesson is said only under the one that replaced it")
    assert.match(await text("[data-memory-entry='memory:m4']"), /screenshots .*for you in mako · confirmed 5 hours ago/, "confirmed again since it was saved")
    assert.match(await text("[data-memory-kind=rules][data-memory-group='folder:/Users/you/api']"), /Rules for api Migrations go in their own pull request/)
    assert.match(await text("[data-memory-kind=lessons][data-memory-group='folder:/Users/you/api']"), /test database Start it with npm run db:up/)
    const learned = await evaluate(`[...document.querySelectorAll('[data-memory-entry^="learned:"]')].map(${UNACTIONED})`)
    assert.equal(learned.length, 2, "each lesson the Apex learned on its own")
    assert.match(learned[0], /^Learned The iPad sheet case needs the landscape run too.*RULES\.md · Learned · written \d+ days ago$/)
    assert.match(await text("[data-memory-entry^='apex-fins:']"), /Its Fins' rules Open pull requests as drafts.*FIN-RULES\.md/)
    const overflow = await evaluate("[...document.querySelectorAll('[data-memory-entry]')].filter((row) => [...row.querySelectorAll('.truncate')].some((each) => each.getBoundingClientRect().right > row.getBoundingClientRect().right + 0.5)).length")
    assert.equal(overflow, 0, "no row's words run past its edge")
    await capture(`memory-${theme}.png`)
    assert.match(await text("[data-memory-group=you]"), /All your Threads across projects/)
    assert.doesNotMatch(await text("[data-memory-section]"), /on this Mac|written by|wrote down|shared rule/i)
    assert.match(await text("[data-memory-kind=rules][data-memory-group='folder:/Users/you/mako']"), /This device only.*GitHub project.*Applies to every Thread in this project/)
    await evaluate("document.querySelector('[data-memory-section] summary').click(); true")
    await capture(`sync-${theme}.png`)
    await evaluate("document.querySelector('[data-memory-section] summary').click(); true")
    for (const [name, width] of [["narrow", 720], ["compact", 480], ["small", 390]]) {
      window.setContentSize(width, 860)
      await capture(`${name}-${theme}.png`)
      assert.equal(await evaluate("document.querySelector('[data-memory-section]').scrollWidth > document.querySelector('[data-memory-section]').clientWidth"), false, `no horizontal overflow at ${width}px`)
    }
    await evaluate("document.querySelector('[data-memory-kind=rules][data-memory-group^=\"apex:\"]').scrollIntoView({ block: 'center' }); true")
    await capture(`apex-small-${theme}.png`)
    window.setContentSize(1440, 960)

    // Edit opens the lesson in place.
    await evaluate("document.querySelector('[data-memory-entry=\"memory:m1\"] [data-memory-edit]').focus(); true")
    await capture(`memory-${theme}-row-actions.png`)
    await evaluate("document.querySelector('[data-memory-entry=\"memory:m1\"] [data-memory-edit]').click(); true")
    await until("Boolean(document.querySelector('[data-memory-entry=\"memory:m1\"] [data-memory-text]'))", "the lesson's editor")
    await capture(`memory-${theme}-editing.png`)
    if (theme === "dark") {
      await evaluate(`(() => {
        const field = document.querySelector('[data-memory-entry="memory:m1"] [data-memory-text]')
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        set.call(field, 'Run npm run test:phone and the iPad case before a PR that touches the web client.')
        field.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await evaluate("document.querySelector('[data-memory-entry=\"memory:m1\"] [data-memory-save]').click(); true")
      await until("!document.querySelector('[data-memory-text]') && document.querySelector('[data-memory-entry=\"memory:m1\"]').innerText.includes('and the iPad case')", "the edit, saved and shown")
      assert.match(await text("[data-memory-entry='memory:m1']"), /confirmed a moment ago/, "an edit is the person confirming it")

      // Forget, then Undo: gone from the list, then back as it was.
      await evaluate("document.querySelector('[data-memory-entry=\"memory:m2\"] [data-memory-forget]').click(); true")
      await until("!document.querySelector('[data-memory-entry=\"memory:m2\"]')", "the lesson forgotten")
      await until("[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => toast.innerText.includes('Forgot “reports”'))", "the toast with Undo")
      await capture(`memory-${theme}-forgot.png`)
      await evaluate("[...document.querySelectorAll('[data-sonner-toast] button')].find((button) => button.innerText.trim() === 'Undo').click(); true")
      await until("Boolean(document.querySelector('[data-memory-entry=\"memory:m2\"]'))", "the lesson put back")

      // Searching narrows the list to what matches, across every group.
      await evaluate(`(() => {
        const field = document.querySelector('[data-memory-section] input[aria-label="Search what agents remember"]')
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        set.call(field, 'npm run')
        field.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await until("document.querySelectorAll('[data-memory-entry]').length === 4", "what mentions npm run")
      await capture(`memory-${theme}-search.png`)
      await evaluate(`(() => {
        const field = document.querySelector('[data-memory-section] input[aria-label="Search what agents remember"]')
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        set.call(field, '')
        field.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await until("Boolean(document.querySelector('[data-setting-row=your-rules]'))", "the personal rule after clearing search")
      await evaluate("window.mako.saveRuleLayer('you', '', {})")
      await until("document.querySelector('[data-setting-row=your-rules] [data-memory-edit]')?.innerText === 'Write'", "an empty personal rule offers Write")
      await evaluate("document.querySelector('[data-memory-section]').scrollIntoView(); true")
      await capture("empty-rule.png")
      const longRule = ["Before review", "Run the relevant tests.", "List any checks you skipped.", "Attach screenshots for changes to the desk.", "Wait for approval before merging."].join("\n")
      await evaluate(`window.mako.saveRuleLayer("you", ${JSON.stringify(longRule)}, {})`)
      const expand = "document.querySelector('[data-setting-row=your-rules] button[aria-expanded]')"
      await until(`${expand}?.getAttribute("aria-expanded") === "false"`, "a long rule starts folded")
      await evaluate(`${expand}.click(); true`)
      await until(`${expand}?.getAttribute("aria-expanded") === "true"`, "a long rule expands without editing")
      await capture("long-rule.png")
      await evaluate("import('/src/state/preference.ts').then(({ preferenceScope }) => { preferenceScope.set({ localScope: 'local', generation: preferenceScope.get().generation + 1 }); return true })")
      await until("document.querySelector('[data-memory-section] summary')?.innerText.includes('This device only')", "a signed-out profile has separate local rules")
      await capture("local.png")
      // Forget one thing the Apex learned: RULES.md keeps the rest.
      await evaluate("document.querySelector('[data-memory-entry=\"learned:1ead1ead-0000-4000-8000-000000001ead:0\"] [data-memory-forget]').click(); true")
      await until("document.querySelectorAll('[data-memory-entry^=\"learned:\"]').length === 1", "one Learned lesson left")
      assert.match(await text("[data-memory-entry^='learned:']"), /Ask before bumping/, "the other lesson stays")
      assert.match(await text("[data-memory-entry^='apex:']"), /Never merge without my word/, "and the Apex's rules above it")

    }

    // The person's own instruction files: off until turned on; on, the account keeps them for cloud Threads; off, removed.
    await until("Boolean(document.querySelector('[data-global-instructions]'))", "the instruction files row")
    const toggle = "document.querySelector('[data-global-instructions] [role=switch], [data-global-instructions] button')"
    await evaluate(`${toggle}.click(); true`)
    await until("document.querySelector('[data-global-instructions]')?.getAttribute('data-global-instructions') === 'allowed'", "turned on")
    assert.match(await text("[data-global-instructions]"), /Your account keeps 2 files for Threads started in the cloud\./, "on, the account's copy is said")
    await evaluate("document.querySelector('[data-global-instructions]').scrollIntoView({ block: 'center' }); true")
    await capture(`memory-${theme}-instruction-files.png`)
    await evaluate(`${toggle}.click(); true`)
    await until("document.querySelector('[data-global-instructions]')?.getAttribute('data-global-instructions') === 'declined'", "turned off")
    assert.doesNotMatch(await text("[data-global-instructions]"), /Your account keeps/, "off, the account keeps none")
  }
  app.exit(0)
}
