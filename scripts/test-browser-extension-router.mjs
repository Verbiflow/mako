import assert from "node:assert/strict"
import { build } from "esbuild"
const built = await build({
  entryPoints: ["browser-extension/router.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
})
const { ExtensionRouter } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`
)
const messages = []
const attached = new Set()
const created = []
const createdWindows = []
const sent = []
const targets = [
  {
    id: "page",
    tabId: 1,
    type: "page",
    title: "Fixture",
    url: "about:blank",
    attached: false,
  },
]
const api = {
  debugger: {
    getTargets: async () => targets,
    attach: async ({ targetId }) => {
      attached.add(targetId)
    },
    detach: async ({ targetId }) => {
      attached.delete(targetId)
    },
    sendCommand: async (target, method, params) => {
      sent.push({ target, method, params })
      return { proof: "fixture" }
    },
  },
  tabs: {
    create: async (options) => {
      created.push(options)
      targets.push({
        id: "new-page",
        tabId: 2,
        type: "page",
        title: "",
        url: options.url,
        attached: false,
      })
      return { id: 2 }
    },
    remove: async (tabId) => {
      const index = targets.findIndex((target) => target.tabId === tabId)
      if (index >= 0) targets.splice(index, 1)
    },
    update: async () => ({}),
  },
  windows: {
    create: async (options) => {
      createdWindows.push(options)
      const tab = {
        id: 3,
        windowId: 30,
        active: !options.focused,
        index: 0,
        pinned: false,
        highlighted: false,
        incognito: false,
      }
      targets.push({
        id: "window-page",
        tabId: tab.id,
        type: "page",
        title: "",
        url: options.url,
        attached: false,
      })
      return { id: 30, focused: options.focused, tabs: [tab] }
    },
  },
}
const router = new ExtensionRouter(api, (message) => messages.push(message))
const request = async (client, method, params = {}, sessionId) => {
  await router.request(client, {
    id: messages.length + 1,
    method,
    params,
    sessionId,
  })
  return messages.at(-1)
}
try {
  const unsupported = await request("a", "Browser.getVersion")
  assert.equal(unsupported.kind, "error")
  assert.match(unsupported.message, /does not expose/)
  const first = await request("a", "Target.attachToTarget", {
    targetId: "page",
  })
  assert.equal(first.kind, "response")
  const session = first.result.sessionId
  assert.equal(
    (await request("b", "Target.attachToTarget", { targetId: "page" })).kind,
    "error"
  )
  assert.equal(
    (await request("b", "Runtime.evaluate", {}, session)).kind,
    "error"
  )
  assert.deepEqual(sent, [])
  await request("a", "Runtime.evaluate", { expression: "1" }, session)
  assert.deepEqual(sent[0].target, { targetId: "page" })
  router.event({ tabId: 1 }, "Page.loadEventFired", { timestamp: 1 })
  assert.equal(messages.at(-1).client, "a")
  assert.equal(messages.at(-1).sessionId, session)
  // A command the host got no answer for: asked once why, the router says how long ago the tab last sent anything,
  // whether this worker started since, and whether the tab is still there, and says it once in its own log.
  let tabThere = true
  api.tabs.get = async (tabId) => {
    if (!tabThere) throw new Error(`No tab with id: ${tabId}`)
    return { id: tabId }
  }
  const warned = []
  const warn = console.warn
  console.warn = (...args) => warned.push(args)
  try {
    const stalled = await request("a", "Mako.stallDiagnosis", { sentAt: Date.now(), method: "Page.navigate" }, session)
    assert.equal(stalled.kind, "response")
    assert.equal(stalled.result.restarted, false)
    assert.ok(stalled.result.lastEventMsAgo >= 0 && stalled.result.lastEventMsAgo < 1000, JSON.stringify(stalled.result))
    assert.equal(stalled.result.tabExists, true)
    tabThere = false
    const gone = await request("a", "Mako.stallDiagnosis", { sentAt: 0, method: "Page.navigate" }, session)
    assert.equal(gone.result.tabExists, false)
    assert.equal(gone.result.restarted, true, "a worker started after the command was sent has lost it")
    assert.equal(warned.length, 2)
    assert.match(warned[0][0], /Page\.navigate got no answer/)
    assert.equal(sent.length, 1, "the diagnosis is the extension's own; nothing is sent to the debugger")
  } finally {
    console.warn = warn
  }
  await router.disconnect("a")
  assert.equal(attached.size, 0)
  assert.equal(
    (await request("a", "Runtime.evaluate", {}, session)).kind,
    "error"
  )
  const opened = await request("b", "Target.createTarget", {
    url: "about:blank",
  })
  assert.equal(opened.kind, "response")
  assert.equal(created[0].active, false)
  assert.equal(
    (await request("a", "Target.attachToTarget", { targetId: "new-page" }))
      .kind,
    "error"
  )
  assert.equal(
    (await request("a", "Target.closeTarget", { targetId: "new-page" })).kind,
    "error"
  )
  const attachedNew = await request("b", "Target.attachToTarget", {
    targetId: "new-page",
  })
  assert.equal(attachedNew.kind, "response")
  // target_closed can mean restricted extension content, not a closed tab.
  router.detached({ targetId: "new-page" }, "target_closed")
  assert.equal(messages.at(-1).params.reason, "target_closed")
  assert.equal((await request("a", "Target.closeTarget", { targetId: "new-page" })).kind, "error")
  assert.equal((await request("b", "Target.closeTarget", { targetId: "new-page" })).kind, "response")
  router.removed(2)
  await request("b", "Target.createTarget", { url: "about:blank" })
  const replacement = await request("b", "Target.attachToTarget", { targetId: "new-page" })
  await request("b", "Target.detachFromTarget", {
    sessionId: replacement.result.sessionId,
  })
  await request("b", "Target.closeTarget", { targetId: "new-page" })
  assert.equal(targets.length, 1)
  const openedWindow = await request("window-owner", "Target.createTarget", {
    url: "about:blank",
    newWindow: true,
    background: true,
  })
  assert.equal(openedWindow.kind, "response")
  assert.equal(createdWindows[0].focused, false)
  await router.disconnect("window-owner")
  assert.equal(
    targets.some((target) => target.id === "window-page"),
    false,
    "an unattached temporary window closes when its client disappears"
  )
  // A task may claim an existing page and then open a child through that page.
  await request("claim-owner", "Target.attachToTarget", { targetId: "page" })
  targets.push({ id: "claimed-child", tabId: 40, type: "page", title: "Child", url: "about:blank" })
  await router.child({ id: 40, openerTabId: 1 })
  await router.child({ id: 40, openerTabId: 1 })
  assert.equal(messages.filter(m => m.kind === "event" && m.method === "Target.targetCreated" && m.params.targetInfo.targetId === "claimed-child").length, 1)
  assert.equal((await request("foreign", "Target.attachToTarget", {targetId: "claimed-child"})).kind, "error")
  await router.disconnect("claim-owner")
  assert.ok(targets.some(t => t.id === "page"), "Claimed parent belongs to the user")
  assert.ok(!targets.some(t => t.id === "claimed-child"), "Child belongs to the task")
  let releaseAttach
  let beganAttach
  const began = new Promise((resolve) => {
    beganAttach = resolve
  })
  api.debugger.attach = async ({ targetId }) => {
    beganAttach()
    await new Promise((resolve) => {
      releaseAttach = resolve
    })
    attached.add(targetId)
  }
  const racing = request("c", "Target.attachToTarget", { targetId: "page" })
  await began
  await router.disconnect("c")
  releaseAttach()
  assert.equal((await racing).kind, "error")
  assert.equal(attached.size, 0)
  console.log(
    "Browser extension router: exact ownership, stale sessions, routed events, background tab/window creation, orphan cleanup, foreign close rejection and disconnect during attachment passed"
  )
} finally {
  await router.close()
}

// Modal handlers hold debugger acknowledgements; visual feedback must follow dispatch.
{
  const messages = [], dispatches = [], feedback = []
  let acknowledge
  const modalRouter = new ExtensionRouter({
    ...api,
    debugger: {
      ...api.debugger,
      attach: async () => {},
      detach: async () => {},
      sendCommand: (target, method, params) => {
        dispatches.push({ target, method, params })
        return new Promise((resolve) => { acknowledge = resolve })
      },
    },
  }, (message) => messages.push(message), {
    tasks: { track: async () => {}, release: async () => {} },
    cursor: { action: (...args) => feedback.push(args), clear: async () => {} },
    downloads: { release() {} },
    settled() {},
  })
  try {
    await modalRouter.request("modal", { id: 1, method: "Target.attachToTarget", params: { targetId: "page" } })
    const sessionId = messages.at(-1).result.sessionId
    const params = { type: "mouseReleased", x: 12, y: 34, buttons: 0 }
    const pending = modalRouter.request("modal", { id: 2, method: "Input.dispatchMouseEvent", params, sessionId })
    assert.equal(dispatches.length, 1)
    assert.deepEqual(feedback, [["page", 1, "Input.dispatchMouseEvent", params]], "Feedback must arrive before the held debugger acknowledgement")
    assert.equal(messages.some((message) => message.id === 2), false)
    acknowledge({})
    await pending
    assert.equal(messages.at(-1).kind, "response")
    assert.equal(dispatches.length, 1, "Acknowledgement cannot cause another input dispatch")
    assert.equal(feedback.length, 1, "Acknowledgement cannot replay feedback")
  } finally { await modalRouter.close() }
  console.log("Browser extension router: feedback precedes held input acknowledgement without replay")
}
