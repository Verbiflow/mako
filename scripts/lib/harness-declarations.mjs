/**
 * What each harness declares to the host, for a script: how a launch's command or file is known as a harness's, from
 * the seal's generated copy of the host's list (`harness-seal.json`, written from `harnesses/harness-list.ts`), and
 * where each reads its model (`modelEndpointOf`), the one way the host reads it. So a script tells a harness's launch
 * from anything else without the host's build, and loads the build only to read a harness's model.
 */
import { realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { basename } from "node:path"
import { declarations } from "./harness-seal.mjs"

const require = createRequire(import.meta.url)
const BUILD = "npm run -s build -w @mako/host"

function load(name) {
  try {
    return require(`@mako/host/harnesses/${name}`)
  } catch (error) {
    throw new Error(`Each harness's launch is read from the host's build, which has no harnesses/${name}.js; build it first (${BUILD}): ${error.message}`, { cause: error })
  }
}

/** The name a command goes by: `claude.exe`, `/usr/bin/codex` and `opencode.cmd` as `claude`, `codex` and `opencode`. */
const commandName = (command) => basename(command).replace(/\.(?:exe|cmd|bat|ps1|com)$/i, "").toLowerCase()

let list
/**
 * The host's list of harnesses and how it knows a launch as one, as `harness-list.ts` has them: `HARNESSES` (each
 * one's names, launchers, installs and scripts), `commandName`, `harnessNamed`, `harnessLaunchedBy`,
 * `harnessLaunchedByFile` and `harnessOfFile`. `test:credential-seal` holds each to the host's.
 */
export function harnessList() {
  if (list) return list
  const HARNESSES = declarations().harnesses.map(({ harness, ...runsAs }) => ({ provider: harness, runsAs }))
  const harnessNamed = (name) => HARNESSES.find(({ runsAs }) => runsAs.executables.includes(name))?.provider
  const harnessLaunchedBy = (name, args) => HARNESSES.find(({ runsAs }) => runsAs.launchers?.some(({ program, subcommand }) => program === name && args[0] === subcommand))?.provider
  const harnessLaunchedByFile = (path, args) => {
    let real = path
    try { real = realpathSync(path) } catch { /* named as given */ }
    return harnessLaunchedBy(commandName(real), args) ?? harnessLaunchedBy(commandName(path), args)
  }
  const harnessOfFile = (path) => {
    let real
    try { real = realpathSync(path) } catch { return harnessNamed(commandName(path)) }
    const name = commandName(real)
    return HARNESSES.find(({ runsAs }) => runsAs.executables.includes(name) || runsAs.installs?.test(real) || runsAs.scripts?.test(real))?.provider
      ?? harnessNamed(commandName(path))
  }
  list = { HARNESSES, commandName, harnessNamed, harnessLaunchedBy, harnessLaunchedByFile, harnessOfFile }
  return list
}

/** The host's own check of a launch's home (`sealed-launch.ts`): from the host's build, which a harness's launch needs. */
export const harnessHomes = () => load("sealed-launch")

let endpoints
/** Where `harness` reads its model, or undefined: from the host's build, which a harness's launch needs. */
export function harnessModelEndpoint(harness) {
  endpoints ??= load("model-endpoints")
  return endpoints.modelEndpointOf(harness)
}
