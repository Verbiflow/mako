/**
 * What each harness declares to the host, for a script: what it runs as (`HARNESS_RUNS_AS`: its command's names, the
 * script it is on Node, its folders, its account variables) and where it reads its model (`HARNESS_MODEL_ENDPOINTS`),
 * the one way the host reads it. Loaded from the host's build when first asked: what it runs as is data alone, read on a
 * script's first launch; the readers load only once a launch is a harness's.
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

let runsAs
/** What each harness runs as, by harness. */
export function harnessRunsAs() {
  runsAs ??= load("runs-as").HARNESS_RUNS_AS
  return runsAs
}

let endpoints
/** Where each harness reads its model, by harness. */
export function harnessModelEndpoints() {
  endpoints ??= load("model-endpoints").HARNESS_MODEL_ENDPOINTS
  return endpoints
}
