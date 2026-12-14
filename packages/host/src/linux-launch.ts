import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import {
  chosenBuild,
  dropLink,
  dropTrial,
  HOST_IMAGE_BUILD_ENV,
  HOST_LAUNCHER_ENV,
  HOST_RELAUNCH_CODE,
  HOST_ROOT_ENV,
  nodeFor,
  pointLink,
  readTrial,
  writeTrial,
} from "./base/linux-host-layout.js"

/**
 * `mako-host launch`: what runs a Linux machine's host from its layout (`base/linux-host-layout.ts`), as its systemd
 * service, its process, or the device container's entry. It starts the build `current` names, on the Node that build
 * names, and starts it again when the host asks (a restart, or an update the host swapped in once no turn ran). It
 * holds nothing of the host's: a signal it's sent goes to the host, and it ends as the host ends.
 *
 * A build swapped in is on trial until its host has started (`LinuxHostUpdates.start` drops `trial.json`): one that
 * exits before that, or that this has started twice without it, is swapped back for the one before.
 */

/** A host started this many times on trial without proving itself goes back to the build before it. */
const TRIAL_STARTS = 2
// A fresh burst starts after a stable run. Give a broken fallback five retries, then leave it stopped.
const STABLE_MS = 30_000
const RETRIES = [0, 1, 2, 4, 8, 16]

function log(message: string): void {
  process.stderr.write(`[mako-host launch] ${new Date().toISOString()} ${message}\n`)
}

/** The Node flags a build's own entry asks for, on its `#!/usr/bin/env -S node …` line. */
function entryFlags(entry: string): string[] {
  try {
    const first = readFileSync(entry, "utf8").split("\n", 1)[0] ?? ""
    const flags = /^#!\/usr\/bin\/env -S node\s+(.*)$/.exec(first)?.[1]
    return flags ? flags.split(/\s+/).filter((flag) => flag.startsWith("--")) : []
  } catch {
    return []
  }
}

/** Back to the build before a trial's: `current` names it again, and the trial is over. */
function rollBack(root: string, previous: string, why: string): void {
  log(`${why}: back to ${previous}`)
  pointLink(root, "current", previous)
  dropLink(root, "previous")
  dropTrial(root)
}

export async function launchHost(env: NodeJS.ProcessEnv = process.env, recover = false): Promise<number> {
  const root = env[HOST_ROOT_ENV]
  if (!root) {
    log(`${HOST_ROOT_ENV} names no layout to run the host from`)
    return 64
  }
  const image = env[HOST_IMAGE_BUILD_ENV] || undefined
  dropLink(root, "retry")
  const stop = new AbortController()
  let retries = 0
  let child: ReturnType<typeof spawn> | undefined
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      stop.abort()
      child?.kill(signal)
    })
  }
  for (;;) {
    let trial = readTrial(root)
    const build = chosenBuild(root, image)
    if (trial && build !== trial.build) {
      // A newer image took over from the build on trial, or the trial's build is gone: nothing to prove.
      dropTrial(root)
      trial = undefined
    }
    if (trial) {
      trial = { ...trial, attempts: trial.attempts + 1 }
      if (trial.attempts > TRIAL_STARTS) {
        rollBack(root, trial.previous, `${trial.build} was started ${TRIAL_STARTS} times and never came up`)
        continue
      }
      writeTrial(root, trial)
    }
    if (!build) {
      log(`${root} has no build to run`)
      return 1
    }
    const entry = join(build, "packages/host/dist/mako-host.js")
    const node = nodeFor(root, build)
    log(`starting ${build} on ${node}${trial ? ` (on trial, start ${trial.attempts})` : ""}`)
    const since = performance.now()
    const started = spawn(node, [...entryFlags(entry), entry], { stdio: "inherit", env: { ...env, [HOST_LAUNCHER_ENV]: "1" } })
    child = started
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      started.on("error", (error) => {
        log(`${node} didn't start: ${error.message}`)
        resolve({ code: 127, signal: null })
      })
      started.on("exit", (code, signal) => resolve({ code, signal }))
    })
    child = undefined
    if (stop.signal.aborted) return 0
    const next = chosenBuild(root, image)
    if (performance.now() - since >= STABLE_MS || next !== build) retries = 0
    if (ended.code !== HOST_RELAUNCH_CODE) {
      if (ended.code === 0 && next && next !== build) continue
      const unproven = readTrial(root)
      if (unproven && unproven.build === build) {
        rollBack(root, unproven.previous, `${build} ended (${ended.signal ?? `code ${ended.code}`}) before it came up`)
        continue
      }
      // systemd and the container have their own restart policies. Only the SSH fallback runs unsupervised.
      if (!recover || ended.code === 0) return ended.code ?? 1
      // Only a requested restart gets an immediate first attempt.
      if (!retries) retries = 1
    }
    const seconds = RETRIES[retries++]
    if (seconds === undefined) return ended.code ?? 1
    if (!seconds) continue
    pointLink(root, "retry", build)
    log(`host ended (${ended.signal ?? ended.code}), retrying in ${seconds}s`)
    await delay(seconds * 1_000, undefined, { signal: stop.signal }).catch((error) => {
      if (!stop.signal.aborted) throw error
    })
    if (!dropLink(root, "retry") || stop.signal.aborted) return 0
  }
}
