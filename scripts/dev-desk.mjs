import { createHash } from "node:crypto"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { runDevHost } from "./lib/dev-host-loop.mjs"
import { CHECKOUT, devHostRoot, devHostsFolder } from "./lib/dev-host.mjs"

/*
 * npm run dev:desk [-- --name <name>] [--port <port>] [--keep] [--no-check] [--unbundled] [--unbundled-page]
 *
 * The desk as a web page on a throwaway host (`npm run dev:host`, `lib/dev-host.mjs`): beside the person's own Mako
 * and any other, sharing nothing with them, so anything on it may be clicked, sent or archived. Renderer edits reach
 * the page through Vite's hot updates; host edits restart the host, and the page reconnects to the new one. It
 * builds no Electron app: a desk needs the host and the renderer, which Vite compiles from source.
 *
 * The page is on `--port`, else `DEV_DESK_PORT`, else the Thread's fourth port inside Mako (the first is the
 * recipe's app), else 5173 or the next one free. Vite's prebundled dependencies are kept between runs in the dev
 * hosts' cache, per checkout and name: in a new temporary folder every time, as `npm run desk:fixture` keeps them,
 * Vite scanned and prebundled every dependency on each launch.
 *
 * The page is served as one bundle and its chunks (Vite's `experimental.bundledDev`), as the app's build is, not as
 * the ~1,130 modules the desk is made of: each was a request of its own, and a browser with nothing cached asked for
 * 38 MB of them before it drew the rail, 1.5 to 2.5 s after the page was asked for, against 0.6 s for the bundle
 * (26 requests). Edits still reach the open page as hot updates. `--unbundled-page` serves the modules one by one.
 */
const { values } = parseArgs({
  options: {
    name: { type: "string", default: "desk" },
    port: { type: "string" },
    keep: { type: "boolean", default: false },
    "no-check": { type: "boolean", default: false },
    unbundled: { type: "boolean", default: false },
    "unbundled-page": { type: "boolean", default: false },
  },
})
const say = (line) => console.log(`[dev-desk] ${line}`)
const began = performance.now()
const chosen = values.port ?? process.env.DEV_DESK_PORT ?? (process.env.MAKO_THREAD_PORT ? String(Number(process.env.MAKO_THREAD_PORT) + 3) : undefined)
const port = chosen === undefined ? 5173 : Number(chosen)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`--port is a port from 1 to 65535: ${chosen}`)

const checkout = createHash("sha256").update(CHECKOUT).digest("hex").slice(0, 8)
// The web server starts beside the host, once the host's packages are built (the proxy imports them); it asks the
// host only when the page first calls it, by which time the host is ready.
let run
let serving
async function serve() {
  const { createServer } = await import("vite")
  const { webHostProxy } = await import("../electron/web-dev-proxy.mjs")
  const { DeskClients } = await import("@mako/host/base/desk-clients")
  const { runtimeLocation } = await import("@mako/host/transport/service")
  const server = await createServer({
    root: CHECKOUT,
    cacheDir: join(devHostsFolder(), ".cache", `vite-${checkout}-${values.name}`),
    define: {
      "import.meta.env.MAKO_MANUAL_RELOAD": "false",
      "import.meta.env.MAKO_SHARED_RUNTIME": "true",
      "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify(`throwaway-${values.name}`),
      "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(CHECKOUT),
    },
    experimental: { bundledDev: !values["unbundled-page"] },
    plugins: [webHostProxy(runtimeLocation(devHostRoot(values.name).data).socket, { clients: new DeskClients(), follow: () => run.host.socket })],
    server: {
      host: "127.0.0.1",
      port,
      strictPort: chosen !== undefined,
      // The page's modules, transformed while the host starts rather than as the first page asks for each.
      warmup: { clientFiles: ["./src/main.tsx", "./src/desk-snapshot-entry.ts"] },
      // The host's bundles are rewritten on every host edit; the page imports none of them.
      watch: { ignored: ["**/dist-electron/**"] },
    },
  })
  await server.listen()
  return server
}
try {
  run = await runDevHost({ name: values.name, keep: values.keep, bundled: !values.unbundled, check: !values["no-check"], say, built: () => { serving = serve() } })
} catch (error) {
  await (await serving?.catch(() => undefined))?.close()
  throw error
}
const { host } = run
const server = await serving
const local = server.resolvedUrls?.local[0]
if (!local) throw new Error("Vite did not expose a local URL")
// Inside Mako the Thread's own name keeps this page's cookies and storage apart from other Threads' pages.
const url = process.env.MAKO_THREAD_URL ? `http://${new URL(process.env.MAKO_THREAD_URL).hostname}:${new URL(local).port}/` : local
say(`desk at ${url} in ${((performance.now() - began) / 1000).toFixed(1)} s from the command; host ${host.pid}, data ${host.paths.data}`)

async function stop(code) {
  await server.close()
  await run.stop()
  say(values.keep ? `stopped; kept ${host.paths.root}` : "stopped and removed")
  process.exit(code)
}
process.once("SIGINT", () => void stop(130))
process.once("SIGTERM", () => void stop(143))
