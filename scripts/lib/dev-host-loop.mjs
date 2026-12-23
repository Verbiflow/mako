import { existsSync, watch } from "node:fs"
import { basename, join } from "node:path"
import { buildHost, checkHostTypes, dependencyOf, hostBundler, hostSourceFolders, isHostSource, removeHostOutput, transpileHostSources } from "./host-build.mjs"
import { CHECKOUT, startDevHost } from "./dev-host.mjs"

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`

/**
 * A throwaway host (`dev-host.mjs`) that follows every edit to the host and the packages it imports: the host stops,
 * the edit is built (`host-build.mjs`), the host starts again on the same data, and `say` gets a line with how long
 * that took. The type check runs beside it and `say` gets what it found. `restarted` hears each new host.
 *
 * `bundled` (the default) runs the host as the packaged app does, from one bundle and its chunks
 * (`hostBundler`); otherwise from the package's own modules. `check` runs the type check after each build. `built`
 * is called once the first build is done, before the host starts: what needs the built packages but not the host
 * (a desk's web server) starts beside it.
 */
export async function runDevHost({ name = "host", keep = false, bundled = true, check = true, watching = true, say, restarted, built: onBuilt }) {
  const began = performance.now()
  const built = await buildHost(CHECKOUT)
  const bundler = bundled ? await hostBundler(CHECKOUT, join(CHECKOUT, "dist-electron", "dev-hosts", name)) : undefined
  const bundledMs = await bundler?.rebuild()
  say(`built in ${seconds(built.ms + (bundledMs ?? 0))} (${built.files} host files${built.packages.length ? `, tsgo for ${built.packages.join(", ")}` : ""}${bundler ? `, bundled in ${seconds(bundledMs)}` : ""})`)
  onBuilt?.()
  let host

  let stopping = false
  let checking
  function typecheck() {
    if (!check) return
    checking?.abort()
    const controller = (checking = new AbortController())
    const from = performance.now()
    void checkHostTypes(CHECKOUT, controller.signal).then((errors) => {
      if (controller.signal.aborted) return
      if (errors) say(`types: errors (${seconds(performance.now() - from)})\n${errors}`)
      else say(`types: ok (${seconds(performance.now() - from)})`)
    })
  }

  // An edit arrives as a burst of events (an editor's save, a branch switch): they are gathered for a moment, then
  // the host restarts once for all of them. An edit during a restart waits for the next one. An editor's temporary
  // file (`.name.ts.swp`, sed's `.!123!name.ts`) is not a source.
  const pending = new Set()
  let timer
  let running = Promise.resolve()
  async function restart() {
    if (!pending.size || stopping) return
    const changed = [...pending]
    pending.clear()
    const from = performance.now()
    checking?.abort()
    try {
      // The old host stops while the edit builds; the new one starts once both are done.
      const halted = host.halt()
      const sources = changed.filter((path) => isHostSource(CHECKOUT, path))
      await Promise.all(sources.filter((path) => !existsSync(path)).map((path) => removeHostOutput(CHECKOUT, path)))
      await transpileHostSources(CHECKOUT, sources.filter((path) => existsSync(path)))
      // An edit to a package the host imports goes through tsgo.
      const build = changed.some((path) => dependencyOf(CHECKOUT, path)) ? await buildHost(CHECKOUT) : undefined
      const bundledAgain = await bundler?.rebuild()
      const builtMs = performance.now() - from
      await halted
      await bundler?.prune()
      const started = await host.restart()
      const names = changed.map((path) => path.slice(join(CHECKOUT, "packages").length + 1))
      say(`${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""} → host ${started.pid} ready in ${seconds(performance.now() - from)} (build ${seconds(builtMs)}${build?.packages.length ? ` with tsgo for ${build.packages.join(", ")}` : ""}${bundledAgain === undefined ? "" : `, bundle ${seconds(bundledAgain)}`}; start ${seconds(started.readyMs)})`)
      restarted?.(host)
    } catch (error) {
      say(`restart failed: ${error.message}`)
    }
    typecheck()
  }
  // Each source folder is watched on its own, not `packages/` whole, whose builds and test fixtures change too. They
  // are watched before the host starts: on Linux Node walks a recursive watch's tree itself, after `watch` returns,
  // and an edit made the moment the host was ready went unseen.
  const watchers = watching
    ? hostSourceFolders(CHECKOUT).map((folder) => watch(folder, { recursive: true }, (_event, file) => {
        if (!file || stopping || basename(file).startsWith(".")) return
        const path = join(folder, file)
        if (!isHostSource(CHECKOUT, path) && !dependencyOf(CHECKOUT, path)) return
        pending.add(path)
        clearTimeout(timer)
        timer = setTimeout(() => { running = running.then(restart, restart) }, 60)
      }))
    : []
  running = startDevHost({ name, keep, ...(bundler && { program: bundler.entry }) }).then((started) => { host = started })
  try {
    await running
  } catch (error) {
    stopping = true
    for (const watcher of watchers) watcher.close()
    throw error
  }
  say(`host ${host.pid} ready in ${seconds(host.started.readyMs)} (health ${seconds(host.started.healthMs)}); ${seconds(performance.now() - began)} from the command`)
  if (watching) typecheck()

  return {
    host,
    /** Stops following edits, stops the host, and removes its root and bundle unless `keep`. */
    async stop() {
      if (stopping) return
      stopping = true
      for (const watcher of watchers) watcher.close()
      clearTimeout(timer)
      checking?.abort()
      await running.catch(() => undefined)
      await host.stop()
      if (!keep) await bundler?.dispose()
    },
  }
}
