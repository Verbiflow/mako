import { parseArgs } from "node:util"
import { runDevHost } from "./lib/dev-host-loop.mjs"

/*
 * npm run dev:host [-- --name <name>] [--keep] [--once] [--no-check] [--unbundled]
 *
 * A throwaway host from this checkout, beside the person's own and any other (`lib/dev-host.mjs` says what it shares:
 * nothing). It prints its socket and data root, then restarts on every edit to the host and the packages it imports
 * and says how long that took (`lib/dev-host-loop.mjs`), with the type check beside it. Ctrl+C stops the host and
 * removes its root and bundle unless `--keep`. `--once` starts it, prints, and stops: a timing, or a check that it
 * starts at all. `--unbundled` runs the package's own modules instead of the bundle the packaged app runs.
 */
const { values } = parseArgs({
  options: {
    name: { type: "string", default: "host" },
    keep: { type: "boolean", default: false },
    once: { type: "boolean", default: false },
    "no-check": { type: "boolean", default: false },
    unbundled: { type: "boolean", default: false },
  },
})
const say = (line) => console.log(`[dev-host] ${line}`)
const run = await runDevHost({ name: values.name, keep: values.keep, bundled: !values.unbundled, check: !values["no-check"], watching: !values.once, say })
const { host } = run
say(`socket   ${host.socket}`)
say(`data     ${host.paths.data}`)
say(`home     ${host.paths.home}`)
say(`inspect  node packages/host/dist/mako-host.js inspect --data-root ${host.paths.data}`)

async function stop(code) {
  await run.stop()
  say(values.keep ? `stopped; kept ${host.paths.root}` : "stopped and removed")
  process.exit(code)
}
process.once("SIGINT", () => void stop(130))
process.once("SIGTERM", () => void stop(143))
if (values.once) await stop(0)
