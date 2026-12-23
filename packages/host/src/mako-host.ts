#!/usr/bin/env -S node --disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED --heap-growing-percent=30 --max-semi-space-size=16
import { forgetStartingRepository } from "@mako/git/environment"
import { enableMainCompileCache } from "./base/compile-cache.js"

/**
 * `mako-host`, the program: the host itself, or `mako-host inspect` to read
 * a running one. The same build runs under Electron's Helper in Node mode on
 * a Mac (the desktop's entry imports this) and under Node on Linux, where it
 * is the package's executable. The host is configured by its environment
 * (`host-config.ts`), as `ensureRuntime` and a machine's agent start it.
 * `join`, `status` and `leave` make a machine with no browser a device of its
 * person's account (`usage/device-cli.ts`).
 */
const USAGE = `Usage:
  mako-host            run the host; MAKO_DATA_ROOT for data outside the default, MAKO_WEB_SOCKET for its socket elsewhere
  mako-host inspect    what a running host has loaded and runs (mako-host inspect --help)
  mako-host trace      every log line naming an id, or an area's, here and on your paired devices (mako-host trace --help)
  mako-host routes     how this device reached your others, for how long, and what it carried (mako-host routes --help)
  mako-host stop       ask a running host to quit through its own stop (mako-host stop --help)
  mako-host join       add this machine to your Mako account with a code (mako-host join --help)
  mako-host status     this machine's device, account and links
  mako-host leave      sign this machine out and remove it from the account
  mako-host harness    install a harness through the running host (mako-host harness --help)
  mako-host machine    set up a Linux machine of yours over SSH as a device of your account (mako-host machine --help)
  mako-host launch     run the host from a Linux machine's layout (MAKO_HOST_ROOT), starting it again as it updates
  mako-host update     ask the running host for its update, which it installs once no turn runs (mako-host update --help)`

const [command, ...args] = process.argv.slice(2)
if (command === "inspect") {
  const { inspectHost } = await import("./inspect.js")
  process.exitCode = await inspectHost(args)
} else if (command === "trace") {
  const { traceCommand } = await import("./trace-cli.js")
  process.exitCode = await traceCommand(args)
} else if (command === "routes") {
  const { routesCommand } = await import("./routes-cli.js")
  process.exitCode = await routesCommand(args)
} else if (command === "stop") {
  const { stopHost } = await import("./stop.js")
  process.exitCode = await stopHost(args)
} else if (command === "join" || command === "status" || command === "leave" || command === "harness") {
  const { loadDeviceCommands } = await import("./usage/index.js")
  process.exitCode = await (await loadDeviceCommands()).deviceCommand(command, args)
} else if (command === "launch") {
  const { launchHost } = await import("./linux-launch.js")
  process.exitCode = await launchHost(process.env, args.includes("--recover"))
} else if (command === "update") {
  const { updateCommand } = await import("./update-cli.js")
  process.exitCode = await updateCommand(args)
} else if (command === "machine") {
  const { loadMachineSetupCommand } = await import("./usage/index.js")
  process.exitCode = await (await loadMachineSetupCommand()).machineCommand(args)
} else if (command === undefined) {
  // Children set Node mode themselves; a terminal's shell must not start Electron apps as Node.
  delete process.env.ELECTRON_RUN_AS_NODE
  // Windows looks for a bare program name in the working folder before PATH unless told not to: the host and every
  // child it starts in a project are told (the host's own launches name programs by whole paths besides).
  const { onWindows } = await import("./base/platform.js")
  if (onWindows()) process.env.NoDefaultCurrentDirectoryInExePath = "1"
  forgetStartingRepository()
  // The host's young generation is its options' (`HOST_YOUNG_GENERATION`); each worker's is its own from here on.
  const { releaseWorkerYoungGenerations } = await import("./base/worker-limits.js")
  releaseWorkerYoungGenerations()
  // Every worker the host starts is counted from here on, so its memory line says which isolates hold what.
  const { countWorkers } = await import("./base/worker-census.js")
  countWorkers()
  // The cache is per data root, and must be on before the host's modules load.
  const { processHostEnvironment } = await import("./base/host-environment.js")
  const { dataRoot } = processHostEnvironment()
  const cache = enableMainCompileCache(dataRoot)
  if (cache.startsWith("failed")) console.warn("[mako-host] compile cache", cache)
  // Started by hand, as on a server: on the socket `inspect` and `status` look for, against the cloud it joined.
  if (!process.env.MAKO_WEB_SOCKET) {
    const { runtimeLocation } = await import("./transport/index.js")
    process.env.MAKO_WEB_SOCKET = runtimeLocation(dataRoot).socket
  }
  if (!process.env.MAKO_CLOUD_URL) {
    const { readJoinedCloud } = await import("./base/joined-cloud.js")
    const joined = readJoinedCloud(dataRoot)
    if (joined) process.env.MAKO_CLOUD_URL = joined
  }
  await import("./host-main.js")
} else if (command === "--help" || command === "help") {
  console.log(USAGE)
} else {
  console.error(`mako-host: unknown command ${command}\n${USAGE}`)
  process.exitCode = 64
}
