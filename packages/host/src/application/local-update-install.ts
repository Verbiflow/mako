import { fork, type ChildProcess } from "node:child_process"
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { physicalFiles } from "../base/physical-files.js"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { cloneFolder } from "@mako/lazy/clone-file"
import { verifyLocalCandidate, unregisterBundle } from "./local-updates.js"
import { resolveExecutable } from "../base/executable.js"
import { runtimeLocation } from "../transport/index.js"
import { APPLICATIONS_TARGET, desktopLaunchEnvironment, localInstallTarget, proofLaunchEnvironment } from "./local-update-installer.js"
import { sendToChild } from "@mako/sessions/child-input"

export async function prepareLocalInstall(
  candidate: { app: string; identity: string },
  receipt: string
) {
  const node = resolveExecutable("node")
  if (!node)
    throw new Error("Node.js is required to complete this local update.")
  const target = localInstallTarget()
  const installed = await lstat(target).catch(() => null)
  if (!installed?.isDirectory() || installed.isSymbolicLink())
    throw new Error(
      "Install Mako in /Applications before using in-app updates."
    )
  await mkdir(dirname(receipt), { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(dirname(target), ".mako-update-"))
  const app = join(staging, "Mako.app")
  // The app is over 800 MB. An ordinary copy wrote it all again for each update.
  await cloneFolder(candidate.app, app, await physicalFiles())
  const build = await verifyLocalCandidate(app, candidate.identity)
  const script = join(staging, "installer.mjs")
  await writeFile(script, await readFile(join(dirname(fileURLToPath(import.meta.url)), "local-update-installer.js")), { mode: 0o600 })
  await writeFile(join(staging, "local-update-startup.mjs"), await readFile(join(dirname(fileURLToPath(import.meta.url)), "local-update-startup.mjs")), { mode: 0o600 })
  const child = fork(
    script,
    [staging, candidate.identity, String(process.pid), receipt, build.id, runtimeLocation(dirname(dirname(receipt))).socket, target],
    {
      execPath: node,
      env: target === APPLICATIONS_TARGET ? desktopLaunchEnvironment(process.env) : proofLaunchEnvironment(process.env),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      detached: true,
    }
  )
  // A staging directory nothing resumed would sit in /Applications forever:
  // ~850 MB of dead bundle that LaunchServices can still register against the
  // installed app's bundle id.
  const abandon = async () => {
    await unregisterBundle(app)
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()
        reject(
          new Error("The installer did not become ready. Mako is still running.")
        )
      }, 70_000)
      child.once("message", (message) => {
        clearTimeout(timer)
        if (message === "ready") resolve()
        else reject(new Error("The installer returned an invalid response."))
      })
      child.once("error", (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once("exit", () => {
        clearTimeout(timer)
        reject(new Error("The installer exited before it was ready."))
      })
    })
  } catch (error) {
    await abandon()
    throw error
  }
  return installerControls(child, abandon)
}

export function installerControls(child: ChildProcess, abandon?: () => Promise<void>) {
  let dispatched = false
  return {
    install() {
      if (dispatched) return
      if (!child.connected)
        throw new Error("The prepared installer is no longer running.")
      // A send the channel refuses means the installer exited, which `exit` reports.
      sendToChild(child, "install").catch(() => {})
      dispatched = true
      child.unref()
    },
    cancel() {
      if (!dispatched) {
        child.kill()
        void abandon?.()
      }
    },
  }
}
