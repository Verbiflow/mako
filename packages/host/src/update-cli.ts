import { randomUUID } from "node:crypto"
import { parseArgs } from "node:util"
import { PlaceUpdateSchema, type PlaceUpdate } from "./contracts/place-update.js"
import { errorMessage } from "./base/error-message.js"
import { appDataFolder, invokeRuntime, runtimeDataRoot, runtimeLocation, settleRuntime } from "./transport/index.js"

const USAGE = `Usage: mako-host update [--json]

Asks the running host for its update, as another of your devices' Update asks it (mako:place-update): it looks for one,
or takes the build a Mac that set this machine up laid out beside it, and installs it once no turn runs there, then
starts again on it. Nothing running is interrupted. Says how that stands: checking, downloading, installing, current,
unsupported or failed; --json says it as one line of JSON.

Exits 0 with an answer, 2 when no host is running, 1 when the host couldn't be asked.`

function said(update: PlaceUpdate): string {
  switch (update.kind) {
    case "checking":
      return "Looking for an update."
    case "downloading":
      return `Downloading ${update.version ?? "the update"}${update.progress === undefined ? "" : ` (${Math.round(update.progress)}%)`}.`
    case "installing":
      return `${update.version ?? "The update"} installs once no turn runs here, then the host starts again on it.`
    case "current":
      return `${update.version} is the newest.`
    case "unsupported":
    case "failed":
      return update.why
  }
}

export async function updateCommand(args: string[]): Promise<number> {
  let json: boolean
  try {
    const { values } = parseArgs({ args, options: { json: { type: "boolean", default: false }, help: { type: "boolean", default: false } } })
    if (values.help) {
      console.log(USAGE)
      return 0
    }
    json = values.json
  } catch (error) {
    console.error(`mako-host update: ${errorMessage({ error })}\n${USAGE}`)
    return 64
  }
  const socket = process.env.MAKO_WEB_SOCKET ?? runtimeLocation(runtimeDataRoot(appDataFolder(process.env), process.env)).socket
  try {
    const probe = await settleRuntime(socket, { timeoutMs: 5_000 })
    if (probe.state === "absent") {
      if (json) console.log(JSON.stringify({ kind: "failed", why: "No Mako host is running here." }))
      else console.error("mako-host update: no Mako host is running here")
      return 2
    }
    if (probe.state === "closing") throw new Error("The host is still closing.")
    const update = PlaceUpdateSchema.parse(await invokeRuntime(socket, randomUUID(), "mako:place-update", [], 1, { timeoutMs: 10 * 60_000 }))
    console.log(json ? JSON.stringify(update) : said(update))
    return 0
  } catch (error) {
    if (json) console.log(JSON.stringify({ kind: "failed", why: errorMessage({ error }) }))
    else console.error(`mako-host update: the host on ${socket}: ${errorMessage({ error })}`)
    return 1
  }
}
