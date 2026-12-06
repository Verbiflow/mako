import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

if (process.versions.electron) {
  void review().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-provider-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      watch: { ignored: ["**"] },
    },
  })
  await server.listen()
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "mako-provider-ui",
      main: fileURLToPath(import.meta.url),
    })
  )
  const env = {
    ...process.env,
    MAKO_PROVIDER_TEST_ROOT: root,
    MAKO_PROVIDER_TEST_URL: server.resolvedUrls.local[0],
  }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], {
      stdio: "inherit",
      env,
    })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function review() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_PROVIDER_TEST_ROOT
  await mkdir(join(root, "profile"))
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({
    width: 1200,
    height: 840,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  const page = window.webContents
  page.debugger.attach("1.3")
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const fixture = (code) =>
    evaluate(`import('/src/dev/provider-check.tsx').then(f => { ${code} })`)
  const screenshot = async (name) => {
    await evaluate(
      "document.fonts.ready.then(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))).then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))).then(() => true)"
    )
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  // A row opens by unfolding beneath its header: what's in it is clicked once it has settled.
  const settled = () => evaluate("Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)")
  const until = async (code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await screenshot("failure.png")
        throw new Error(`Timed out: ${code}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  }
  const click = async (text) => {
    const point = await evaluate(
      `(() => { const buttons = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width && b.textContent.trim() === ${JSON.stringify(text)}); const button = buttons.at(-1); if (!button) throw new Error('Missing button: ' + ${JSON.stringify(text)}); const r = button.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`
    )
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      ...point,
    })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      ...point,
    })
  }
  const watchdog = setTimeout(() => app.exit(1), 120_000)
  await navigate(window, 
    `${process.env.MAKO_PROVIDER_TEST_URL}scripts/provider-review.html`
  )
  await until("document.body.textContent.includes('2.0.1')")
  assert.equal(
    await evaluate("document.querySelectorAll('[role=list][aria-label=\"Agent connections\"]').length"),
    1
  )
  assert.equal(
    await evaluate("document.body.textContent.includes('Runtime versions')"),
    false
  )
  window.showInactive()
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(await evaluate("document.body.textContent.includes('1.18.31')"), false)
  assert.equal(await evaluate("document.body.textContent.includes('supports OpenCode v2 only')"), false)
  await screenshot("agents-dark.png")
  await fixture("f.theme('light')")
  await screenshot("agents-light.png")
  await fixture("f.theme('dark')")
  await evaluate(
    `document.querySelector('[aria-label="Manage Cursor"]').click()`
  )
  await settled()
  await click("Paste API key")
  await until("document.activeElement?.type === 'password'")
  await page.debugger.sendCommand("Input.insertText", { text: "fixture-key" })
  await click("Save")
  await until("document.body.textContent.includes('This key was refused')")
  assert.equal(
    await evaluate("document.querySelector('input[type=password]').value"),
    "fixture-key"
  )
  await evaluate(
    "document.querySelector('[role=alert]').scrollIntoView({block:'center'})"
  )
  await screenshot("agents-auth-error.png")
  await click("Cancel")
  await click("Close")
  await evaluate(
    `document.querySelector('[aria-label="Manage OpenCode"]').click()`
  )
  // The row opens beneath its own header: the logins first, nothing of the installation's paths.
  await until("document.querySelector('#provider-opencode-accounts')?.textContent.includes('opencode auth login')")
  assert.equal(await evaluate("document.querySelector('#provider-opencode-accounts').textContent.includes('/Users/developer/.opencode/bin/opencode')"), false, "a path is a detail")
  assert.equal(
    await evaluate("document.querySelectorAll('[role=list][aria-label=\"Agent connections\"]').length"),
    1
  )
  await evaluate(
    "document.querySelector('#provider-opencode-accounts').scrollIntoView({block:'center'})"
  )
  assert.equal(await evaluate("document.body.textContent.includes('Other installations')"), false)
  await screenshot("agents-opencode-credentials.png")
  await evaluate(
    "document.querySelector('[aria-label=\"Update OpenCode\"]').scrollIntoView({block:'center'})"
  )
  // The update nearest OpenCode must dispatch its installation key only.
  const updatePoint = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="Update OpenCode"]');
    const r = button.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`)
  for (const type of ["mousePressed", "mouseReleased"])
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type,
      button: "left",
      clickCount: 1,
      ...updatePoint,
    })
  await until("document.body.textContent.includes('Download interrupted')")
  assert.deepEqual(await fixture("return f.calls"), ["sign-in-key", "opencode"])
  assert.equal(
    await evaluate("document.body.textContent.includes('2.0.1')"),
    true
  )
  await screenshot("agents-update-error.png")
  await evaluate(
    "document.querySelector('[role=list]').parentElement.style.width='480px'"
  )
  await screenshot("agents-narrow.png")
  assert.equal(
    await evaluate(
      "(() => {const t=document.querySelector('[role=list]');return t.scrollWidth <= t.clientWidth+1})()"
    ),
    true
  )
  await evaluate(`document.querySelector('[role="listitem"][aria-label="Grok"]').scrollIntoView({block:'center'})`)
  await click("Sign in")
  await until("document.body.textContent.includes('Complete sign-in in your browser')")
  await until("document.body.textContent.includes('using Grok’s CLI login')")
  assert.equal(await evaluate(`document.querySelector('#provider-grok-accounts').textContent.includes('Paste API key')`), false)
  assert.equal(await evaluate(`document.querySelector('#provider-grok-accounts').textContent.includes('system key store is unavailable')`), false)
  assert.deepEqual(await fixture("return f.calls"), ["sign-in-key", "opencode", "sign-in-browser"])
  await screenshot("agents-grok-connected.png")

  // A missing CLI installs from its row: the version Mako tested and the exact command are shown before it runs.
  const devinRow = `document.querySelector('[role="listitem"][aria-label="Devin"]')`
  await evaluate(`${devinRow}.scrollIntoView({block:'center'})`)
  const devinText = () => evaluate(`${devinRow}.innerText.replace(/\\s+/g, ' ')`)
  assert.ok((await devinText()).includes("Not installed"), await devinText())
  assert.equal((await devinText()).includes("Sign in"), false, "signing in waits until it's installed")
  assert.ok((await devinText()).includes("Installs 3000.14.30821, the version Mako is tested with"), await devinText())
  assert.ok((await devinText()).includes("curl -fsSL https://static.devin.ai/cli/3000.14.30821/setup.sh | bash"), await devinText())
  await screenshot("agents-install.png")
  // The first try fails: the row says why and offers Retry, and shows the install working from the click.
  await fixture("f.installFailsOnce()")
  await click("Install")
  await until(`document.querySelector('[aria-label="Devin installation"][aria-busy="true"]') !== null`)
  await screenshot("agents-installing.png")
  await until(`${devinRow}.textContent.includes("The install didn't finish: The download didn't get through. Check the connection.")`)
  assert.equal(await evaluate(`[...${devinRow}.querySelectorAll('button')].some(b => b.textContent.trim() === 'Retry')`), true)
  await screenshot("agents-install-failed.png")
  await click("Retry")
  await until(`${devinRow}.textContent.includes('3000.14.30821') && ${devinRow}.textContent.includes('Installed')`)
  assert.equal(await evaluate(`${devinRow}.textContent.includes("The install didn't finish")`), false)
  // Installed, the row opens on its sign-in.
  await until(`document.querySelector('#provider-devin-accounts')?.textContent.includes('No Devin account yet.')`)
  assert.equal(await evaluate(`[...document.querySelectorAll('#provider-devin-accounts button')].some(b => b.textContent.trim() === 'Sign in')`), true, "sign-in is offered right after the install")
  assert.deepEqual(await fixture("return f.calls"), ["sign-in-key", "opencode", "sign-in-browser", "install:devin", "install:devin"])
  await evaluate(`${devinRow}.scrollIntoView({block:'start'})`)
  await screenshot("agents-installed.png")

  // A version that could not be read says so plainly, and the row that says it reads again.
  const claudeRow = `document.querySelector('[role="listitem"][aria-label="Claude Code"]')`
  await fixture("f.unreadVersion()")
  await evaluate(`${claudeRow}.scrollIntoView({block:'center'})`)
  await until(`${claudeRow}.textContent.includes('Couldn’t read the installed version')`)
  assert.equal(await evaluate(`${claudeRow}.textContent.includes('exited with')`), false, "the executable's words stay in the host log")
  await screenshot("agents-version-unread.png")
  await evaluate(`document.querySelector('[aria-label="Check again Claude Code"]').click()`)
  await until(`${claudeRow}.textContent.includes('Checking…')`)
  await screenshot("agents-version-checking.png")
  await until(`${claudeRow}.textContent.includes('Version 2.1.266')`)
  assert.equal(await evaluate(`${claudeRow}.textContent.includes('Couldn’t read')`), false)
  // Checking again, under Details with the installation's path, reads what the whole row shows, and shows it is working.
  await fixture("f.unreadVersion()")
  await until(`${claudeRow}.textContent.includes('Couldn’t read the installed version')`)
  await evaluate(`document.querySelector('[aria-label="Manage Claude Code"]').click()`)
  await until("Boolean(document.querySelector('#provider-claude-accounts'))")
  assert.equal(await evaluate("document.querySelector('#provider-claude-accounts').innerText.includes('/Users/developer/.local/bin/claude')"), false, "the path waits under Details")
  assert.equal(await evaluate("document.querySelector('#provider-claude-accounts [aria-label=\"Loading usage\"]')"), null, "usage not read yet draws no placeholder")
  await evaluate(`[...document.querySelectorAll('#provider-claude-accounts button')].find(b => b.textContent.trim() === 'Details').click()`)
  await until("document.querySelector('#provider-claude-accounts').innerText.includes('/Users/developer/.local/bin/claude')")
  await evaluate("document.querySelector('#provider-claude-accounts').scrollIntoView({block:'center'})")
  await evaluate(`[...document.querySelectorAll('#provider-claude-accounts button')].find(b => b.textContent.trim() === 'Check sign-in and version again').click()`)
  await until(`document.querySelector('#provider-claude-accounts button[aria-busy="true"]')?.textContent === 'Checking…'`)
  await screenshot("agents-refresh-connection.png")
  await until(`${claudeRow}.textContent.includes('Version 2.1.266') && !document.querySelector('#provider-claude-accounts button[aria-busy="true"]')`)
  assert.deepEqual((await fixture("return f.calls")).slice(-2), ["check:runtimes", "check:runtimes"])
  assert.deepEqual(errors, [])
  clearTimeout(watchdog)
  window.destroy()
  app.exit(0)
}
