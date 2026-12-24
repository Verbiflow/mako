/**
 * What each harness declares to the host, for a script: the one list of harnesses (`HARNESSES`, from the host's
 * `harnesses/harness-list.ts`: what each runs as, and how a launch's command or file is known as one) and where each
 * reads its model (`modelEndpointOf`), the one way the host reads it. Loaded from the host's build when first asked:
 * the list is data alone, read on a script's first launch; the readers load only once a launch is a harness's.
 */
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const BUILD = "npm run -s build -w @mako/host"

function load(name) {
  try {
    return require(`@mako/host/harnesses/${name}`)
  } catch (error) {
    throw new Error(`Each harness's launch is read from the host's build, which has no harnesses/${name}.js; build it first (${BUILD}): ${error.message}`, { cause: error })
  }
}

let list
/** The host's list of harnesses and how it knows a launch as one: `HARNESSES`, `HARNESS_RUNS_AS`, `commandName`, `harnessNamed`, `harnessOfFile`. */
export function harnessList() {
  list ??= load("harness-list")
  return list
}

/** What each harness runs as, by harness. */
export const harnessRunsAs = () => harnessList().HARNESS_RUNS_AS

let endpoints
/** Where `harness` reads its model, or undefined. */
export function harnessModelEndpoint(harness) {
  endpoints ??= load("model-endpoints")
  return endpoints.modelEndpointOf(harness)
}
