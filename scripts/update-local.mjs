import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createInterface } from "node:readline/promises"
import { setTimeout as delay } from "node:timers/promises"
import { readLocalAppMetadata } from "./local-app-metadata.mjs"
import { z } from "zod"
import { resolveLocalIdentity } from "./mac-local-signing.mjs"
import { localRuntime, runningProcesses } from "./install-local-mac.mjs"
import { useWorkspaceSource } from "./lib/workspace-source.mjs"

const project = dirname(dirname(fileURLToPath(import.meta.url)))
const distribution = z.object({ makoDistribution: z.string().optional() })

async function localApp(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (!info || !info.isDirectory() || info.isSymbolicLink()) return false
  const metadata = distribution.parse(readLocalAppMetadata(path))
  return metadata.makoDistribution === "local"
}

export async function selectLocalSigner(
  options,
  verify = resolveLocalIdentity
) {
  if (options.requested !== undefined) return verify(options.requested)
  if (await localApp(options.installed))
    return verify(undefined, options.installed)
  const release = join(options.project, "release")
  const entries = await readdir(release, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return []
      throw error
    }
  )
  assert.ok(
    entries.length <= 128,
    "Too many release entries to select a signer automatically. Set MAKO_LOCAL_SIGNING_IDENTITY explicitly."
  )
  const identities = new Set()
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(release, entry.name, "mac-arm64/Mako.app")
    if (!(await localApp(candidate).catch(() => false))) continue
    const identity = await verify(undefined, candidate).catch(() => null)
    if (identity) identities.add(identity)
  }
  assert.equal(
    identities.size,
    1,
    identities.size
      ? "Local builds use different signing identities. Set MAKO_LOCAL_SIGNING_IDENTITY to choose one."
      : "No verified local signing identity was found. Set MAKO_LOCAL_SIGNING_IDENTITY once for the first build; later updates reuse the installed app's signer."
  )
  return [...identities][0]
}

/**
 * Build, confirm, install and reopen. The build output is removed however the
 * run ends: installing copies the app into /Applications and keeps the
 * replaced app there itself, so nothing reads the output afterwards.
 */
export async function updateLocal(options, dependencies) {
  try {
    await install(options, dependencies)
  } finally {
    await dependencies.remove(options.output).catch((error) =>
      dependencies.say(
        `Could not remove the build output ${options.output}: ${error instanceof Error ? error.message : error}. The next update:local removes it.`
      )
    )
  }
}

async function install(options, dependencies) {
  const app = join(options.output, "mac-arm64/Mako.app")
  await dependencies.ensureSpace()
  if (!(await dependencies.source())) return
  await dependencies.packages()
  // The checkout is built as it is: every uncommitted file in it, named
  // before the build starts, and stamped into the build under the same names.
  const uncommitted = await dependencies.uncommitted()
  if (uncommitted?.count) dependencies.say(await uncommittedText(uncommitted))
  dependencies.say("Building Mako. Running agents are not stopped.")
  await dependencies.run(
    "npm",
    ["run", "package:mac:local", "--", `--output=${options.output}`],
    {
      MAKO_LOCAL_SIGNING_IDENTITY: options.identity,
      ...(uncommitted && { MAKO_BUILD_UNCOMMITTED: JSON.stringify(uncommitted) }),
    }
  )
  assert.equal(
    await dependencies.verify(undefined, app),
    options.identity,
    "The prepared app has a different signer. Nothing was installed."
  )
  dependencies.say(`Build verified: ${app}`)
  dependencies.say(await buildLine("Built", await dependencies.built(app)))
  if (!(await dependencies.confirm())) {
    dependencies.say(
      "Installation cancelled. Your running app was not changed, and the build is removed."
    )
    return
  }
  // Reserve before asking the host to quit: another profile's host must not
  // reopen the app being replaced once its socket disappears.
  const release = await dependencies.reserveReplacement()
  let closing
  let installed = false
  try {
    closing = await dependencies.prepareToClose()
    let waiting = false
    for (;;) {
      const running = await dependencies.running()
      if (!running.length) break
      if (!waiting)
        dependencies.say(
          `Waiting for Mako to close (pids ${running.join(", ")}). On the older app, finish active work and fully quit Mako. Nothing will be force-stopped. Ctrl+C cancels this wait.`
        )
      waiting = true
      try {
        await closing?.check()
      } catch (error) {
        // The quit was asked for and agreed to. If Mako has gone meanwhile, a
        // failed check must not leave the person with no app: install.
        if ((await dependencies.running()).length) throw error
        dependencies.say(
          `Mako has closed, though checking its quit failed: ${error instanceof Error ? error.message : error}. Installing the build.`
        )
        break
      }
      await dependencies.wait()
    }
    await dependencies.run(
      process.execPath,
      [
        join(options.project, "scripts/install-local-mac.mjs"),
        app,
        "--install",
      ],
      {}
    )
    installed = true
    await dependencies.run("open", ["/Applications/Mako.app"], {})
    await dependencies.verifyStarted(app)
    dependencies.say("Mako updated. The new shared host is ready.")
  } catch (error) {
    if (!installed) await keepAppRunning(closing, dependencies)
    throw error
  } finally {
    await release()
  }
}

/**
 * Nothing was installed. While the old app still runs, take back the quit it
 * was asked for; once it has quit, open it again (the installer restores it
 * if it failed midway), so a failed update never leaves no Mako running.
 */
async function keepAppRunning(closing, dependencies) {
  const running = await dependencies.running().catch(() => null)
  if (running?.length !== 0) {
    try {
      await closing?.cancel()
    } catch (cancelError) {
      dependencies.say(
        `Could not cancel the pending quit: ${cancelError instanceof Error ? cancelError.message : "check Settings > Updates"}`
      )
    }
  }
  if (running?.length) return
  try {
    await dependencies.run("open", ["/Applications/Mako.app"], {})
    dependencies.say("Nothing was installed. The previous app was reopened.")
  } catch (openError) {
    dependencies.say(
      `Nothing was installed, and the previous app could not be reopened: ${openError instanceof Error ? openError.message : openError}. Open Mako from /Applications.`
    )
  }
}

/**
 * The uncommitted files a build takes, said before it starts: how many, then
 * each with what happened to it, in columns.
 */
export async function uncommittedText({ count, files }) {
  const { uncommittedChangeText, uncommittedCount } = await import("@mako/host/contracts/update-source-text")
  const width = Math.min(72, Math.max(...files.map((file) => file.path.length)))
  return [
    `The build takes the checkout as it is, with ${uncommittedCount(count)}:`,
    ...files.map((file) => `  ${file.path.padEnd(width)}  ${uncommittedChangeText(file)}`),
    ...(count > files.length ? [`  and ${count - files.length} more`] : []),
  ].join("\n")
}

/** The checkout's uncommitted files, named, read the way Settings › Maintenance reads them. */
export async function readCheckoutUncommitted(project) {
  const { Git } = await import("@mako/git")
  const { readUncommitted } = await import("@mako/host/application/local-update-source")
  const git = new Git()
  try {
    return await readUncommitted(git, project)
  } finally {
    await git.close()
  }
}

/** A build's revision and what it took beyond it, from its own metadata: `Installed: 9a7a5c0c with 41 uncommitted changes.` */
export async function buildLine(label, build) {
  const { buildRevisionText } = await import("@mako/host/contracts/update-source-text")
  return `${label}: ${build ? buildRevisionText(build) : "no build recorded"}.`
}

/**
 * Read the checkout against its upstream as Settings › Maintenance does, say
 * where it stands in the same words, and bring it forward when it can be and
 * the person agrees. False when there is nothing to build: the installed app
 * already carries what the checkout would.
 */
export async function prepareSource({ project, installed, say, ask }) {
  const { Git } = await import("@mako/git")
  const { readUpdateSource, bringForward, forwardable } = await import("@mako/host/application/local-update-source")
  const { updateSourceText, shortRevision, uncommittedCount } = await import("@mako/host/contracts/update-source-text")
  const git = new Git()
  try {
    const reading = await readUpdateSource(git, project, { fetch: true, installed })
    if (reading.kind === "unreadable") {
      say(`${reading.reason} Building it as it is.`)
      return true
    }
    const text = updateSourceText(reading)
    say(`${text.title} (${text.standing}).`)
    if (text.offline) say(text.offline)
    const name = reading.branch ?? "HEAD"
    if (forwardable(reading)) {
      const target = shortRevision(reading.upstream.commit)
      if (await ask(`Move ${name} forward to ${reading.upstream.name} ${target} and build it? [Y/n] `)) {
        const moved = await bringForward(git, project, reading)
        if (moved) say(`Moved ${moved.branch} forward from ${shortRevision(moved.from)} to ${shortRevision(moved.to)}.`)
        return true
      }
      say(`Building ${name} as it is, at ${shortRevision(reading.head)}.`)
      return true
    }
    if (reading.plan.checkout.installed) {
      if (reading.plan.upstream && !reading.plan.upstream.installed)
        say(`Your installed app already runs ${name} at ${shortRevision(reading.head)}, so there's nothing to build here. Settings › Maintenance builds ${reading.upstream?.name ?? "the upstream"} without touching this checkout.`)
      return false
    }
    // update:local builds in place, so it builds what the checkout holds; Settings builds the upstream clean.
    const work = reading.uncommitted.count ? ` with ${uncommittedCount(reading.uncommitted.count)}` : ""
    say(`update:local builds this checkout in place: ${name} at ${shortRevision(reading.head)}${work}.${reading.behind && reading.upstream ? ` It's ${reading.behind} ${reading.behind === 1 ? "commit" : "commits"} behind ${reading.upstream.name}; Settings › Maintenance builds that clean without touching the checkout.` : ""}`)
    return true
  } finally {
    await git.close()
  }
}

/**
 * Install what the checkout's package-lock.json lists and its node_modules
 * doesn't hold, as Settings › Maintenance does before it builds: the same check,
 * the same npm install and the same words. A fast-forward that changed the
 * lockfile otherwise left the build to fail on a missing package.
 */
export async function prepareDependencies({ project, say, run, signal }) {
  const { uninstalledPackages, installDependencies, missingDependencies } = await import("@mako/host/application/local-update-dependencies")
  const missing = await uninstalledPackages(project)
  if (!missing.length) return
  const { Git } = await import("@mako/git")
  const { missingDependenciesText } = await import("@mako/host/contracts/update-source-text")
  const git = new Git()
  try {
    await installDependencies(git, project, missing, {
      run,
      signal,
      installing: () => say(`Installing dependencies… ${missingDependenciesText(missingDependencies(missing))}`),
    })
  } finally {
    await git.close()
  }
}

/**
 * What an app says about its own build (`makoBuild`, stamped by
 * package-mac.mjs): its revision and the uncommitted files it took. Settings
 * reads the same stamp. Null when the app has none or can't be read.
 */
export async function buildOf(app) {
  const { BuildIdentitySchema } = await import("@mako/host/contracts/app-lifecycle")
  try {
    return z.object({ makoBuild: BuildIdentitySchema }).parse(readLocalAppMetadata(app)).makoBuild
  } catch {
    return null
  }
}

const OUTPUT_PREFIX = ".local-update-"
const OWNER_FILE = "update-local.pid"

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

/**
 * Remove `release/.local-update-*` outputs earlier runs left behind; before
 * runs removed their own, each kept a 0.7 GB app for good. A folder whose
 * `update-local.pid` names a live process belongs to a run still going, and
 * one without a marker (from before markers) is kept while it was touched in
 * the last hour. Nothing is removed while an installer holds the install lock.
 */
export async function sweepLocalUpdates({
  release,
  lock = "/Applications/Mako.app.update-lock",
  now = Date.now(),
  isAlive = alive,
  remove = (path) => rm(path, { recursive: true, force: true }),
}) {
  if (await lstat(lock).catch(() => null)) return []
  const removed = []
  for (const name of await readdir(release).catch(() => [])) {
    if (!name.startsWith(OUTPUT_PREFIX)) continue
    const folder = join(release, name)
    const info = await lstat(folder).catch(() => null)
    if (!info?.isDirectory() || info.isSymbolicLink()) continue
    const owner = Number(await readFile(join(folder, OWNER_FILE), "utf8").catch(() => ""))
    const marked = Number.isSafeInteger(owner) && owner > 0
    if (marked ? isAlive(owner) : now - info.mtimeMs < 60 * 60_000) continue
    await remove(folder)
    removed.push(folder)
  }
  return removed
}

export async function removeOutput(output) {
  const { unregisterOutsideHost } =
    await import("@mako/host/application/local-update-installer")
  await unregisterOutsideHost(join(output, "mac-arm64/Mako.app"))
  await rm(output, { recursive: true, force: true })
}

/**
 * Run one step in the checkout, shown in the terminal. npm steps stop with
 * `signal` (Ctrl+C, or the install's time limit) as Settings' do: the whole
 * process group, npm's install scripts and compile with it, and this
 * settles only once they're gone, so a rerun never installs over them.
 * Installing and reopening run to the end.
 */
export async function runStep(command, args, env, signal) {
  if (command !== "open") signal.throwIfAborted()
  const inherited = { ...process.env, ...env }
  delete inherited.ELECTRON_RUN_AS_NODE
  const launchEnv =
    command === "open"
      ? (
          await import("@mako/host/application/local-update-installer")
        ).desktopLaunchEnvironment(inherited)
      : inherited
  const { runProcessGroup } = await import("@mako/host/application/process-group")
  const { code, stopped } = await runProcessGroup(command, args, {
    cwd: project,
    env: launchEnv,
    stdio: "inherit",
    signal: command === "npm" ? signal : undefined,
  })
  if (stopped) throw signal.reason
  if (code !== 0)
    throw new Error(
      `${command} did not finish successfully. No later update steps were run.`
    )
}

export async function prepareToClose() {
  const { socket, host } = await localRuntime()
  if (!host?.methods.includes("mako:lifecycle-command")) return
  const { invokeRuntime } = await import("@mako/host/transport/connection")
  const { RuntimeDisconnectedError } = await import("@mako/host/contracts/host-connection")
  const client = randomUUID()
  const state = z
    .object({ operation: z.object({ kind: z.string() }) })
    .parse(await invokeRuntime(socket, client, "mako:lifecycle-state", []))
  if (state.operation.kind !== "idle" && state.operation.kind !== "error")
    throw new Error(
      "Mako already has a pending update or restart. Cancel it in Settings > Updates before continuing here."
    )
  console.log(
    "Asking Mako to close after active agents finish. Queued work and requests for input are allowed to finish first."
  )
  const result = z
    .object({
      operation: z.object({ kind: z.string(), message: z.string().optional() }),
    })
    .parse(
      await invokeRuntime(socket, client, "mako:lifecycle-command", [
        { kind: "wait", action: "quit" },
      ])
    )
  if (result.operation.kind === "error")
    throw new Error(result.operation.message ?? "Mako could not close safely.")
  // The host's own lifecycle state, or null once it is leaving. Between the
  // probe and the call the host can begin its close and answer with a typed
  // disconnect; that is the quit we asked for, not a failure to report.
  const read = async () => {
    const current = await localRuntime()
    if (!current.host) return null
    if (current.host.instanceId !== host.instanceId)
      throw new Error(
        "The shared host changed while waiting. Nothing was installed."
      )
    let state
    try {
      state = await invokeRuntime(socket, client, "mako:lifecycle-state", [])
    } catch (error) {
      if (error instanceof RuntimeDisconnectedError) return null
      throw error
    }
    return z
      .object({
        operation: z.object({
          kind: z.string(),
          action: z.string().optional(),
          message: z.string().optional(),
        }),
      })
      .parse(state)
  }
  return {
    async check() {
      const state = await read()
      if (!state) {
        // Socket disappearance alone is not process exit. Use the same guarded
        // cleanup as the in-app installer before waiting on orphaned helpers.
        const { stopExitedHostHelpers } = await import("@mako/host/application/local-update-installer")
        await stopExitedHostHelpers("/Applications/Mako.app", host.pid)
        return
      }
      if (state.operation.kind === "error")
        throw new Error(
          state.operation.message ?? "Mako could not close safely."
        )
      if (state.operation.action !== "quit")
        throw new Error(
          "The pending quit was cancelled or changed in Mako. Nothing was installed."
        )
    },
    async cancel() {
      const state = await read()
      if (
        state?.operation.kind === "waiting" &&
        state.operation.action === "quit"
      )
        await invokeRuntime(socket, client, "mako:lifecycle-command", [
          { kind: "cancel" },
        ])
    },
  }
}

export async function verifyStarted(candidate) {
  const expected = z
    .object({ makoBuild: z.object({ id: z.string() }) })
    .parse(readLocalAppMetadata(candidate)).makoBuild.id
  const { invokeRuntime } = await import("@mako/host/transport/connection")
  const { RuntimeDisconnectedError } = await import("@mako/host/contracts/host-connection")
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const { host, socket } = await localRuntime()
    if (host) {
      let state
      try {
        state = await invokeRuntime(
          socket,
          randomUUID(),
          "mako:installation-state",
          []
        )
      } catch (error) {
        // The new host answered its health probe and then closed that
        // connection; it is still coming up, so ask again.
        if (!(error instanceof RuntimeDisconnectedError)) throw error
        await delay(250)
        continue
      }
      const installed = z
        .object({ build: z.object({ id: z.string() }).nullable() })
        .parse(state)
      if (installed.build?.id !== expected)
        throw new Error(
          "Mako started a different host build. The update was installed, but startup was not verified."
        )
      process.kill(host.pid, 0)
      return
    }
    await delay(250)
  }
  throw new Error(
    "The update was installed, but its shared host did not start. The previous app is retained; do not run another build to diagnose this."
  )
}

/**
 * From here on, this checkout's own packages load from their source as it is
 * now, never from what packages/<name>/dist held when it was last compiled
 * (workspace-source.mjs). The CLI's first step, before it imports any.
 */
export const useCheckoutSource = () => useWorkspaceSource(project)

async function main() {
  useCheckoutSource()
  const args = process.argv.slice(2)
  assert.ok(
    args.every((arg) => arg === "--check" || arg === "--help"),
    "Use npm run update:local, optionally with -- --check or -- --help."
  )
  if (args.includes("--help")) {
    console.log(
      "npm run update:local\n\nFetches origin and, when this checkout is on the branch that tracks it, behind it and without uncommitted changes, offers to fast-forward it first; otherwise builds it as it is and says why, naming every uncommitted file the build takes (tracked changes and untracked files alike); the installed app records them, and Settings › Maintenance lists them. Stops when the installed app already carries that revision. Runs npm install first when node_modules doesn't hold what package-lock.json lists, unless package.json or package-lock.json has uncommitted changes. Builds a locally signed Mako, asks before installing, waits for Mako to close safely, installs, and reopens it. Never force-stops agents. Refuses to build when the disk is short of space, and removes the build output when it finishes.\n\n--check  Verify signer selection and report the installed build and running processes without building or installing."
    )
    return
  }
  assert.equal(process.platform, "darwin", "Local updating is macOS-only")
  const identity = await selectLocalSigner({
    project,
    installed: "/Applications/Mako.app",
    requested: process.env.MAKO_LOCAL_SIGNING_IDENTITY,
  })
  const installed = await buildOf("/Applications/Mako.app")
  if (args.includes("--check")) {
    console.log(
      JSON.stringify(
        { identity, installed, runningPids: await runningProcesses(), changed: false },
        null,
        2
      )
    )
    return
  }
  assert.ok(
    process.stdin.isTTY && process.stdout.isTTY,
    "Run npm run update:local in an interactive terminal so you can confirm installation."
  )
  const release = join(project, "release")
  await mkdir(release, { recursive: true })
  const swept = await sweepLocalUpdates({ release })
  if (swept.length)
    console.log(
      `Removed ${swept.length} build ${swept.length === 1 ? "output" : "outputs"} earlier updates left in ${release}.`
    )
  const output = await mkdtemp(join(release, OUTPUT_PREFIX))
  await writeFile(join(output, OWNER_FILE), String(process.pid))
  const abort = new AbortController()
  const cancel = () => abort.abort()
  process.once("SIGINT", cancel)
  const question = async (prompt) => {
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    terminal.once("SIGINT", cancel)
    try {
      return (await terminal.question(prompt, { signal: abort.signal })).trim()
    } finally {
      terminal.close()
    }
  }
  try {
    await updateLocal(
      { project, output, identity },
      {
        say: console.log,
        source: async () => {
          if (installed) console.log(await buildLine("Installed", installed))
          return prepareSource({
            project,
            installed: installed && { revision: installed.revision, dirty: installed.dirty },
            say: console.log,
            ask: async (prompt) => /^(?:y(?:es)?)?$/i.test(await question(prompt)),
          })
        },
        packages: () =>
          prepareDependencies({
            project,
            say: console.log,
            signal: abort.signal,
            run: (args, signal) => runStep("npm", args, {}, signal),
          }),
        uncommitted: () => readCheckoutUncommitted(project),
        built: buildOf,
        ensureSpace: async () => {
          // The build compiles in place and packages one app; it copies no checkout.
          const { ensureBuildSpace } =
            await import("@mako/host/application/local-updates")
          await ensureBuildSpace(release, 0)
        },
        remove: removeOutput,
        run: (command, args, env) => runStep(command, args, env, abort.signal),
        verify: resolveLocalIdentity,
        verifyStarted,
        confirm: async () =>
          /^y(?:es)?$/i.test(
            await question(
              "Install this build once agents finish? The previous app will be kept. [y/N] "
            )
          ),
        prepareToClose: () => {
          abort.signal.throwIfAborted()
          return prepareToClose()
        },
        reserveReplacement: async () => {
          const { reserveHostReplacement } =
            await import("@mako/host/application/local-update-installer")
          return reserveHostReplacement((await localRuntime()).socket)
        },
        running: runningProcesses,
        wait: () => delay(2000, undefined, { signal: abort.signal }),
      }
    )
  } finally {
    process.removeListener("SIGINT", cancel)
  }
}

/**
 * Say why the update stopped, and the command that fixes it on a line of its
 * own to copy when there is one. Imports nothing: a failure to load a module
 * must not fail again here.
 */
export function reportFailure(error, print = console.error) {
  print(error instanceof Error ? error.message : "Local update failed.")
  const fix = dependencyFix.safeParse(error)
  if (fix.success) print(`\n  ${fix.data.command}\n`)
}
/** A DependencyInstallError, known by its name and command rather than its class, which would need its module. */
const dependencyFix = z.object({ name: z.literal("DependencyInstallError"), command: z.string() })

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main().catch((error) => {
    reportFailure(error)
    process.exitCode = 1
  })
}
