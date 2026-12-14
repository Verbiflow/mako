import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { MachineDeviceSchema, DeviceReceiptSchema, TicketedCommandSchema, DEVICE_CONTROL_BYTES, DEVICE_CONTROL_OP, DeviceControlCallSchema, deviceControlFits, deviceControlOperation, deviceControlReply, machineDeviceControlPath, machineDevicesPath } from "../dist/device-control.js"
import { Payload } from "../dist/payload.js"
import { problem } from "../dist/envelope.js"
import { DEVICE_CONTROL_LINK_VERSION, PROTOCOL_VERSION } from "../dist/version.js"

describe("a cloud Thread's operation on a device, relayed by the account", () => {
  const call = { device: "mac-id", caller: { thread: "t-1", label: "Checkout", tier: "full" }, command: { action: "exec", cmd: "ls" } }

  test("paths, the op and the link version", () => {
    assert.equal(machineDevicesPath("m 1"), "/v1/machines/m%201/devices")
    assert.equal(machineDeviceControlPath("m-1"), "/v1/machines/m-1/devices/control")
    assert.equal(DEVICE_CONTROL_OP, "host.control-remote")
    assert.equal(DEVICE_CONTROL_LINK_VERSION, 38)
  })

  test("a call is its device, its caller and a command naming its action; nothing else", () => {
    assert.deepEqual(DeviceControlCallSchema.parse(call), call)
    assert.equal(DeviceControlCallSchema.safeParse({ ...call, extra: 1 }).success, false)
    assert.equal(DeviceControlCallSchema.safeParse({ ...call, command: { cmd: "ls" } }).success, false)
    assert.equal(DeviceControlCallSchema.safeParse({ ...call, caller: { ...call.caller, tier: "root" } }).success, false)
    assert.equal(deviceControlFits(JSON.stringify(call)), true)
    assert.equal(deviceControlFits("x".repeat(DEVICE_CONTROL_BYTES + 1)), false)
  })

  test("delivered as the host's two arguments under the account's actor, never marked repeatable", () => {
    const operation = deviceControlOperation(call, { id: "op-1", target: { kind: "runtime", runtimeId: "d-mac-id" }, actor: { kind: "runtime", runtimeId: "gateway:cloud-1" }, correlationId: "c-1" })
    assert.equal(operation.op, DEVICE_CONTROL_OP)
    assert.equal(operation.v, PROTOCOL_VERSION)
    assert.deepEqual(operation.actor, { kind: "runtime", runtimeId: "gateway:cloud-1" })
    assert.equal(operation.repeatable, undefined, "a command may not be run twice by a retry")
    assert.deepEqual(JSON.parse(operation.input.text), { args: [{ kind: "value", value: call.caller }, { kind: "value", value: call.command }] })
  })

  test("the device's reply as the machine reads it", () => {
    assert.deepEqual(deviceControlReply(undefined), { ok: false, reason: "lost" })
    assert.deepEqual(deviceControlReply({ v: 1, id: "op-1", ok: true, value: Payload.encoded(JSON.stringify({ exitCode: 0 })) }), { ok: true, value: { exitCode: 0 } })
    assert.equal(deviceControlReply({ v: 1, id: "op-1", ok: false, problem: problem("owner-unavailable", "That device isn't connected", "c", "not-applied", { status: 503 }) }).reason, "offline")
    assert.equal(deviceControlReply({ v: 1, id: "op-1", ok: false, problem: problem("owner-unavailable", "no answer", "c", "unknown", { status: 503 }) }).reason, "lost")
    const refused = deviceControlReply({ v: 1, id: "op-1", ok: false, problem: problem("conflict", "Mac doesn't take calls from Threads elsewhere", "c", "not-applied", { status: 500 }) })
    assert.deepEqual(refused, { ok: false, reason: "failed", why: "Mac doesn't take calls from Threads elsewhere" })
    // The device's host refusing, as its thrown error reaches the account (`hostFailure`): the refusal, not a lost call.
    const denied = deviceControlReply({ v: 1, id: "op-1", ok: false, problem: problem("failed", "The host call failed", "c", "unknown", { detail: "Mac refused it (denied): The person didn't allow it." }) })
    assert.deepEqual(denied, { ok: false, reason: "failed", why: "Mac refused it (denied): The person didn't allow it." })
    assert.equal(deviceControlReply({ v: 1, id: "op-1", ok: false, problem: problem("restarting", "The host restarted while running the call", "c", "unknown", { status: 503 }) }).reason, "lost")
  })
})

test("a delivery ID is independent of the key, and a saved receipt cannot carry a command or its result", () => {
  const device = "00000000-0000-4000-8000-000000000001"
  const id = "a".repeat(43)
  const ticket = { id, device, expires: 123, key: "b".repeat(43), turn: { conversation: device, request: "r1" } }
  const command = { action: "exec", cmd: "true" }
  const wire = { action: "device-call", ticket, command }
  assert.deepEqual(TicketedCommandSchema.parse(wire), wire)
  for (const change of [{ key: "" }, { expires: -1 }, { id: "bad" }, { turn: {} }])
    assert.equal(TicketedCommandSchema.safeParse({ ...wire, ticket: { ...ticket, ...change } }).success, false)
  const receipt = { device, id, action: "exec", state: "unknown" }
  assert.deepEqual(DeviceReceiptSchema.parse(receipt), receipt)
  assert.equal(DeviceReceiptSchema.safeParse({ ...receipt, action: "mcp-call" }).success, true)
  for (const change of [{ command }, { output: "" }, { key: ticket.key }, { action: "exec something" }])
    assert.equal(DeviceReceiptSchema.safeParse({ ...receipt, ...change }).success, false)
})

test("a machine can read an older device list, and requires explicit consent for API runs", () => {
  const item = { id: "test", name: "studio", kind: "desktop" }
  assert.deepEqual(MachineDeviceSchema.parse(item), item)
  assert.equal(MachineDeviceSchema.parse({ ...item, apiRuns: true, operations: true }).apiRuns, true)
  assert.equal(MachineDeviceSchema.safeParse({ ...item, apiRuns: "true" }).success, false)
})
