import assert from "node:assert/strict"
import { SlotFolders, sameClone } from "@mako/host/conversations/slot-folders"
import { MachineWorkspace } from "@mako/host/usage/machine-workspace"
import { AgentMessageSchema } from "@mako/host/contracts/machine-agent"

/**
 * A Thread moved to a slot on a person's own Linux machine lives in the slot's clone, not at its folder on the Mac it
 * came from (`SlotFolders`): every move call's folder is read as the slot's, sessions open there, and what a slot
 * can't take yet (other repositories, a carry, a harness that only resumes in its own folder) refuses before the Mac
 * lets the Thread go. Where the agent said no folder (a cloud machine, which makes the Mac's path), nothing changes.
 */

const mac = "/Users/ada/work/app"
const slot = "/home/ada/.mako-host/slots/s-0123456789abcdef/work/ada/app"
const move = "8f3c2c1e-2b7a-4f0e-9a51-0c2f6a3b9d11"
const conversationId = "5b0e9c55-3b7d-4c3a-8d0f-7a7c4e1f2a90"
const checkpoint = { version: 1 as const, head: "a".repeat(40), index: "b".repeat(40), work: "c".repeat(40), sha256: "d".repeat(64), bytes: 10 }
const elsewhere = new Set(["claude", "codex"])

const workspace = new MachineWorkspace(() => false)
const folders = new SlotFolders(
  () => (workspace.made?.asked ? { asked: workspace.made.asked, path: workspace.made.path } : undefined),
  async () => {
    const settled = await workspace.settled()
    return "path" in settled && settled.asked ? { asked: settled.asked, path: settled.path } : undefined
  },
  (harness) => elsewhere.has(harness),
)

// The ready waits for the agent's clone, then names the slot's folder.
const ready = folders.ready({ folder: mac, harnesses: ["claude"] })
workspace.opened(slot, mac)
assert.deepEqual(await ready, { folder: slot, harnesses: ["claude"] })
assert.equal(folders.takesCarry(), false, "its ready says it takes no carry, so the Mac sends the checkout alone")
await assert.rejects(folders.ready({ folder: mac, repositories: [{ path: "/Users/ada/work/lib", url: "https://github.com/ada/lib" }] }), /several repositories/)

// The stage, the arrival and its sessions' folders, the way back and its follow: the slot's, below it too.
assert.equal((await folders.stage({ move, folder: mac, checkpoint, sessions: [{ harness: "claude", nativeId: "n-1" }] })).folder, slot)
const arrival = await folders.arrive({ move, folder: mac, checkpoint, sessions: [{ harness: "claude", nativeId: "n-1", open: { conversationId, cwd: `${mac}/packages/web` } }, { harness: "codex", nativeId: "n-2" }] })
assert.equal(arrival.folder, slot)
assert.equal(arrival.sessions[0]?.open?.cwd, `${slot}/packages/web`)
assert.equal(arrival.sessions[1]?.open, undefined)
assert.equal((await folders.arrive({ move, folder: "/Users/ada/work/application", checkpoint, sessions: [{ harness: "claude", nativeId: "n-1" }] })).folder, "/Users/ada/work/application", "a folder that only begins with the same letters isn't below it")
await assert.rejects(folders.arrive({ move, folder: mac, checkpoint, sessions: [{ harness: "grok-old", nativeId: "n-3" }] }), /grok-old can't resume a session in another folder/)
await assert.rejects(folders.arrive({ move, folder: mac, checkpoint, sessions: [{ harness: "claude", nativeId: "n-1" }], carry: { sha256: "e".repeat(64), bytes: 1 } }), /no carry/)
const back = await folders.depart({ move, folder: mac, conversations: [conversationId], device: conversationId, carry: true })
assert.equal(back.folder, slot)
assert.equal("carry" in back, false, "nothing came with it, so nothing goes back with it")
assert.equal((await folders.follow({ folder: mac })).folder, slot)
assert.equal(folders.here(`${mac}/src`), `${slot}/src`, "a tab begun in the cloud starts in the slot's folder")
assert.equal(folders.here("/tmp/elsewhere"), "/tmp/elsewhere")

// A cloud machine's agent names no folder: its clone is at the Mac's path, and every call goes on as it came.
const cloud = new MachineWorkspace(() => false)
cloud.opened(mac)
const same = new SlotFolders(() => (cloud.made?.asked ? { asked: cloud.made.asked, path: cloud.made.path } : undefined), async () => undefined, () => false)
assert.equal((await same.follow({ folder: mac })).folder, mac)
assert.equal(same.takesCarry(), true)
assert.equal((await same.arrive({ move, folder: mac, checkpoint, sessions: [{ harness: "grok-old", nativeId: "n-3" }] })).folder, mac)

// The agent's word: `folder` beside `path`, absent on a cloud machine.
assert.deepEqual(AgentMessageSchema.parse({ type: "workspace", path: slot, folder: mac }), { type: "workspace", path: slot, folder: mac })
assert.deepEqual(AgentMessageSchema.parse({ type: "workspace", path: mac }), { type: "workspace", path: mac })
assert.throws(() => AgentMessageSchema.parse({ type: "workspace", path: slot, folder: "relative" }))

// A lost machine's save names the clone of the slot that ran it; the slot after it has the same clone in its own.
const before = "/home/ada/.mako-host/slots/s-0123456789abcdef/work/ada/app"
const after = "/home/ada/.mako-host/slots/s-fedcba9876543210/work/ada/app"
assert.equal(sameClone(before, after), after)
assert.equal(sameClone(`${before}/packages`, after), `${after}/packages`)
assert.equal(sameClone(mac, after), mac, "a folder that's no slot's stays as it is")
assert.equal(sameClone(before, undefined), before)

console.log("slot folders: ok")
