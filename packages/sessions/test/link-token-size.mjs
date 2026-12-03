import assert from "node:assert/strict"
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto"
import { LineAssembler, parseDaemonRequest } from "../dist/daemon-wire.js"
import { RecordsLinkSchema } from "../dist/record-sync.js"

// Connection JWTs remain opaque to the daemon. Exercise the wire with a real ML-DSA-65 compact JWS:
// its signature alone is 3,309 bytes, and the previous 4 KiB link limit refused it before any sync could start.
const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-65")
const json = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
const now = Math.floor(Date.now() / 1000)
const input = `${json({ alg: "ML-DSA-65", kid: "test-12345678", typ: "JWT" })}.${json({
  sub: randomUUID(), did: randomUUID(), dkd: "desktop", ent: ["cloud", "devices"],
  iss: "mako:test", aud: "mako:test:connect", iat: now, exp: now + 300,
})}`
const signature = sign(null, Buffer.from(input), privateKey)
assert.equal(signature.length, 3_309)
assert.equal(verify(null, Buffer.from(input), publicKey, signature), true)
const authorization = `Bearer ${input}.${signature.toString("base64url")}`
assert.ok(authorization.length > 4_096 && authorization.length < 8_192)
const link = { id: "test-link", base: "https://gateway.example/v1/records", authorization, renewAt: now * 1000 }
assert.deepEqual(RecordsLinkSchema.parse(link), link)

const frames = [
  ...["records", "copies", "originals"].map((op) => ({ op })),
  { op: "send-records", paths: ["/test/session"] },
  { op: "receive-records", sessions: [], installed: {} },
  { op: "stage-records", sessions: [] },
  { op: "copy-page", harness: "codex", nativeId: "test-session", limit: 10 },
]
for (const frame of frames) {
  const request = { id: 1, ...frame, link }
  const bytes = Buffer.from(`${JSON.stringify(request)}\n`)
  const assembler = new LineAssembler(16_384)
  const lines = []
  for (let offset = 0; offset < bytes.length; offset += 127) {
    const part = assembler.push(bytes.subarray(offset, offset + 127))
    assert.ok(part)
    lines.push(...part)
  }
  assert.equal(lines.length, 1)
  const parsed = parseDaemonRequest(lines[0])
  assert.equal(parsed?.op, frame.op)
  assert.deepEqual(parsed?.link, link, `${frame.op} preserves the full connection credential`)
  for (const refused of ["", "x".repeat(8_193)]) {
    assert.equal(parseDaemonRequest(JSON.stringify({ ...request, link: { ...link, authorization: refused } })), null)
  }
}
assert.equal(RecordsLinkSchema.safeParse({ ...link, authorization: "x".repeat(8_192) }).success, true)
console.log("ML-DSA-sized links: all seven daemon operations preserve the signed token; empty and oversized credentials refused")
