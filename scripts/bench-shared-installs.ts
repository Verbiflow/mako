import { Git } from "@mako/git"
import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { installKey, npmInstallMatches, SharedInstalls } from "@mako/host/workspaces/shared-installs"
import { join } from "node:path"

/**
 * Measures a shared install on a real checkout: the key, the first fit (a build from the nearest install, cloned and
 * caught up by the step's own command) and a second fit (linking only). Run it on each platform to compare.
 *
 *   npx tsx scripts/bench-shared-installs.ts --store <empty folder> --checkout <worktree> --seed <main checkout> \
 *     --command "npm install" --input package-lock.json --output "**\/node_modules"
 *
 * `--store` should be a scratch folder on the same volume as the checkout; nothing outside it and the checkout's
 * linked output folders is written.
 */
const { values } = parseArgs({
  options: {
    store: { type: "string" },
    checkout: { type: "string" },
    seed: { type: "string", multiple: true, default: [] },
    command: { type: "string", default: "npm install" },
    input: { type: "string", multiple: true, default: ["package-lock.json"] },
    output: { type: "string", multiple: true, default: ["**/node_modules"] },
  },
})
if (!values.store || !values.checkout) throw new Error("--store and --checkout are required")
const git = new Git()
const step = { command: values.command, inputs: values.input, outputs: values.output, link: true }
const installs = new SharedInstalls(values.store)
const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
  const began = performance.now()
  const result = await work()
  return [result, Math.round(performance.now() - began)]
}
const [key, keyMs] = await timed(() => installKey(git, values.checkout!, step))
console.log(JSON.stringify({ key, keyMs, sharesBlocks: await installs.sharesBlocks() }))
for (const seed of values.seed) {
  for (const input of step.inputs.filter((path) => path.endsWith("package-lock.json")))
    console.log(JSON.stringify({ seed, input, seedInstallMatchesItsLockfile: await npmInstallMatches(join(seed, input), join(seed, input, "..", "node_modules")) }))
}
const [stateBefore, stateMs] = await timed(() => installs.state(git, values.checkout!, step))
console.log(JSON.stringify({ stateBefore, stateMs }))
const [first, firstMs] = await timed(() => installs.fit(git, values.checkout!, step, values.seed, { waitMs: 60_000 }))
console.log(JSON.stringify({ first, firstMs }))
const [second, secondMs] = await timed(() => installs.fit(git, values.checkout!, step, values.seed))
console.log(JSON.stringify({ second: second.kind, secondMs }))
