// Private acceptance process; test-only commands never enter the app registry.
import assert from "node:assert/strict"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const packaged = process.env.MAKO_PREVIEW_RUNTIME_APP
const root = packaged ? join(packaged, "Contents/Resources/app.asar") : fileURLToPath(new URL("../../", import.meta.url))
const runtime = join(root, packaged ? "node_modules/@mako/control-runtime/dist" : "packages/control-runtime/dist")
const host = join(root, packaged ? "node_modules/@mako/host/dist" : "packages/host/dist")
const { BrowserService } = await import(pathToFileURL(join(runtime, "browser-service.js")).href)
const { BrowserCommandSchema } = await import(pathToFileURL(join(runtime, "contracts.js")).href)
const { extensionBrowsers } = await import(pathToFileURL(join(runtime, "browser-extension-registration.js")).href)
const { ControlPreviews } = await import(pathToFileURL(join(root, "packages/host/dist/control/previews.js")).href)
const { PreviewFrames } = await import(pathToFileURL(join(host, "control/preview-frames.js")).href)
const { previewFramesSocket } = await import(pathToFileURL(join(host, "contracts/runtime.js")).href)
const { startWebHost } = await import(pathToFileURL(join(host, "transport/server.js")).href)
const { hostCallSchema } = await import(pathToFileURL(join(host, "contracts/host-call-inputs.js")).href)

let close = () => {}
let frames
/** Wall-clock instants the preview route answered, for the audit's per-read split. */
const served = []
const eventLoop = monitorEventLoopDelay({ resolution: 20 })
eventLoop.enable()
process.once(
  "message",
  async ({ socket, definition, extension, preferencePath, focusPolicy }) => {
    try {
      const definitions = extension
        ? (await extensionBrowsers()).filter((value) => value.id === extension)
        : [{ ...definition, endpoint: async () => definition.endpoint }]
      assert.equal(
        definitions.length,
        1,
        "The exact requested browser must be available"
      )
      const browser = new BrowserService(definitions, {
        preferencePath,
        focusPolicy,
      })
      const subscribe = browser.previewStream.bind(browser)
      browser.previewStream = (owner, target, authorize, frame, ended, size) => {
        console.error("Fixture capture subscribing")
        let count = 0
        return subscribe(
          owner,
          target,
          authorize,
          (value) => {
            if (++count === 1)
              console.error(
                "Fixture first capture frame:",
                value.width,
                value.height
              )
            frame(value)
          },
          (reason) => {
            console.error("Fixture capture ended:", reason)
            ended(reason)
          },
          size
        ).catch((error) => {
          console.error("Fixture capture startup:", error.message)
          throw error
        })
      }
      // As the host runs it: a tab whose transport can send its frames to the frame server does (the extension's).
      const framesSocket = process.env.MAKO_PREVIEW_NO_FRAMES === "1" ? undefined : previewFramesSocket(socket)
      frames = framesSocket && new PreviewFrames(framesSocket)
      // As the host runs it: a window whose desktop made a desk page paints it from its own capture.
      const pages = !extension && definition.kind === "desk" && process.env.MAKO_PREVIEW_NO_PAGES !== "1"
      const previews = new ControlPreviews(
        browser,
        async (image) => image,
        (activity) => host.event({ type: "control-activity", activity }),
        { ...(frames && { frames }), ...(pages && { deskPage: (target) => (target.browser === definition.id ? target.tab : undefined) }) }
      )
      const focusEvents = []
      let active = true
      const host = await startWebHost(
        socket,
        async (channel, args, client) => {
          if (channel === "mako:control-preview-viewers") {
            const [id] = hostCallSchema(channel).parse(args)
            return JSON.stringify(previews.viewers(id, client))
          }
          if (channel === "mako:control-preview-page") {
            const [id, page] = hostCallSchema(channel).parse(args)
            return JSON.stringify(previews.page(id) === page)
          }
          if (
            channel === "mako:control-preview" ||
            channel === "mako:audit-preview"
          ) {
            const [id, watching, watcher, box, after, paints] =
              hostCallSchema("mako:control-preview").parse(args)
            assert.equal(id, "preview-audit")
            if (watching && after !== undefined) await previews.next(id, watcher, after)
            const read = await previews.look(id, watching, watcher, client, box, after !== undefined, paints)
            const value = read && (await previews.sized(read, box))
            return JSON.stringify(watching && value ? { ...value,
                frame: value.frame ? { ...value.frame, image: { mimeType: value.frame.image.mimeType,
                  data: Buffer.from(value.frame.image.bytes).toString("base64") } } : null } : null)
          }
          if (channel === "mako:audit-capture")
            return JSON.stringify({
              focusEvents,
              bindings: [...browser.bindings.values()].map((binding) => ({
                focusUsers: binding.focus.users,
                focusEnabled: binding.focus.enabled,
                captureRunning: binding.capture.running,
                captureConsumers: binding.capture.subscribers.size,
              })),
            })
          if (channel === "mako:audit-cpu") {
            const eventLoopMs = { mean: eventLoop.mean / 1e6, max: eventLoop.max / 1e6, p95: eventLoop.percentile(95) / 1e6 }
            eventLoop.reset()
            return JSON.stringify({ ...process.cpuUsage(), memory: process.memoryUsage(), eventLoopMs, served: served.splice(0) })
          }
          assert.equal(channel, "mako:audit-browser")
          const command = BrowserCommandSchema.parse(args[0])
          const value = await browser.execute(
            "preview-audit",
            command,
            AbortSignal.timeout(10_000)
          )
          if (command.action === "open") {
            const binding = [...browser.bindings.values()].find(
              (binding) => binding.target.tab === value.tab
            )
            const send = binding.connection.send.bind(binding.connection)
            binding.connection.send = async (
              method,
              params,
              signal,
              session
            ) => {
              const response = await send(method, params, signal, session)
              if (method === "Emulation.setFocusEmulationEnabled")
                focusEvents.push({ at: Date.now(), enabled: params.enabled })
              return response
            }
            previews.observe({
              conversationId: "preview-audit",
              kind: "browser",
              operation: "observe",
              target: `${value.browser}:${value.tab}`,
              status: "observed",
            })
            previews.browserTarget(
              "preview-audit",
              {
                browser: value.browser,
                tab: value.tab,
                generation: value.generation,
                lease: value.lease,
              },
              () => {
                assert.ok(active, "Fixture owner ended")
              }
            )
          }
          return JSON.stringify(value)
        },
        async () => new Response("Not found", { status: 404 }),
        undefined, undefined,
        async (args, client) => {
          const [id, watching, watcher, box, after, paints] = hostCallSchema("mako:control-preview").parse(args)
          assert.equal(id, "preview-audit")
          // As the host's own handler (`control/index.ts`): a viewer naming its frame waits for the next.
          if (watching && after !== undefined) await previews.next(id, watcher, after)
          const value = await previews.look(id, watching, watcher, client, box, after !== undefined, paints)
          if (watching) served.push(performance.timeOrigin + performance.now())
          return watching && value ? previews.sized(value, box) : null
        }
      )
      let closing = false
      close = () => {
        if (closing) return
        closing = true
        active = false
        void frames?.stop()
        previews.close()
        browser.close()
        host.close()
        if (process.connected) process.disconnect()
      }
      process.send({ ready: true })
      process.once("message", close)
    } catch (error) {
      console.error(error)
      process.exitCode = 1
      process.disconnect()
    }
  }
)
process.once("SIGTERM", () => close())

process.once("disconnect", () => close())
