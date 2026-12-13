import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { UsageTotals } from "@mako/host/contracts/automations-usage-updates"
import { ShareBar, TypeSplit } from "../src/components/settings/usage-share-bar"

/**
 * Settings › Usage's share bars, as the desk and the phone draw them: a picture of the legend, which says each part's
 * amount and share in words; a cost Mako's split is marked "≈"; a cost no list price splits is its own part; an
 * older host's summary, with no split, draws the tokens alone. Rendered from fixtures, without a host.
 */

const legend = (html: string, bar: string) => {
  const figure = html.split(`data-share-bar="${bar}"`)[1]?.split("</figure>")[0] ?? ""
  return [...figure.matchAll(/data-share-legend="([^"]+)"/g)].map((match) => match[1])
}
const text = (html: string) => html.replace(/<[^>]+>/g, "")

const totals: UsageTotals = {
  cost: 100,
  reportedCost: 60,
  estimatedCost: 40,
  input: 4_000_000,
  cacheRead: 90_000_000,
  cacheWrite: 2_500_000,
  output: 3_000_000,
  messages: 280,
  cacheCoverage: { reads: 280, writes: 280, input: 96_500_000 },
  cacheSavings: 812.4,
  typeCost: { input: 12, cacheRead: 28, cacheWrite: 10, output: 40 },
}

const html = renderToStaticMarkup(<TypeSplit totals={totals} />)
assert.deepEqual(legend(html, "Cost by type"), ["input", "cacheRead", "cacheWrite", "output", "unsplit"], "the $10 no list price split is a part of its own")
assert.deepEqual(legend(html, "Tokens by type"), ["input", "cacheRead", "cacheWrite", "output"])
const words = text(html)
assert.match(words, /Input≈ \$1212%/, "Mako's split is an estimate, and says its share")
assert.match(words, /Not split\$1010%/, "what's not split is a harness's own figure, unmarked")
assert.match(words, /Cache read90M90%/, "tokens are counts, never marked")
assert.match(html, /<div aria-hidden="true" class="flex h-2 gap-px">/, "the bar is hidden from a screen reader: the legend says it")

// Each part's ink is a step of the share ramp in the bar's order, the cost no price splits dithered after them, and
// its legend's swatch is the very same ink.
const inks = (bar: string, mark: "segment" | "legend") => {
  const figure = html.split(`data-share-bar="${bar}"`)[1]?.split("</figure>")[0] ?? ""
  const pattern = mark === "segment" ? /<span class="[^"]*?\b(bg-share-\d|usage-dither)\b[^"]*" style="[^"]*" data-share-segment="([^"]+)"/g : /data-share-legend="([^"]+)"><span aria-hidden="true" class="[^"]*?\b(bg-share-\d|usage-dither)\b/g
  return [...figure.matchAll(pattern)].map((match) => (mark === "segment" ? `${match[2]}:${match[1]}` : `${match[1]}:${match[2]}`))
}
const ramp = ["input:bg-share-1", "cacheRead:bg-share-2", "cacheWrite:bg-share-3", "output:bg-share-4"]
assert.deepEqual(inks("Cost by type", "segment"), [...ramp, "unsplit:usage-dither"])
assert.deepEqual(inks("Cost by type", "legend"), inks("Cost by type", "segment"), "a swatch is its segment's ink")
assert.deepEqual(inks("Tokens by type", "segment"), ramp)
assert.deepEqual(inks("Tokens by type", "legend"), ramp)
assert.equal((html.match(/data-share-segment=/g) ?? []).length, 9, "a segment for each part with an amount")
assert.match(html, /title="93% of input read from the cache"/)

// A host from before the split: tokens only.
const older = renderToStaticMarkup(<TypeSplit totals={{ ...totals, typeCost: undefined, cacheCoverage: undefined }} />)
assert.match(older, /coverage unknown/)
const partial = renderToStaticMarkup(<TypeSplit totals={{ ...totals, cacheCoverage: { reads: 200, writes: 260, input: 95_000_000 } }} />)
assert.match(partial, /95% of measured input read from the cache · 200 of 280 records reported reads · 260 of 280 records reported writes/)
const empty = { ...totals, typeCost: undefined, cacheRead: 0, cacheWrite: 0 }
const missing = renderToStaticMarkup(<TypeSplit totals={{ ...empty, cacheCoverage: { reads: 0, writes: 0, input: 0 } }} />)
assert.match(missing, /Cache reads unreported · Writes unreported/)
const zero = renderToStaticMarkup(<TypeSplit totals={{ ...empty, cacheCoverage: { reads: 280, writes: 280, input: empty.input } }} />)
assert.match(zero, /0% of input read from the cache · 0 writes/)
assert.deepEqual(legend(older, "Cost by type"), [])
assert.deepEqual(legend(older, "Tokens by type"), ["input", "cacheRead", "cacheWrite", "output"])

// A split that sums to its cost leaves no part over; a part with nothing in it isn't drawn or said.
const whole = renderToStaticMarkup(<TypeSplit totals={{ ...totals, cost: 90, typeCost: { input: 12, cacheRead: 28, cacheWrite: 0, output: 50 } }} />)
assert.deepEqual(legend(whole, "Cost by type"), ["input", "cacheRead", "output"])

// Nothing at all: an empty bar, no legend.
const none = renderToStaticMarkup(<ShareBar label="Empty" segments={[{ key: "a", label: "A", value: 0, words: "0", ink: "bg-foreground/50" }]} />)
assert.equal((none.match(/data-share-legend=/g) ?? []).length, 0)
assert.match(none, /bg-foreground\/8/)

console.log("Share bars: the legend says every part in words with its share, Mako's split marked ≈, the unsplit cost apart, an older host's tokens alone")
