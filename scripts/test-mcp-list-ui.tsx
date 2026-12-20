// What Settings › Integrations › MCP servers draws of Mako's own list, through the production component: each server
// with its switch, a secret not yet given as a password field, a saved one as "Saved" with no value anywhere.
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { MakoServers } from "../src/components/settings/mcp-list"
import { TooltipProvider } from "../src/components/ui/tooltip"
import type { McpServerRecord } from "../src/lib/types"

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim()
const listed = (name: string, rest: Partial<McpServerRecord>): McpServerRecord => ({
  id: name, name, transport: "http", url: `https://${name}.example.com/mcp`, envNames: [], headerNames: [], portable: true,
  origins: [{ provider: "mako", account: "mako", scope: "user", provenance: "~/.mako/mcp-servers.json" }], ...rest,
})

const empty = renderToStaticMarkup(<TooltipProvider><MakoServers servers={[]} busy={false} /></TooltipProvider>)
assert.match(text(empty), /Every harness Add server A server added here reaches every agent Mako starts/)

const html = renderToStaticMarkup(<TooltipProvider><MakoServers busy={false} servers={[
  listed("linear", { headerNames: ["Authorization"], missing: ["Authorization"], origins: [{ provider: "mako", account: "mako", scope: "user", provenance: "~/.mako/mcp-servers.json", everyDevice: true }] }),
  listed("files", { transport: "stdio", url: undefined, command: "npx", args: ["-y", "@scope/files"], envNames: ["FILES_TOKEN"], origins: [{ provider: "mako", account: "mako", scope: "user", provenance: "x", enabled: false, shared: true }] }),
  listed("repo-tool", { transport: "stdio", url: undefined, command: "node", args: ["tool.mjs"], origins: [{ provider: "mako", account: "mako", scope: "user", provenance: "x", shared: false }] }),
]} /></TooltipProvider>)
assert.match(html, /type="password"[^>]*aria-label="Authorization for linear"/, "a secret not given yet is a password field")
assert.match(text(html), /files npx -y @scope\/files FILES_TOKEN Saved Replace/, "a saved secret says so, and nothing of its value")
assert.match(html, /aria-label="Turn on files"[^>]*aria-checked="false"|aria-checked="false"[^>]*aria-label="Turn on files"/, "a server switched off says so")
assert.match(html, /aria-label="Remove linear from every device"/, "a server the account shares says its removal reaches every device")
assert.match(html, /aria-label="Remove files"/, "a server kept on this device alone is removed here")
assert.match(html, /aria-label="One copy of files for every Thread"[^>]*aria-checked="true"|aria-checked="true"[^>]*aria-label="One copy of files for every Thread"/, "a shared server's switch is on")
assert.match(text(html), /repo-tool node tool\.mjs .*One copy for every Thread Each agent session starts its own\./, "one that isn't says each session starts its own")
assert.ok(!html.includes("One copy of linear"), "a server Mako doesn't start has no such switch")
console.log("Mako's servers: each with its switch; a stdio server's one copy for every Thread; a secret not given is a password field, a saved one says Saved; an account server is removed from every device")
