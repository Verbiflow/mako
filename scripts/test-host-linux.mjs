import { execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

/**
 * Item 1.1's Linux proof, from a built checkout: the image of
 * runtime/host/Dockerfile from scripts/linux-host/prepare.mjs's context, its
 * harnesses installed by the host while it builds, then
 * scripts/linux-host/prove.mjs in a container of it, with the network a
 * machine has and no account. `npm run test:host-linux` builds first.
 * `--measure` then runs scripts/measure-host.mjs on the installed host in a
 * fresh container, for the Linux column of the host design's performance table.
 * The image is x64, emulated on another machine.
 *
 * `--driver <dir>` builds with the computer-use driver kept in that folder when it holds one (CI's cache, keyed by the
 * driver's pin and patch and the Dockerfile), and otherwise keeps the one this build made there: compiled from Cua's
 * source it was 405 s of a 10-minute run.
 *
 *   node scripts/test-host-linux.mjs [--evidence <dir>] [--measure] [--driver <dir>]
 */
const { values } = parseArgs({ options: { evidence: { type: "string" }, measure: { type: "boolean", default: false }, driver: { type: "string" } } })
const scratch = await mkdtemp(join(tmpdir(), "mako-host-linux-"))
const context = join(scratch, "context")
const evidence = resolve(values.evidence ?? join(scratch, "evidence"))
const platform = ["--platform", "linux/amd64"]
const image = "mako-host-linux:proof"

function step(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: "inherit" })
    child.once("error", fail)
    child.once("exit", (code, signal) => done(code ?? (signal ? 1 : 0)))
  })
}

if (await step(process.execPath, ["scripts/linux-host/prepare.mjs", `--output=${context}`])) process.exit(1)
await mkdir(evidence, { recursive: true })
// What the image was built from: the commit, whether it was dirty, every file's hash.
await copyFile(join(context, "manifest.json"), join(evidence, "manifest.json"))
const kept = values.driver && existsSync(join(values.driver, "bin", "cua-driver")) ? resolve(values.driver) : undefined
if (kept) await cp(kept, join(context, "driver-prebuilt"), { recursive: true })
console.log(kept ? `The computer-use driver from ${kept}` : "The computer-use driver built from source")
const built = await step("docker", ["build", ...platform, "-f", "runtime/host/Dockerfile", "--target", "proof", ...(kept ? ["--build-arg", "DRIVER=driver-prebuilt"] : []), "-t", image, context])
await rm(context, { recursive: true, force: true })
if (built) process.exit(1)
// What the driver stage left in /out is in the image where the system stage copied it: kept for the next build.
if (values.driver && !kept) {
  const folder = resolve(values.driver)
  const container = await new Promise((done, fail) => execFile("docker", ["create", ...platform, image], (error, out) => (error ? fail(error) : done(out.trim()))))
  try {
    await mkdir(join(folder, "bin"), { recursive: true })
    if (await step("docker", ["cp", `${container}:/usr/local/bin/cua-driver`, join(folder, "bin", "cua-driver")])) process.exit(1)
    if (await step("docker", ["cp", `${container}:/usr/local/share/doc/cua-driver/.`, join(folder, "doc")])) process.exit(1)
  } finally {
    await step("docker", ["rm", container])
  }
}
// The image's user writes the evidence.
await chmod(evidence, 0o777)
// With the device container's profiles (docs/linux-device.md): Docker's defaults refuse Chromium's sandbox and Codex's
// their namespaces. Docker ignores the AppArmor one where it has no AppArmor; elsewhere it's loaded first, as CI does.
const security = ["--security-opt", "seccomp=runtime/host/device-seccomp.json", "--security-opt", "apparmor=mako-device"]
const code = await step("docker", ["run", "--rm", "--init", ...platform, ...security, "-v", `${evidence}:/evidence`, image])
const result = await readFile(join(evidence, "result.json"), "utf8").then(JSON.parse, () => undefined)
console.log(`\n${result ? `Linux proof ${result.status} on ${result.machine.arch}, Node ${result.machine.node}` : "The proof wrote no result"}; evidence in ${evidence}`)
const proved = code || (result?.status === "passed" ? 0 : 1)
const measured = values.measure && !proved
  ? await step("docker", ["run", "--rm", "--init", ...platform, "-v", `${evidence}:/evidence`, "-w", "/opt/mako/proof/measure", "--entrypoint", "node", image,
      "scripts/measure-host.mjs", "--program", "/opt/mako/packages/host/dist/mako-host.js", "--out", "/evidence/measure.json"])
  : 0
process.exitCode = proved || measured
