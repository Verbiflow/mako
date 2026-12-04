import assert from "node:assert/strict"
import { test } from "node:test"
import { mlDsa65Key, mlDsa65Verify, newMlDsa65Pkcs8 } from "../dist/ml-dsa.js"

const bytes = new TextEncoder().encode("device trust")
const context = new TextEncoder().encode("test device context")
const unavailable = () => { throw new Error("This builtin operation is unavailable.") }

/** A compatibility builtin with only the specified operations missing; other builtins keep their real behavior. */
async function partial(overrides, work) {
  const own = process.getBuiltinModule
  const native = own("node:crypto")
  process.getBuiltinModule = (name) => name === "node:crypto" ? { ...native, ...overrides } : own(name)
  try {
    return await work()
  } finally {
    process.getBuiltinModule = own
  }
}

test("native ML-DSA operations emit no experimental warning", async () => {
  const warnings = []
  const warned = (warning) => warnings.push(warning)
  process.on("warning", warned)
  try {
    const key = await mlDsa65Key(newMlDsa65Pkcs8())
    const signature = await key.sign(bytes, context)
    assert.equal(await mlDsa65Verify(key.spki, signature, bytes, context), true)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(warnings.filter((warning) => warning.name === "ExperimentalWarning"), [])
  } finally {
    process.off("warning", warned)
  }
})

test("a builtin without private-key import falls back to the same WebCrypto key", async () => {
  const pkcs8 = newMlDsa65Pkcs8()
  const native = await mlDsa65Key(pkcs8)
  const key = await partial({ createPrivateKey: unavailable }, () => mlDsa65Key(pkcs8))
  assert.deepEqual(key.spki, native.spki)
  assert.equal(await mlDsa65Verify(native.spki, await key.sign(bytes, context), bytes, context), true)
})

test("a builtin that imports keys but cannot sign falls back at the signing operation", async () => {
  const pkcs8 = newMlDsa65Pkcs8()
  const key = await partial({ sign: unavailable }, () => mlDsa65Key(pkcs8))
  pkcs8.fill(0)
  for (let n = 0; n < 2; n++) {
    const signature = await key.sign(bytes, context)
    assert.equal(await mlDsa65Verify(key.spki, signature, bytes, context), true)
    assert.equal(await mlDsa65Verify(key.spki, signature, bytes, new TextEncoder().encode("other context")), false)
  }
  await assert.rejects(key.sign(bytes, new Uint8Array(256)))
})

test("a partial public-key or verification operation uses WebCrypto", async () => {
  const key = await mlDsa65Key(newMlDsa65Pkcs8())
  const signature = await key.sign(bytes, context)
  for (const overrides of [{ createPublicKey: unavailable }, { createPublicKey: () => ({ asymmetricKeyType: "" }) }, { verify: unavailable }]) {
    await partial(overrides, async () => {
      assert.equal(await mlDsa65Verify(key.spki, signature, bytes, context), true)
      assert.equal(await mlDsa65Verify(key.spki, signature, new Uint8Array([1]), context), false)
      assert.equal(await mlDsa65Verify(key.spki, signature, bytes, new Uint8Array(256)), false)
    })
  }
})

test("malformed inputs and other key algorithms stay refused through fallback", async () => {
  const native = process.getBuiltinModule("node:crypto")
  const other = native.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "der" })
  const key = await mlDsa65Key(newMlDsa65Pkcs8())
  const signature = await key.sign(bytes, context)
  await partial({ createPrivateKey: unavailable, createPublicKey: unavailable }, async () => {
    await assert.rejects(mlDsa65Key(new Uint8Array([1, 2, 3])))
    await assert.rejects(mlDsa65Key(new Uint8Array(other)))
    assert.equal(await mlDsa65Verify(new Uint8Array([1]), signature, bytes, context), false)
    assert.equal(await mlDsa65Verify(key.spki, signature.subarray(1), bytes, context), false)
    const tampered = signature.slice()
    tampered[0] ^= 1
    assert.equal(await mlDsa65Verify(key.spki, tampered, bytes, context), false)
  })
})

test("an ordinary negative native verification is final", async () => {
  const key = await mlDsa65Key(newMlDsa65Pkcs8())
  const signature = await key.sign(bytes, context)
  await partial({ verify: () => false }, async () => {
    assert.equal(await mlDsa65Verify(key.spki, signature, bytes, context), false)
  })
})
