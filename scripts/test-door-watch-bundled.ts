// The door watch in a bundled suite: test:prompt-delivery builds its suite with esbuild into node_modules/.tmp and runs
// the bundle, where a stack names the bundle's lines unless they're mapped back to their sources, and `import.meta.url`
// is the bundle's. This builds and runs a suite whose window code writes around the door with that script's own
// commands (fixtures/door-watch-stray.ts in place of its suite), and expects its process to fail naming the write.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const script: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts["test:prompt-delivery"]
const [build, run, ...rest] = script.split(" && ")
assert.ok(build?.startsWith("esbuild ") && run?.startsWith("node ") && ["", "tsx scripts/test-door-watch-bundled.ts"].includes(rest.join(" && ")),
  `test:prompt-delivery is one build and one run, then this test: ${script}`)
const suite = "scripts/test-prompt-delivery.tsx", bundle = "node_modules/.tmp/test-prompt-delivery.mjs"
const stray = "scripts/fixtures/door-watch-stray.ts", built = "node_modules/.tmp/door-watch-stray.mjs"
/** One of the script's commands, words split on spaces (it quotes none), with the fixture in place of the suite. */
function command(line: string): string[] {
  const words = line.split(" ").map((word) => word === suite ? stray : word === bundle ? built : word.replace(`=${bundle}`, `=${built}`))
  assert.ok(words.includes(stray) || words.includes(built) || words.some((word) => word.endsWith(`=${built}`)), `the suite's own file is in: ${line}`)
  return words
}

const [esbuild, ...buildArgs] = command(build)
const [node, ...runArgs] = command(run)
try {
  const bundled = spawnSync(`node_modules/.bin/${esbuild}`, buildArgs, { cwd: root, encoding: "utf8" })
  assert.equal(bundled.status, 0, `the fixture builds: ${bundled.stderr}`)
  const ran = spawnSync(node === "node" ? process.execPath : node, runArgs, { cwd: root, encoding: "utf8" })
  assert.equal(ran.status, 1, `the bundled suite fails on the window's write around the door: ${ran.stdout}${ran.stderr}`)
  assert.match(ran.stderr, /Written around the live door \(receiveLive\), 1 times/)
  assert.match(ran.stderr, /src[\\/]state[\\/]live-recovery\.ts:\d+:\d+/, "the stray names the window's source, not the bundle")
} finally {
  rmSync(`${root}${built}`, { force: true })
  rmSync(`${root}${built}.map`, { force: true })
}
console.log("Door watch, bundled: a suite built and run as test:prompt-delivery is fails on the window's write around the door, named by its source")
