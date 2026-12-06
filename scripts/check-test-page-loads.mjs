#!/usr/bin/env node
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * A UI check loads each page through `navigate` (`scripts/lib/test-window.mjs`), which collects the page it left before
 * the next one loads. Chromium keeps a same-site page's renderer for the next page, and on Linux that renderer holds a
 * shared-memory descriptor for each response a page loaded until a garbage collection frees what held it. A dev page is
 * about 1,100 unbundled modules: a few loads in a row with no collection between them ran a Linux renderer past about
 * 4,100 descriptors, where every response failed (`net::ERR_INSUFFICIENT_RESOURCES`) and the page's code didn't load
 * (#1913). A check that calls `loadURL` itself skips that collection, so only a blank page, which loads nothing, may.
 */
const LOAD = /\.loadURL\((?!\s*["']about:blank["']\s*\))/g

/** Each line of `source` that loads a page some other way than `navigate`. */
export function strayLoads(source) {
  return [...source.matchAll(LOAD)].map((load) => source.slice(0, load.index).split("\n").length)
}

assert.deepEqual(strayLoads(`await window.loadURL("about:blank")\nawait navigate(window, url)`), [])
assert.deepEqual(strayLoads(`await page.loadURL('about:blank')\n\nawait window.loadURL(\`\${base}?mock\`)`), [3])

const files = [
  ...readdirSync("scripts").filter((name) => /^test-.*-ui\.mjs$/.test(name)).map((name) => join("scripts", name)),
  ...readdirSync("scripts/lib").filter((name) => name.endsWith("-ui.mjs")).map((name) => join("scripts/lib", name)),
]
const problems = files.flatMap((path) => strayLoads(readFileSync(path, "utf8")).map((line) => `${path}:${line}: load the page with navigate from scripts/lib/test-window.mjs, which collects the last page's garbage first`))
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`Test page loads: every page the ${files.length} UI checks load goes through navigate`)
