import assert from "node:assert/strict"
import { test } from "node:test"
import type { Operation } from "@mako/protocol"
import { gatewayHostCalls, type GatewayCallLog } from "@mako/host/contracts/gateway-host-calls"
import { HostCallTimeoutError } from "@mako/host/contracts/host-connection"

/** A session whose calls never answer: each ends only when its signal does. */
function silentSession() {
  return {
    call: (_operation: Operation, signal?: AbortSignal) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
    }),
  }
}

function recorded() {
  const lines: Array<{ level: "warn" | "info"; message: string; fields: Record<string, string | number> }> = []
  const log: GatewayCallLog = {
    route: () => "direct",
    warn: (message, fields) => lines.push({ level: "warn", message, fields }),
    info: (message, fields) => lines.push({ level: "info", message, fields }),
  }
  return { log, lines }
}

const actor = { kind: "client", client: "desktop", deviceId: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40" } as const

function read(log: GatewayCallLog) {
  // SAFETY: the fake implements the one method `gatewayHostCalls` calls on a session.
  const calls = gatewayHostCalls(silentSession() as never, { runtimeId: "d-6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", actor, passive: true, log })
  return calls.call("mako:live-read", ["conversation", { kind: "snapshot" }])
}

test("a read its caller lets go is logged as cancelled, not as a read that timed out", async () => {
  const { log, lines } = recorded()
  const controller = new AbortController()
  const pending = read(log)(1, controller.signal)
  controller.abort()
  await assert.rejects(pending, HostCallTimeoutError)
  assert.deepEqual(lines.filter((line) => line.level === "warn"), [], "nothing was lost, so nothing is warned")
  const cancelled = lines.find((line) => line.message === "read cancelled")
  assert.equal(cancelled?.fields.outcome, "skipped")
  assert.equal(cancelled?.fields.reason, "cancelled")
})

test("a read whose deadline passes is still a warning that it timed out", async () => {
  const { log, lines } = recorded()
  await assert.rejects(read(log)(1, AbortSignal.timeout(10)), HostCallTimeoutError)
  const timedOut = lines.find((line) => line.message === "read timed out")
  assert.equal(timedOut?.level, "warn")
  assert.equal(timedOut?.fields.outcome, "lost")
  assert.equal(timedOut?.fields.reason, "timeout")
})
