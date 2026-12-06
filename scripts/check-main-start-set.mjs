import { chainTo, hostGraph, staticallyLoaded } from "./lib/host-graph.mjs"

/**
 * What Electron's main process loads before it opens a window: every file reached from electron/client-main.ts by
 * static imports. Main is a client of the host (AGENTS.md, "Layers"): it needs the wire's contracts, the host's base and
 * the transport's client end, never what runs agents. It reaches a package by the sub-path that names what it uses,
 * never through a package's whole entry (`packages/<name>/src/index.ts`) or a host domain's
 * (`packages/host/src/<domain>/index.ts`), each of which loads the domain's every part: the sessions package's entry
 * put every harness's tool names into main's start, and the application domain's put Git and the model SDKs' loaders
 * there, 0.49 MiB of the 1.00 MiB main read before its first window (docs/audits). Load what a desktop handler needs
 * only when the host first asks for it (`desktop-answers-electron.ts`).
 */
const entry = "electron/client-main.ts"
const inputs = await hostGraph(entry)
const parent = staticallyLoaded(inputs, entry)
/** An entry that gathers other files; a package that is one file (`@mako/lazy`) is only itself. */
const gathers = (file) => inputs[file]?.imports.some((item) => !item.external && item.kind === "import-statement")
const entries = [...parent.keys()].filter((file) => (/^packages\/[^/]+\/src\/index\.ts$/.test(file) || /^packages\/host\/src\/[^/]+\/index\.ts$/.test(file)) && gathers(file))
for (const file of entries)
  console.error(`${file} loads with Electron's main process, through ${chainTo(parent, file)}. Import what main uses by its own sub-path, or load it with import() where the host first asks for it.`)
if (entries.length) process.exit(1)
console.log(`main start set: ${parent.size} files, no package or domain entry`)
