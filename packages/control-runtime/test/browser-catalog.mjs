// Run alone so an earlier browser test cannot have populated the session worker's catalog.
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createControlSession } from "@mako/control-runtime/session"

// Reading the lazy schema's innerType would itself build the catalog. Inspect Zod's cache instead.
const { BrowserCommandSchema, browserCommandCatalog } = await import("../dist/contracts/browser-control.js")
assert.equal(BrowserCommandSchema.def._cachedInner, undefined, "session import leaves the catalog cold")
const artifacts = await mkdtemp(join(tmpdir(), "mako-catalog-"))
const session = createControlSession(undefined, "constant", undefined, { artifacts, previewEnvironment: {} })
try {
  const output = await session.execute({ source: "return 42" }, AbortSignal.timeout(5000))
  assert.deepEqual(output, [{ type: "text", text: "42" }])
  assert.equal(BrowserCommandSchema.def._cachedInner, undefined, "constant programs need no browser commands")
} finally {
  await session.close()
  await rm(artifacts, { recursive: true, force: true })
}

assert.deepEqual(BrowserCommandSchema.parse({ action: "status" }), { action: "status" })
const catalog = BrowserCommandSchema.def._cachedInner
assert.ok(catalog, "the first parse builds the catalog")
assert.equal(browserCommandCatalog(), catalog)
const { browserActions } = await import("../dist/browser-tools-runtime.js")
assert.deepEqual(browserActions(), [
  "recording", "status", "connect", "attach", "detach", "tabs", "capabilities", "open", "select",
  "downloadStatus", "children", "retain", "release", "observe", "screenshot", "evaluate", "cdp", "events",
  "navigate", "close", "click", "hover", "drag", "inspect", "scrollIntoView", "scroll", "type", "press",
  "dialog", "download", "pdf", "cookies", "frames", "wait", "history", "selectOption", "upload",
])
assert.ok(BrowserCommandSchema.safeParse({ action: "status" }).success)
assert.equal(browserCommandCatalog(), catalog, "inspection and later parses share the first union")
console.log("Session startup skips the browser catalog and the first parse supplies all 37 actions")
