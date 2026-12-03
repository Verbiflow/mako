import assert from "node:assert/strict"
import { identifyTool } from "@mako/sessions/tool-identity"
import { callCaptions } from "../src/lib/action-captions.ts"

// A settled js call's row says the captions its program wrote, in order, from its own source.
const js = identifyTool({ harness: "claude", name: "mcp__mako-computer__js" })
const code = [
  `await tab.locator({role:'button',name:'Billing'}).click({ say: 'Open the billing page' })`,
  `await tab.setValue(ref, "Ada", {say:"Fill in the name"})`,
  "await tab.navigate(url, { say: `Go to ${url}` })",
  "await tab.pressKey('Enter', { ref, say: `Submit the form` })",
  `await tab.click(ref, { say: "Say \\"yes\\"" })`,
].join("\n")
assert.deepEqual(callCaptions({ tool: js, arguments: { code } }), ["Open the billing page", "Fill in the name", "Submit the form", 'Say "yes"'], "a caption built at run time isn't the source's to say")
assert.deepEqual(callCaptions({ tool: identifyTool({ harness: "claude", name: "Bash" }), arguments: { code } }), [], "only Mako's js calls")
assert.deepEqual(callCaptions({ tool: js, arguments: { code: "await tab.observe()" } }), [])
console.log("Action captions: a settled js row reads its program's say lines in order, plain literals only")
