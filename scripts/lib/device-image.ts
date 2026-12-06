import { execFile, spawn } from "node:child_process"
import { join } from "node:path"
import { promisify } from "node:util"
import type { JsonValue } from "@mako/host/contracts/json"

/**
 * The Linux device image a live proof runs as a person's Linux machine: the `device` stage of `runtime/host/Dockerfile`,
 * built from the context `scripts/linux-host/prepare.mjs` writes of this checkout after `npm run build:control-runtime`
 * (its packages as built, and the media tools' pinned source archives, downloaded once into the checkout). Named
 * `<name>:<commit>`; uncommitted changes to tracked files go into the image too, and it then says `dirty`. Docker or
 * OrbStack must be running. The image is for Docker's own system unless `platform` names the other (`linux/amd64` or
 * `linux/arm64`): on Apple silicon `linux/amd64` runs emulated, under Rosetta or QEMU.
 */
export type DeviceImage = { image: string; commit: string; dirty: boolean; docker: string; platform: DevicePlatform; ms: number }

export type DevicePlatform = "linux/amd64" | "linux/arm64"

/** A `--platform` as given on a command line, or Docker's own system when none was. */
export async function devicePlatform(given: string | undefined): Promise<DevicePlatform> {
  if (given === "linux/amd64" || given === "linux/arm64") return given
  if (given !== undefined) throw new Error(`--platform is linux/amd64 or linux/arm64, not ${given}`)
  const arch = (await run("docker", ["info", "--format", "{{.Architecture}}"])).stdout.trim()
  return arch === "aarch64" || arch === "arm64" ? "linux/arm64" : "linux/amd64"
}

/** The platform an image already built is for, as `docker run --platform` takes it. */
export async function imagePlatform(image: string): Promise<DevicePlatform> {
  return devicePlatform((await run("docker", ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image])).stdout.trim())
}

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
export async function buildDeviceImage(name: string, scratch: string, say: (word: string, value: JsonValue) => void, given?: string): Promise<DeviceImage> {
  const docker = await run("docker", ["info", "--format", "{{.ServerVersion}}"]).then(({ stdout }) => stdout.trim(), () => undefined)
  if (!docker) throw new Error("Docker isn't running: start Docker or OrbStack, then run this again")
  const commit = (await run("git", ["rev-parse", "HEAD"])).stdout.trim()
  const dirty = (await run("git", ["status", "--porcelain", "--untracked-files=no"])).stdout.trim() !== ""
  const platform = await devicePlatform(given)
  const image = `${name}:${commit.slice(0, 12)}-${platform.slice("linux/".length)}`
  const began = performance.now()
  const built = async (what: string, command: string, args: string[]) => {
    const at = performance.now()
    const code = await exec(command, args)
    say("BUILD", { step: what, ok: code === 0, ms: Math.round(performance.now() - at) })
    if (code !== 0) throw new Error(`${what} failed (${command} ended ${code})`)
  }
  say("BUILD", { step: "start", docker, commit, dirty, image, platform })
  await built("the host and its packages", "npm", ["run", "-s", "build:control-runtime"])
  await built("the image's context", process.execPath, ["scripts/linux-host/prepare.mjs", "--output", join(scratch, "context")])
  await built("the device image", "docker", ["build", "--quiet", "--platform", platform, "-f", "runtime/host/Dockerfile", "--target", "device", "-t", image, join(scratch, "context")])
  return { image, commit, dirty, docker, platform, ms: Math.round(performance.now() - began) }
}

/** Removes the image, unless it's kept for another run. */
export async function removeDeviceImage(image: string): Promise<void> {
  await run("docker", ["rmi", image]).catch(() => undefined)
}
