import assert from "node:assert/strict"
import { test } from "node:test"
import { appBundleOf, bundleNameFromPlist, CARD_GAP, cardPlacement, cardState, nextGrant, settingsWindow } from "../electron/permission-card.ts"
import { privacyPaneUrl } from "@mako/host/control/computer-permissions"

const NONE = { accessibility: false, screenRecording: "denied" } as const
const ACCESSIBILITY = { accessibility: true, screenRecording: "not-determined" } as const
const BOTH = { accessibility: true, screenRecording: "granted" } as const

test("the grants go one at a time, Accessibility first, and nothing is asked once both are on", () => {
  assert.equal(nextGrant(NONE), "accessibility")
  assert.equal(nextGrant(ACCESSIBILITY), "screen-recording")
  assert.equal(nextGrant({ accessibility: false, screenRecording: "granted" }), "accessibility")
  assert.equal(nextGrant(BOTH), undefined)
  assert.equal(privacyPaneUrl("accessibility"), "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
  assert.equal(privacyPaneUrl("screen-recording"), "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
})

test("the card stands beside System Settings, never over its list and never in the middle", () => {
  const screen = { x: 0, y: 25, width: 1512, height: 920 }
  const card = { width: 380, height: 128 }
  const settings = { x: 300, y: 100, width: 715, height: 640 }
  const right = cardPlacement(settings, screen, card)
  assert.deepEqual(right, { x: settings.x + settings.width + CARD_GAP, y: settings.y + 52, side: "left" }, "to its right, the list to the card's left")
  const nearRight = { ...settings, x: 760 }
  const left = cardPlacement(nearRight, screen, card)
  assert.equal(left.side, "right", "no room on the right: to its left")
  assert.equal(left.x + card.width + CARD_GAP, nearRight.x)
  const wide = { x: 200, y: 60, width: 1100, height: 800 }
  const over = cardPlacement(wide, screen, card)
  assert.equal(over.side, "up", "no room on either side: over its sidebar at the bottom")
  assert.equal(over.x, wide.x + CARD_GAP)
  assert.equal(over.y, wide.y + wide.height - card.height - CARD_GAP)
  const high = cardPlacement({ ...settings, y: -400 }, screen, card)
  assert.equal(high.y, screen.y + CARD_GAP, "kept on the screen")
  assert.deepEqual(cardPlacement(undefined, screen, card), { x: screen.width - card.width - CARD_GAP, y: screen.y + CARD_GAP, side: "left" }, "no window yet: the screen's top right")
})

test("the card says what to do in one line, and what changed as each grant lands", () => {
  const drag = cardState({ phase: "drag", step: "accessibility", permissions: NONE, side: "left", appName: "Mako" })
  assert.equal(drag.title, "Drag Mako into the list")
  assert.equal(drag.line, "So agents can click and type in your apps.")
  assert.deepEqual(drag.steps, [
    { step: "accessibility", label: "Accessibility", granted: false },
    { step: "screen-recording", label: "Screen Recording", granted: false },
  ])
  const granted = cardState({ phase: "granted", step: "accessibility", permissions: ACCESSIBILITY, side: "left", appName: "Mako" })
  assert.equal(granted.title, "Accessibility is on")
  assert.equal(granted.line, "Next, the other list.")
  assert.equal(granted.steps[0]?.granted, true)
  const second = cardState({ phase: "drag", step: "screen-recording", permissions: ACCESSIBILITY, side: "left", appName: "Mako Review" })
  assert.equal(second.title, "Drag Mako Review into the list", "the name the list shows")
  assert.equal(second.line, "So agents can see the windows they work in.")
  assert.equal(cardState({ phase: "done", step: "screen-recording", permissions: BOTH, side: "left", appName: "Mako" }).title, "Computer use is ready")
  const reopen = cardState({ phase: "reopen", step: "screen-recording", permissions: ACCESSIBILITY, side: "left", appName: "Mako" })
  assert.equal(reopen.title, "System Settings closed")
  assert.equal(reopen.line, "Screen Recording is still off.", "never a dead end: the card offers to open it again")
})

test("System Settings' main window is found from the window list, past its sheets", () => {
  const listed = JSON.stringify([
    { pid: 7, layer: 0, x: 300, y: 100, width: 715, height: 640 },
    { pid: 7, layer: 0, x: 420, y: 160, width: 260, height: 120 },
    { pid: 7, layer: 25, x: 0, y: 0, width: 2000, height: 1200 },
  ])
  assert.deepEqual(settingsWindow(listed), { x: 300, y: 100, width: 715, height: 640 })
  assert.equal(settingsWindow("[]"), undefined, "closed")
  assert.equal(settingsWindow("execution error"), undefined)
})

test("the app the person drags is the bundle around the running executable", () => {
  assert.equal(appBundleOf("/Applications/Mako.app/Contents/MacOS/Mako"), "/Applications/Mako.app")
  assert.equal(appBundleOf("/Users/someone/mako/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"), "/Users/someone/mako/node_modules/electron/dist/Electron.app")
  assert.equal(appBundleOf("/usr/local/bin/node"), undefined)
})

test("the card names the app as System Settings lists it", () => {
  const plist = (keys: string) => `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>dev.mako.app</string>${keys}</dict></plist>`
  assert.equal(bundleNameFromPlist(plist("<key>CFBundleName</key><string>Mako</string>")), "Mako")
  assert.equal(bundleNameFromPlist(plist("<key>CFBundleDisplayName</key><string>Mako Review</string><key>CFBundleName</key><string>Mako</string>")), "Mako Review")
  assert.equal(bundleNameFromPlist(plist("")), undefined)
})
