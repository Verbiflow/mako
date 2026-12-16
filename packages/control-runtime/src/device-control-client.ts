import { z } from "zod"
import { BrowserFault, BrowserFaultSchema } from "./contracts/browser-control.js"
import type { JsonObject, JsonValue } from "./json.js"

const reply = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.json() }),
  z.object({ ok: z.literal(false), fault: BrowserFaultSchema }),
]))

/** The person's other devices through the host that lent this session its control (`/devices`, `/device`). */
export type DeviceCall = (route: "devices" | "device", body: JsonObject, signal: AbortSignal) => Promise<JsonValue>

/** At most what one answer from another device carries back: a screenshot, a recording or a file inline. */
const DEVICE_REPLY_BYTES = 48 * 1024 * 1024

/**
 * Calls to the person's other devices, through the same private endpoint and grant as the browser's
 * (`MAKO_CONTROL_URL`, `MAKO_CONTROL_TOKEN`): the host resolves the device and forwards the call to its host.
 */
export function deviceControlClient(env: NodeJS.ProcessEnv = process.env): DeviceCall {
  return async (route, body, signal) => {
    const endpoint = env.MAKO_CONTROL_URL
    const token = env.MAKO_CONTROL_TOKEN
    if (!endpoint || !token)
      throw new BrowserFault({ code: "unavailable", message: "Your other devices are reached through a Mako task. Start or resume the task in Mako.", outcome: "not-dispatched" })
    const url = new URL(endpoint)
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw new Error("Mako control requires its private local endpoint")
    url.pathname = `/${route}`
    const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal })
    if (response.status === 401 || response.status === 403)
      throw new BrowserFault({ code: "unavailable", message: "This Mako control grant is no longer active. Resume the task in Mako.", outcome: "not-dispatched" })
    if (!response.ok)
      throw new BrowserFault({ code: "outcome-unknown", message: "The control service did not confirm the device result. Observe before acting again.", outcome: "unknown" })
    const text = await response.text()
    if (text.length > DEVICE_REPLY_BYTES)
      throw new BrowserFault({ code: "output-limit", message: "That device's answer was over 48 MB. Ask for a smaller result.", outcome: "unknown" })
    const value = reply.parse(JSON.parse(text))
    if (!value.ok) throw new BrowserFault(value.fault)
    return value.value
  }
}
