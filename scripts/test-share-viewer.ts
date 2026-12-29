import assert from "node:assert/strict"
import { test } from "node:test"
import { SHARES_PATH, SHARE_STOPPED, sharedPath, sharedReadPath, sharePath, type SharedThread, type ShareListing } from "@mako/protocol/shares"
import { ShareAccessError, ShareReader, ShareStoppedError, VIEW_ONLY } from "../src/web-client/share/reader"
import { answerShareCall } from "../src/web-client/shares"
import type { Gateway } from "../src/web-client/gateway"

/**
 * A shared Thread's viewer (`src/web-client/share`): it reads only through its link's routes, signed in to nothing;
 * its transcript's reads go to the gateway naming no conversation (the gateway names the share's); every other call
 * is refused here; a file a turn made is drawn from its artifact by its content's hash, never asked of a device; and a
 * stopped share is said as stopped. And the person's share calls, answered by the account in a browser.
 */
const ORIGIN = "https://app.example.com"
const TOKEN = `s1-${"a".repeat(26)}-${"b".repeat(26)}`
const DIGEST = "c".repeat(64)
const thread: SharedThread = {
  title: "Fix the login page",
  harness: "codex",
  conversation: "conv-1",
  createdAt: "2026-12-09T10:00:00.000Z",
  asleep: false,
  artifacts: [{ id: `art_${"c".repeat(24)}`, kind: "image", label: "The login page", mime: "image/png", bytes: 120, sha256: DIGEST, turn: "req-1", url: `https://a2-x-y.example.app/art_${"c".repeat(24)}/login.png`, expires_at: "2026-12-09T11:00:00.000Z" }],
}

type Asked = { method: string; path: string; body: unknown }

function served(answers: (asked: Asked) => Response): Asked[] {
  const asked: Asked[] = []
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    assert.equal(url.origin, ORIGIN, "only the page's own origin")
    assert.equal(init?.credentials, "same-origin", "a viewer sends only this page's own sign-in, which a share for named people reads")
    const one = { method: init?.method ?? "GET", path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined }
    asked.push(one)
    return answers(one)
  }
  return asked
}

const json = <Value,>(value: Value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })

test("a viewer's transcript reads go to its link's route without a conversation; anything else is refused unsent", async () => {
  const asked = served((one) => (one.path === sharedPath(TOKEN) ? json(thread) : json({ blocks: [], kind: "snapshot" })))
  const reader = new ShareReader({ origin: ORIGIN, token: TOKEN })
  assert.deepEqual(await reader.read(), thread)
  await reader.bridge.liveRead("conv-1", { kind: "snapshot" })
  assert.deepEqual(asked.at(-1), { method: "POST", path: sharedReadPath(TOKEN), body: { channel: "mako:live-read", args: [{ kind: "snapshot" }] } }, "the share's conversation is the gateway's to name")
  const media = [{ callId: "show", path: "/tmp/chart.png", evidence: "shown" as const }]
  await reader.bridge.liveTurnMedia("another-conversation", media)
  assert.deepEqual(asked.at(-1)?.body, { channel: "mako:live-turn-media", args: [media] }, "only the gateway names the share's conversation")
  const before = asked.length
  await assert.rejects(reader.bridge.stopThread({ kind: "live", id: crypto.randomUUID(), requestId: crypto.randomUUID() }), { message: VIEW_ONLY })
  await assert.rejects(reader.bridge.keepMade("conv-1"), { message: VIEW_ONLY })
  await assert.rejects(reader.bridge.shareThread("conv-1"), { message: VIEW_ONLY })
  assert.equal(asked.length, before, "nothing but a read leaves the page")
})

test("a file a turn made is drawn from its artifact, found by the hash its host confirmed", async () => {
  served((one) => {
    if (one.path === sharedPath(TOKEN)) return json(thread)
    return json([{ kind: "kept", media: { path: "~/shots/login.png", file: "~/.mako/media/ab/login.png", digest: DIGEST, kind: "image", mimeType: "image/png", bytes: 120, width: 800, height: 600 } }, { kind: "dropped", reason: "No such file" }])
  })
  const reader = new ShareReader({ origin: ORIGIN, token: TOKEN })
  await reader.read()
  const checks = [{ callId: "c1", path: "~/shots/login.png", evidence: "shown" as const }, { callId: "c2", path: "~/gone.png", evidence: "wrote" as const }]
  const confirmed = await reader.bridge.resolveTurnMedia(checks)
  assert.equal(confirmed.length, 2)
  const file = await reader.bridge.readLiveFile("conv-1", "~/.mako/media/ab/login.png")
  assert.equal(file.previewUrl, thread.artifacts[0]!.url, "the artifact's URL on its grant, never the device's files")
  assert.equal(file.media, "image")
  assert.equal(file.width, 800)
  await assert.rejects(reader.bridge.readLiveFile("conv-1", "~/gone.png"), /wasn't kept/)
})

test("a stopped share is said as stopped, by its status or its problem's type, and nothing is read after", async () => {
  served(() => json({ type: `urn:mako:problem:${SHARE_STOPPED}`, title: "This share was stopped" }, 410))
  const reader = new ShareReader({ origin: ORIGIN, token: TOKEN })
  await assert.rejects(reader.read(), ShareStoppedError)
  assert.equal(reader.stopped, true)
  let reads = 0
  globalThis.fetch = async () => {
    reads++
    return json({})
  }
  await assert.rejects(reader.bridge.liveRead("conv-1", { kind: "snapshot" }), ShareStoppedError)
  assert.equal(reads, 0)
})

test("a share for named people: not signed in, the page offers to sign in; signed in as another, it says so", async () => {
  served(() => json({ type: "urn:mako:problem:share-sign-in", title: "Sign in to watch this Thread" }, 401))
  await assert.rejects(new ShareReader({ origin: ORIGIN, token: TOKEN }).read(), (error: Error) => error instanceof ShareAccessError && error.why === "signIn")
  served(() => json({ type: "urn:mako:problem:share-not-invited", title: "This Thread is shared with other people" }, 403))
  await assert.rejects(new ShareReader({ origin: ORIGIN, token: TOKEN }).read(), (error: Error) => error instanceof ShareAccessError && error.why === "other")
})

test("in a browser, the person's share calls are the account's routes", async () => {
  const share: ShareListing = { token: TOKEN, url: `${ORIGIN}/s/${TOKEN}`, conversation: "conv-1", thread: "t-1", title: "Fix", harness: "codex", audience: { kind: "link" }, createdAt: "2026-12-09T10:00:00.000Z" }
  const asked: Array<[string, string, unknown]> = []
  const gateway: Pick<Gateway, "rest"> = {
    rest: async <Body,>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: Body) => {
      asked.push([method, path, body])
      return method === "GET" ? { shares: [share] } : share
    },
  }
  assert.deepEqual(await answerShareCall(gateway, "mako:shares", []), [share])
  assert.deepEqual(await answerShareCall(gateway, "mako:share-thread", ["conv-1"]), share)
  assert.deepEqual(await answerShareCall(gateway, "mako:share-change", [TOKEN, { kind: "emails", emails: ["ada@example.com"] }]), share)
  assert.deepEqual(await answerShareCall(gateway, "mako:share-stop", [TOKEN]), share)
  assert.deepEqual(asked, [["GET", SHARES_PATH, undefined], ["POST", SHARES_PATH, { conversation: "conv-1" }], ["PATCH", sharePath(TOKEN), { audience: { kind: "emails", emails: ["ada@example.com"] } }], ["DELETE", sharePath(TOKEN), undefined]])
})

test("an output opens without reading a Thread or installing its history", async () => {
  const output = { file: "report.html", revision: 4, bytes: 72, expiresAt: "2030-01-01T00:00:00Z" }
  const asked = served(() => json(output))
  const reader = new ShareReader({ origin: ORIGIN, token: TOKEN })
  assert.deepEqual(await reader.open(), output)
  assert.equal(reader.thread, undefined)
  assert.deepEqual(asked.map(one => one.path), [sharedPath(TOKEN)])
})
