import assert from "node:assert/strict"
import { test } from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import { SharedLinks } from "../src/components/share/shared-links"
import { SharePanel } from "../src/components/share/share-panel"
import { ScreenViewLayer } from "../src/components/shell/screen-view"
import { screenViewStore } from "../src/state/screen-view"
import { sharesStore } from "../src/state/thread-shares"

test("a screen opens view-only, with no pointer lock until control is enabled", () => {
  screenViewStore.set({ open: { device: "other", name: "Desktop", source: { kind: "display" } } })
  const html = renderToStaticMarkup(<ScreenViewLayer />)
  assert.ok(html.includes("View only"))
  assert.ok(html.includes("Take control"))
  assert.ok(!html.includes("Lock pointer"))
})

test("a failed audience lookup offers retry instead of creating a link", () => {
  sharesStore.set({ shares: [], listFailure: "Offline" })
  const html = renderToStaticMarkup(<SharePanel conversation="one" />)
  assert.ok(html.includes("Try again"))
  assert.ok(!html.includes("Create link"))
})

test("an unavailable share list never claims that nothing is shared", () => {
  sharesStore.set({ shares: [], listFailure: "Offline" })
  const html = renderToStaticMarkup(<SharedLinks />)
  assert.ok(html.includes("Try again"))
  assert.ok(!html.includes("Nothing is shared"))
})
