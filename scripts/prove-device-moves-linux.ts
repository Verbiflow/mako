import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import type { JsonValue } from "@mako/host/contracts/json"
import { buildDeviceImage, exec, imagePlatform, removeDeviceImage } from "./lib/device-image.ts"

/**
 * Threads moving between a Mac and a Linux machine, live against a deployed cloud, from a checkout: builds the Linux
 * device image from this checkout's commit (`lib/device-image.ts`), then runs `prove-device-moves.ts` with a container of
 * it as the second device. What is proved, and what the report holds, is in that script's header; this one adds the
 * build, and removes what it built.
 *
 * It needs Docker, or OrbStack, running; this checkout installed (`npm ci`); and an account on that cloud to confirm two
 * device codes on, and to start one Thread from its web app. The image is for Docker's own system, so on Apple silicon
 * the container runs natively as arm64; `--platform linux/amd64` builds the x64 image, which runs there emulated.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-moves-linux.ts --cloud https://… --out <folder> \
 *     [--account cloud|free] [--relay-port <ignored>] [--keep-image] [--image <built>] [--skip-web] \
 *     [--platform linux/amd64|linux/arm64]
 *
 * `--image` runs an image already built (an earlier run's `--keep-image`, or `buildDeviceImage`), and keeps it.
 *
 * It prints `BUILD …` lines, then the proof's own `JOIN`, `STEP`, `WEB` and `DONE` lines, then `LINUX {"ok",…}`.
 */
const { values } = parseArgs({
  options: {
    cloud: { type: "string" },
    out: { type: "string" },
    account: { type: "string", default: "cloud" },
    "relay-port": { type: "string" },
    "keep-image": { type: "boolean", default: false },
    image: { type: "string" },
    "skip-web": { type: "boolean", default: false },
    platform: { type: "string" },
  },
})
if (!values.cloud || !values.out) throw new Error("--cloud and --out are required")
const out = resolve(values.out)
const say = (word: string, value: JsonValue) => console.log(`${word} ${JSON.stringify(value)}`)
const scratch = await mkdtemp(join(tmpdir(), "mako-device-moves-linux-"))
const began = performance.now()
let ok = false
let built: Awaited<ReturnType<typeof buildDeviceImage>> | undefined
try {
  built = values.image ? { image: values.image, commit: "", dirty: false, docker: "", platform: await imagePlatform(values.image), ms: 0 } : await buildDeviceImage("mako-device-proof", scratch, say, values.platform)
  ok = (await exec("npx", ["tsx", "--tsconfig", "tsconfig.scripts.json", "scripts/prove-device-moves.ts", "--cloud", values.cloud, "--out", out, "--image", built.image, "--account", values.account, ...(values["skip-web"] ? ["--skip-web"] : [])])) === 0
} finally {
  if (built && !values["keep-image"] && !values.image) await removeDeviceImage(built.image)
  await rm(scratch, { recursive: true, force: true })
  say("LINUX", { ok, image: built?.image ?? "", commit: built?.commit ?? "", dirty: built?.dirty ?? false, platform: built?.platform ?? "", account: values.account, buildMs: built?.ms ?? 0, ms: Math.round(performance.now() - began), report: join(out, "report.json"), ...(values["keep-image"] && built && { kept: built.image }) })
}
process.exit(ok ? 0 : 1)
