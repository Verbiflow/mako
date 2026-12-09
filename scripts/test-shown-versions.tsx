import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { Entry } from "@mako/sessions/entries"
import { entriesToMessages } from "../src/lib/entry-messages"
import { toExchanges } from "../src/lib/exchanges"
import { foldTools } from "../src/lib/tools"
import { shownVersions, versionOf } from "../src/lib/shown-versions"
import { ShownVersion } from "../src/components/transcript/shown-version"
import { ShownVersionsContext } from "../src/components/transcript/shown-versions-context"

/**
 * What `show` showed under one name, three times, as the transcript reads it (`shownVersions`, `ShownVersion`): each
 * card says its name and version, the earlier ones say the newest is newer and jump to the turn that showed it, the
 * newest links nothing. A harness that kept no version counts by place.
 */
let clock = Date.parse("2026-11-20T10:00:00.000Z")
const at = (seconds: number) => (clock += seconds * 1000)
const project = "/Users/you/ledgerline"
const named = (id: string, name: string, version: number | undefined, path: string): Entry => ({
  type: "tool", id, name: "mcp__mako__show", status: "completed", at: at(1), endedAt: at(1),
  input: JSON.stringify({ name, files: [{ path, caption: name }] }),
  output: `Shown to the person in your reply as ${name}${version === undefined ? "" : ` v${version}`}: ${path.split("/").at(-1)}.`,
  details: [{ type: "media", via: "show", name, ...version !== undefined && { version }, files: [{ path, caption: name }] }],
})
const ask = (id: string, text: string): Entry => ({ type: "user", id, text, at: at(30) })
const say = (id: string, text: string): Entry => ({ type: "text", id, text, at: at(2), model: "claude-opus-5-5" })
const turnsOf = (versions: readonly (number | undefined)[]) =>
  toExchanges(foldTools(entriesToMessages(versions.flatMap((version, index) => [
    ask(`p-${index}`, `Show the report, take ${index + 1}.`),
    named(`show-${index + 1}`, "Signups report", version, `${project}/reports/signups-${index + 1}.html`),
    say(`t-${index}`, `Take ${index + 1}.`),
  ]), { kind: "saved", provider: "claude", path: "/fixture/shown-versions.jsonl" }).messages))

const exchanges = turnsOf([1, 2, 3])
assert.equal(exchanges.length, 3)
const versions = shownVersions(exchanges)
assert.deepEqual(versions.get("Signups report")?.map((show) => [show.call, show.version]), [["show-1", 1], ["show-2", 2], ["show-3", 3]], "each show of the name, oldest first, at the version the host stated")
assert.deepEqual(["show-1", "show-2", "show-3"].map((call) => versionOf(versions, "Signups report", call)?.newer?.version), [3, 3, undefined], "the earlier versions name the newest; the newest names nothing")
assert.equal(versionOf(versions, "Signups report", "show-1")?.newer?.exchangeId, exchanges[2]!.id, "and the newest's link goes to the turn that showed it")
assert.equal(versionOf(versions, "Another name", "show-1"), undefined, "a name never shown has no version")
assert.deepEqual(shownVersions(turnsOf([undefined, undefined])).get("Signups report")?.map((show) => show.version), [1, 2], "with no stated version, a show counts by its place among the name's")

// Drawn: each card's words, and the earlier ones' link to the newest.
const card = (call: string) =>
  renderToStaticMarkup(
    <ShownVersionsContext value={{ versions, jump: () => undefined }}>
      <ShownVersion name="Signups report" call={call} />
    </ShownVersionsContext>
  )
const lines = ["show-1", "show-2", "show-3"].map(card)
assert.deepEqual(lines.map((line) => /data-shown-version="([^"]+)"/.exec(line)?.[1]), ["Signups report@1", "Signups report@2", "Signups report@3"])
assert.deepEqual(lines.map((line) => /data-shown-newer="\d+"[^>]*>[^]*?<span class="tabular">([^<]+)<\/span>/.exec(line)?.[1] ?? null), ["v3 is newer", "v3 is newer", null], "the earlier versions link the newest; the newest links nothing")
assert.match(lines[0]!.replace(/<[^>]+>/g, ""), /^Signups report· v1/)

console.log("Shown versions: each card says its name and version, the earlier ones link the newest's turn, a show with no version counts by place")
