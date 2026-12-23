import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"
import { deskDrawn } from "./lib/desk-drawn.mjs"
import { CHECKOUT, devHostRoot } from "./lib/dev-host.mjs"

/*
 * npm run bench:dev-loop [-- --runs 3] [--unbundled] [--desk --port <port> [--unbundled-page]]
 *
 * How long a change to the host takes to be running, measured the way a Fin works: `npm run dev:host` from the
 * command to a host answering its first window, then edits saved to real host sources, each timed from the save to
 * the restarted host answering, and checked by the new host logging what the edit made it log. An edit inside a
 * function changes `host-main.ts`; an edit that changes an exported type adds an export to `base/platform.ts`, which
 * a hundred host modules import (tsgo took 15.5 s to rebuild for one). Both files are put back however the run ends.
 *
 * `--desk` runs `npm run dev:desk` instead and times it to the page served and to its rail drawn in headless Chromium
 * (`lib/desk-drawn.mjs`, timed from the page asked for, so Chromium's own start isn't counted), then each edit to the
 * page's proxy answering from the new host. Its name is the same each run, so its Vite cache is what a second launch
 * finds; delete `mako-dev-hosts/.cache/vite-*` first to time a first one.
 *
 * It prints one JSON line: each time, and their medians.
 */
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "3" },
    unbundled: { type: "boolean", default: false },
    "unbundled-page": { type: "boolean", default: false },
    desk: { type: "boolean", default: false },
    port: { type: "string" },
  },
})
const runs = Number(values.runs)
const name = values.desk ? "bench-desk" : "bench"
const body = join(CHECKOUT, "packages", "host", "src", "host-main.ts")
const api = join(CHECKOUT, "packages", "host", "src", "base", "platform.ts")
const originals = new Map([[body, readFileSync(body, "utf8")], [api, readFileSync(api, "utf8")]])
const restore = () => { for (const [path, text] of originals) if (readFileSync(path, "utf8") !== text) writeFileSync(path, text) }
const STARTING = 'hostLog("host", "starting", {'
if (!originals.get(body).includes(STARTING)) throw new Error(`${body} no longer logs the host's start as this bench edits it`)

const began = performance.now()
const command = values.desk
  ? [join(CHECKOUT, "scripts", "dev-desk.mjs"), ...(values.port ? ["--port", values.port] : [])]
  : [join(CHECKOUT, "scripts", "dev-host.mjs")]
const child = spawn(process.execPath, [...command, "--name", name, "--no-check", ...(values.unbundled ? ["--unbundled"] : []), ...(values["unbundled-page"] ? ["--unbundled-page"] : [])], { cwd: CHECKOUT, stdio: ["ignore", "pipe", "inherit"] })
const ended = new Promise((resolve) => child.once("exit", resolve))
process.on("exit", () => { restore(); child.kill("SIGINT") })
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1))
const waiting = []
createInterface({ input: child.stdout }).on("line", (line) => {
  process.stderr.write(`${line}\n`)
  const index = waiting.findIndex((wait) => wait.pattern.test(line))
  if (index >= 0) waiting.splice(index, 1)[0].resolve(line)
})
const next = (pattern, timeoutMs = 180_000) => new Promise((resolve, reject) => {
  const wait = { pattern, resolve }
  waiting.push(wait)
  setTimeout(() => { if (waiting.includes(wait)) reject(new Error(`no line matching ${pattern} within ${timeoutMs / 1000} s`)) }, timeoutMs).unref()
})

/** A read through the desk's proxy, as the page makes it: it answers once the new host does. */
async function deskAnswers(url) {
  const page = new URL(url)
  const listener = new URL("/__mako/rpc", url)
  listener.hostname = "127.0.0.1"
  for (;;) {
    const response = await fetch(listener, {
      method: "POST",
      headers: { "content-type": "application/json", host: page.host, origin: page.origin, "sec-fetch-site": "same-origin", "x-mako-client": "web", "x-mako-window": randomUUID() },
      body: JSON.stringify({ channel: "mako:threads", args: [] }),
    }).catch(() => undefined)
    if (response?.status === 200 && (await response.json()).ok) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const hostLog = join(devHostRoot(name).data, "logs", "host.log")
const ran = (marker) => readFileSync(hostLog, "utf8").includes(`devLoopProbe=${marker}`)
const result = { bundled: !values.unbundled, desk: values.desk, firstMs: 0, body: [], api: [] }
let url
const restarted = async () => {
  await next(/→ host \d+ ready/)
  if (url) await deskAnswers(url)
}
try {
  if (values.desk) {
    const line = await next(/desk at (\S+) in/)
    result.servedMs = Math.round(performance.now() - began)
    url = /desk at (\S+) in/.exec(line)[1]
    result.drawnAfterServedMs = await deskDrawn(url)
    result.firstMs = result.servedMs + result.drawnAfterServedMs
  } else {
    await next(/host \d+ ready in/)
    result.firstMs = Math.round(performance.now() - began)
  }
  for (let run = 0; run < runs; run += 1) {
    const marker = `edit-${process.pid}-${run}`
    const saved = performance.now()
    writeFileSync(body, originals.get(body).replace(STARTING, `${STARTING} devLoopProbe: "${marker}",`))
    await restarted()
    result.body.push(Math.round(performance.now() - saved))
    if (!ran(marker)) throw new Error(`the restarted host didn't run the edit: no devLoopProbe=${marker} in ${hostLog}`)
    const changed = performance.now()
    writeFileSync(api, `${originals.get(api)}\nexport const devLoopProbe${run} = (): number => ${run}\n`)
    await restarted()
    result.api.push(Math.round(performance.now() - changed))
    restore()
    await restarted()
  }
} finally {
  restore()
  child.kill("SIGINT")
  await ended
}
const median = (times) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]
console.log(JSON.stringify({ ...result, medianBodyMs: median(result.body), medianApiMs: median(result.api) }))
