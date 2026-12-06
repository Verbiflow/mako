import { execFile, spawn } from "node:child_process"
import { join } from "node:path"
import { promisify } from "node:util"
import type { JsonValue } from "@mako/host/contracts/json"

/**
 * The Linux device image a live proof runs as a person's Linux machine: the `device` stage of `runtime/host/Dockerfile`
 * for `linux/amd64`, built from the context `scripts/linux-host/prepare.mjs` writes of this checkout after
 * `npm run build:control-runtime` (its packages as built, and the media tools' pinned source archives, downloaded once
 * into the checkout). Named `<name>:<commit>`; uncommitted changes to tracked files go into the image too, and it then
 * says `dirty`. Docker or OrbStack must be running and able to run `linux/amd64` (emulated on Apple silicon).
 */
export type DeviceImage = { image: string; commit: string; dirty: boolean; docker: string; ms: number }

const run = promisify(execFile)

/** A command of the build, its output this process's own; resolves with how it exited. */
export function exec(command: string, args: string[]): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] })
    child.once("error", fail)
    child.once("exit", (code) => done(code ?? 1))
  })
}

/** Builds the image into `scratch/context`, printing a `BUILD {"step","ok","ms"}` line for each step through `say`. */
export async function buildDeviceImage(name: string, scratch: string, say: (word: string, value: JsonValue) => void): Promise<DeviceImage> {
  const docker = await run("docker", ["info", "--format", "{{.ServerVersion}}"]).then(({ stdout }) => stdout.trim(), () => undefined)
  if (!docker) throw new Error("Docker isn't running: start Docker or OrbStack, then run this again")
  const commit = (await run("git", ["rev-parse", "HEAD"])).stdout.trim()
  const dirty = (await run("git", ["status", "--porcelain", "--untracked-files=no"])).stdout.trim() !== ""
  const image = `${name}:${commit.slice(0, 12)}`
  const began = performance.now()
  const built = async (what: string, command: string, args: string[]) => {
    const at = performance.now()
    const code = await exec(command, args)
    say("BUILD", { step: what, ok: code === 0, ms: Math.round(performance.now() - at) })
    if (code !== 0) throw new Error(`${what} failed (${command} ended ${code})`)
  }
  say("BUILD", { step: "start", docker, commit, dirty, image })
  await built("the host and its packages", "npm", ["run", "-s", "build:control-runtime"])
  await built("the image's context", process.execPath, ["scripts/linux-host/prepare.mjs", "--output", join(scratch, "context")])
  await built("the device image", "docker", ["build", "--quiet", "--platform", "linux/amd64", "-f", "runtime/host/Dockerfile", "--target", "device", "-t", image, join(scratch, "context")])
  return { image, commit, dirty, docker, ms: Math.round(performance.now() - began) }
}

/** Removes the image, unless it's kept for another run. */
export async function removeDeviceImage(image: string): Promise<void> {
  await run("docker", ["rmi", image]).catch(() => undefined)
}
