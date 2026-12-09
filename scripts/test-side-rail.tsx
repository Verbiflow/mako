import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { SideRail } from "../src/components/stage/side-rail"
import { TabReading } from "../src/components/stage/side-tab"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { registerSurface, useSurfaces } from "../src/extend/surfaces"
import { changesReading, controlReading, tabAfter, tabName } from "../src/lib/side-tab-words"
import { agentsRowWords } from "../src/state/agents-offered"

/**
 * The right rail's bar (`SideRail`, `SideTab`, `side-tab-words.ts`): a tab a surface, in the surfaces' order, one not
 * offered left out unless it's the one open; only the open tab says its name; each reading's words go in its tab's
 * accessible name and its count after the icon; arrows walk the tabs, wrapping, and Home and End go to the ends.
 */

// What the readings say.
assert.deepEqual(changesReading(0), undefined, "nothing changed: no reading on Changes")
assert.deepEqual(changesReading(1), { words: "1 file changed", count: "1" })
assert.deepEqual(changesReading(14), { words: "14 files changed", count: "14" })
assert.deepEqual(controlReading(false), undefined)
assert.deepEqual(controlReading(true), { words: "Live", live: true }, "a live control is a dot, said Live")
assert.deepEqual(agentsRowWords({ needs: 2, chip: "2 need you · 5 working", running: 0 }), { words: "2 need you", count: "2", attention: true }, "who needs the person, in the attention hue")
assert.deepEqual(agentsRowWords({ needs: 1, chip: "", running: 0 }), { words: "1 needs you", count: "1", attention: true })
assert.deepEqual(agentsRowWords({ needs: 0, chip: "5 working", running: 0 }), { words: "5 working" }, "otherwise how the Fins stand, with no count")
assert.deepEqual(agentsRowWords({ needs: 0, chip: "", running: 3 }), { words: "3 running", count: "3" }, "a Session's own helpers at work, counted")
assert.deepEqual(agentsRowWords({ needs: 0, chip: "", running: 0 }), undefined, "nobody to show: no reading")
assert.equal(tabName("Overview", "2 need you"), "Overview, 2 need you", "the count's words in the tab's name")
assert.equal(tabName("Files", undefined), "Files")

// Arrows along the five tabs.
assert.equal(tabAfter("ArrowRight", 0, 5), 1)
assert.equal(tabAfter("ArrowRight", 4, 5), 0, "→ past the last wraps to the first")
assert.equal(tabAfter("ArrowLeft", 0, 5), 4, "← past the first wraps to the last")
assert.equal(tabAfter("ArrowLeft", 3, 5), 2)
assert.equal(tabAfter("Home", 3, 5), 0)
assert.equal(tabAfter("End", 1, 5), 4)
assert.equal(tabAfter("Enter", 1, 5), undefined, "any other key moves nothing")

// The bar, from the surfaces registered: their order whatever order they came in, Agents offered by its hook, Setup
// offered only while open, the open tab named and selected.
const Icon = () => <svg />
const Panel = () => null
const NeedYou = () => <TabReading words="2 need you" count="2" attention />
let setupOffered = false
for (const surface of [
  { id: "setup", label: "Setup", order: 6, useOffered: () => setupOffered },
  { id: "agents", label: "Agents", order: 4, useLabel: () => "Overview", useOffered: () => true, reading: NeedYou },
  { id: "changes", label: "Changes", order: 0 },
  { id: "control", label: "Control", order: 3 },
  { id: "files", label: "Files", order: 1 },
])
  registerSurface({ ...surface, icon: Icon, render: Panel })

function Bar({ open }: { open: string }) {
  return <SideRail surfaces={useSurfaces()} activeId={open} />
}
const bar = (open: string) => renderToStaticMarkup(<TooltipProvider><Bar open={open} /></TooltipProvider>)
const ids = (html: string) => [...html.matchAll(/data-surface-id="([^"]+)"/g)].map((match) => match[1])
const attribute = (html: string, id: string, name: string) => new RegExp(`<button[^>]*data-surface-id="${id}"[^>]*>`).exec(html)?.[0].match(new RegExp(`${name}="([^"]*)"`))?.[1]

const changes = bar("changes")
assert.deepEqual(ids(changes), ["changes", "files", "control", "agents"], "the surfaces in their order; Setup not offered")
assert.equal(attribute(changes, "changes", "aria-selected"), "true")
assert.equal(attribute(changes, "files", "aria-selected"), "false")
assert.deepEqual([...changes.matchAll(/data-tab-name="[^"]*">([^<]*)</g)].map((match) => match[1]), ["Changes"], "only the open tab says its name")
assert.equal(attribute(changes, "agents", "aria-label"), "Overview", "Agents named by its hook")
assert.match(changes, /data-surface-id="agents"[^>]*>.*?<span data-tab-reading="count"[^>]*>2<\/span>/, "its count after its icon")
assert.match(changes, /role="tablist" aria-label="Right rail" aria-orientation="horizontal"/)
assert.deepEqual(ids(bar("setup")), ["changes", "files", "control", "agents", "setup"], "the open surface keeps its row though not offered")
setupOffered = true
assert.deepEqual(ids(bar("changes")), ["changes", "files", "control", "agents", "setup"], "offered, Setup has its row")

console.log("Side rail: readings' words and counts, arrows wrapping, the surfaces in order, offered or open, the open tab named")
