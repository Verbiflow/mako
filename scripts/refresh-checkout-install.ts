import { Git } from "@mako/git"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, readdirSync, renameSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { installKey, npmInstallMatches, SharedInstalls } from "@mako/host/workspaces/shared-installs"
import { cloneTrees, LINKED_MARK } from "@mako/host/workspaces/worktree-carry"

/**
 * Brings a checkout's own install (a main checkout's, which Mako never installs into) up to its lockfile without
 * changing the folder under anything that reads it: the shared install of the checkout's key is built if it isn't
 * there, cloned beside the checkout's folder, checked against the lockfile, and renamed in; the old folder is renamed
 * aside, not deleted, so whatever has its files open keeps them. Open files under the folder are listed first, and it
 * stops if any process other than a watcher has one, unless `--force`. Delete the old folder once nothing has a file
 * open under it (`lsof +D <folder>` lists none): a process that reads a file later finds it at the old path, in the new
 * folder.
 *
 *   npx tsx scripts/refresh-checkout-install.ts --store <store> --checkout <main checkout> \
 *     --command "npm install" --input package-lock.json --output "**\/node_modules"
 */
const { values } = parseArgs({
  options: {
    store: { type: "string" },
    checkout: { type: "string" },
    command: { type: "string", default: "npm install" },
    input: { type: "string", multiple: true, default: ["package-lock.json"] },
    output: { type: "string", multiple: true, default: ["**/node_modules"] },
    force: { type: "boolean", default: false },
  },
})
if (!values.store || !values.checkout) throw new Error("--store and --checkout are required")
const checkout = values.checkout
const git = new Git()
const step = { command: values.command, inputs: values.input, outputs: values.output, link: true }
const installs = new SharedInstalls(values.store)
const key = await installKey(git, checkout, step)
const stamp = await installs.stamp(key) ?? await installs.build(git, checkout, step, key, [checkout])
console.log(JSON.stringify({ key, entries: stamp.entries, builtAt: new Date(stamp.builtAt).toISOString() }))

/** Processes with something open under `folder`, other than its folder itself (a file watcher). */
function openUnder(folder: string): string[] {
  if (process.platform === "win32") return []
  const text = execFileSync("lsof", ["-nP", "-F", "pcn"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).toString()
  const found = new Set<string>()
  let pid = ""
  let command = ""
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1)
    else if (line.startsWith("c")) command = line.slice(1)
    else if (line.startsWith("n") && line.startsWith(`n${folder}/`)) found.add(`${pid} ${command}`)
  }
  return [...found]
}

const stamped = new Date().toISOString().slice(0, 10)
for (const entry of stamp.entries) {
  const target = join(checkout, entry)
  const next = `${target}.next-${randomUUID().slice(0, 8)}`
  const [cloned] = await cloneTrees([[join(installs.folder(key), entry), next]], false)
  if (!cloned) throw new Error(`${entry} couldn't be cloned on this volume; nothing was changed`)
  const busy = openUnder(target)
  if (busy.length && !values.force) throw new Error(`files under ${entry} are open in ${busy.join(", ")}; the new one is ready at ${next}. Run again once they're closed, or with --force.`)
  const old = existsSync(target) ? lstatSync(target) : undefined
  if (old?.isDirectory()) {
    if (existsSync(join(target, LINKED_MARK))) throw new Error(`${entry} is a linked folder, not this checkout's own install; nothing was changed`)
    // The checkout's own caches and tool state come along; npm's record and .bin are the new install's.
    for (const name of readdirSync(target)) {
      if (name.startsWith(".") && name !== ".bin" && name !== ".package-lock.json" && !existsSync(join(next, name))) renameSync(join(target, name), join(next, name))
    }
  }
  for (const input of step.inputs.filter((path) => path.endsWith("package-lock.json"))) {
    if (`${join(input, "..", "node_modules")}` !== entry) continue
    if (await npmInstallMatches(join(checkout, input), next) !== true) throw new Error(`the new ${entry} doesn't match ${input}; it's left at ${next}`)
  }
  const aside = `${target}.before-${stamped}-${randomUUID().slice(0, 8)}`
  const began = performance.now()
  if (old) renameSync(target, aside)
  renameSync(next, target)
  console.log(JSON.stringify({ entry, swappedMs: Math.round((performance.now() - began) * 1000) / 1000, aside: old ? aside : undefined, openBefore: busy }))
}
