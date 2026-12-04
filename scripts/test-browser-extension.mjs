import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { once } from "node:events"
import { WebSocket } from "ws"
import {
  ExtensionMessageSchema,
  NativeMessageDecoder,
} from "../packages/control-runtime/dist/browser-extension-protocol.js"
import { startBrowserNativeHost } from "../dist-electron/browser-native-host.js"
import { createServer } from "node:http"
import { FRAME_KEY_HEADER, FrameRecordReader } from "../packages/control-runtime/dist/preview-contracts.js"
import {
  applicationProduct,
  extensionBrowsers,
} from "../packages/control-runtime/dist/browser-extension-registration.js"
import {
  prepareBrowserExtension,
} from "@mako/host/control/browser-extension-setup"
import { chromiumProfileRoots } from "@mako/host/base/chromium-profiles"

const root = await mkdtemp(join(tmpdir(), "mako-extension-test-"))
const input = new PassThrough()
const output = new PassThrough()
const messages = []
const decoder = new NativeMessageDecoder(1024 * 1024)
output.on("data", (chunk) =>
  messages.push(...decoder.push(chunk).map(JSON.parse))
)
function frame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}
async function until(predicate) {
  for (let n = 0; n < 200; n++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("Timed out waiting for bridge message")
}
const bytes = frame({ hello: "split framing" })
const partial = new NativeMessageDecoder(100)
assert.deepEqual(partial.push(bytes.subarray(0, 2)), [])
assert.deepEqual(partial.push(bytes.subarray(2, 7)), [])
assert.deepEqual(partial.push(bytes.subarray(7)), ['{"hello":"split framing"}'])
assert.throws(() => new NativeMessageDecoder(1).push(bytes), /size limit/)
assert.equal(
  ExtensionMessageSchema.safeParse({
    kind: "hello",
    protocol: 1,
    profileId: "cd033952-8c01-4b96-a1b6-8295f595cdec",
    browser: "chrome",
    label: "Old profile",
  }).success,
  false
)
const home = join(root, "home")
const support = join(home, "Library", "Application Support")
const browserState = JSON.stringify({
  browser: { first_run_finished: true },
  profile: { info_cache: { Default: {} } },
})
await mkdir(join(support, "Aside"), { recursive: true })
await mkdir(join(support, "Vendor", "NewBrowser"), { recursive: true })
await mkdir(join(support, "ElectronApp"), { recursive: true })
await writeFile(join(support, "Aside", "Local State"), browserState)
await writeFile(
  join(support, "Vendor", "NewBrowser", "Local State"),
  browserState
)
await writeFile(
  join(support, "ElectronApp", "Local State"),
  JSON.stringify({ profile: { info_cache: { Default: {} } } })
)
await symlink(join(support, "Aside"), join(support, "LinkedBrowser"))
assert.deepEqual(await chromiumProfileRoots(support), [
  join(support, "Aside"),
  join(support, "Vendor", "NewBrowser"),
])
const appPath = join(root, "app")
await mkdir(join(appPath, "dist-browser-extension"), { recursive: true })
await writeFile(
  join(appPath, "dist-browser-extension", "manifest.json"),
  JSON.stringify({ key: "AA==" })
)
await prepareBrowserExtension(appPath, process.execPath, home)
for (const [profile, product] of [
  [join(support, "Aside"), "Aside"],
  [join(support, "Vendor", "NewBrowser"), "NewBrowser"],
]) {
  const nativeManifest = JSON.parse(
    await readFile(
      join(profile, "NativeMessagingHosts", "dev.mako.browser.json"),
      "utf8"
    )
  )
  assert.equal(nativeManifest.name, "dev.mako.browser")
  assert.match(
    await readFile(nativeManifest.path, "utf8"),
    new RegExp(`MAKO_BROWSER_PRODUCT='${product}'`)
  )
}
await assert.rejects(
  stat(join(support, "ElectronApp", "NativeMessagingHosts")),
  { code: "ENOENT" }
)
for (const protocol of [undefined, 0, 2]) {
  const wrongInput = new PassThrough()
  const wrongOutput = new PassThrough()
  const mismatchMessages = []
  const mismatchDecoder = new NativeMessageDecoder(1024 * 1024)
  wrongOutput.on("data", (chunk) =>
    mismatchMessages.push(...mismatchDecoder.push(chunk).map(JSON.parse))
  )
  const rejected = startBrowserNativeHost(root, wrongInput, wrongOutput)
  wrongInput.write(
    frame({
      kind: "hello",
      protocol,
      profileId: "cd033952-8c01-4b96-a1b6-8295f595cdec",
      family: "chromium",
      product: "Aside",
      label: "Aside",
    })
  )
  await assert.rejects(rejected, /disconnected/)
  assert.equal(mismatchMessages[0].kind, "incompatible")
  assert.equal(
    (await extensionBrowsers(root)).length,
    0,
    "Mismatched protocol never publishes a controllable endpoint"
  )
}
const starting = startBrowserNativeHost(root, input, output)
input.write(
  frame({
    kind: "hello",
    protocol: 1,
    profileId: "cd033952-8c01-4b96-a1b6-8295f595cdec",
    family: "chromium",
    product: "Aside",
    label: "Aside profile",
  })
)
const host = await starting
const sockets = []
try {
  const registration = JSON.parse(await readFile(host.registration, "utf8"))
  assert.equal(registration.id, "chromium:cd033952-8c01-4b96-a1b6-8295f595cdec")
  assert.match(host.registration, /chromium-cd033952-/)
  await writeFile(
    join(root, "chrome-cd033952-8c01-4b96-a1b6-8295f595cdec.json"),
    JSON.stringify(registration)
  )
  assert.equal(
    (await extensionBrowsers(root)).length,
    1,
    "old product-specific registration names are ignored"
  )
  input.write(frame({ kind: "profile-name", profileName: "Work" }))
  await until(
    async () =>
      JSON.parse(await readFile(host.registration, "utf8")).profileName ===
      "Work"
  )
  assert.equal((await extensionBrowsers(root))[0].name, "Aside · Work")
  // Brave reports Chrome's user agent and can launch Chrome's host manifest;
  // the application that launched the host names it.
  const brave = join(root, "brave")
  await mkdir(brave, { mode: 0o700 })
  await writeFile(
    join(brave, "chromium-cd033952-8c01-4b96-a1b6-8295f595cdec.json"),
    JSON.stringify({
      ...JSON.parse(await readFile(host.registration, "utf8")),
      product: "Chrome",
      name: "Chrome · Work",
      applicationPath: "/Applications/Brave Browser.app",
    })
  )
  const [listedBrave] = await extensionBrowsers(brave)
  assert.equal(listedBrave.name, "Brave Browser · Work")
  assert.equal(listedBrave.product, "Brave Browser")
  for (const [applicationPath, product] of [
    ["/opt/brave.com/brave/brave", "Brave Browser"],
    ["/snap/chromium/3120/usr/lib/chromium-browser/chrome", "Chromium"],
    ["/opt/google/chrome/chrome", "Google Chrome"],
    ["/opt/microsoft/msedge/msedge", "Microsoft Edge"],
    ["/usr/lib/unknown-browser/browser", undefined],
  ])
    assert.equal(applicationProduct(applicationPath), product, applicationPath)
  assert.equal((await stat(root)).mode & 0o777, 0o700)
  assert.equal((await stat(host.registration)).mode & 0o777, 0o600)
  for (const options of [
    { origin: "https://attacker.invalid" },
    { endpoint: registration.endpoint + "wrong" },
  ]) {
    const rejected = new WebSocket(
      options.endpoint ?? registration.endpoint,
      options
    )
    await assert.rejects(once(rejected, "open"), /401/)
  }
  for (let n = 0; n < 2; n++) {
    const socket = new WebSocket(registration.endpoint)
    sockets.push(socket)
    await once(socket, "open")
    socket.send(JSON.stringify({ id: 1, method: "Target.getTargets" }))
  }
  await until(() => messages.filter((m) => m.kind === "request").length === 2)
  const requests = messages.filter((m) => m.kind === "request")
  assert.notEqual(requests[0].client, requests[1].client)
  const received = sockets.map(() => [])
  sockets.forEach((socket, index) =>
    socket.on("message", (data) => received[index].push(JSON.parse(data)))
  )
  input.write(
    frame({
      kind: "response",
      client: requests[1].client,
      id: 1,
      result: { proof: "second" },
    })
  )
  await until(() => received[1].length === 1)
  assert.deepEqual(received[0], [])
  assert.equal(received[1][0].result.proof, "second")
  input.write(
    frame({
      kind: "response",
      client: requests[1].client,
      id: 1,
      result: { proof: "replay" },
    })
  )
  // A tab's screencast frames go to the host's frame server as well, from here, when the host taps its session.
  const framesSocket = join(root, "frames.sock")
  const posted = []
  let producerKey, producerEnded = false
  const framesServer = createServer((request, response) => {
    producerKey = request.headers[FRAME_KEY_HEADER]
    const reader = new FrameRecordReader()
    request.on("data", (chunk) => posted.push(...reader.push(new Uint8Array(chunk))))
    request.on("end", () => { producerEnded = true; response.end() })
  })
  await new Promise((resolve) => framesServer.listen(framesSocket, resolve))
  const key = "k".repeat(32)
  sockets[1].send(JSON.stringify({ id: 2, method: "Mako.tapScreencast", params: { sessionId: "S1", socket: framesSocket, stream: "stream-0001", key } }))
  await until(() => received[1].some((m) => m.id === 2))
  assert.deepEqual(received[1].find((m) => m.id === 2), { id: 2, result: {} }, "The native host answers its own tap")
  assert.equal(messages.filter((m) => m.kind === "request" && m.command.method === "Mako.tapScreencast").length, 0,
    "and never passes it to the browser")
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])
  const screencast = (sessionId) => frame({
    kind: "event", client: requests[1].client, sessionId, method: "Page.screencastFrame",
    params: { sessionId: 7, data: jpeg.toString("base64"), metadata: { timestamp: 1_700_000_000.5, deviceWidth: 10, deviceHeight: 10, pageScaleFactor: 1, offsetTop: 0 } },
  })
  input.write(screencast("S1"))
  input.write(screencast("S2"))
  await until(() => posted.length === 1 && received[1].filter((m) => m.method === "Page.screencastFrame").length === 2)
  assert.equal(producerKey, key)
  assert.deepEqual([posted[0].capturedAt, Buffer.from(posted[0].jpeg)], [1_700_000_000_500, jpeg],
    "A tapped session's frame reaches the frame server as its JPEG and capture time; another session's doesn't")
  assert.equal(received[1].filter((m) => m.method === "Page.screencastFrame").length, 2, "and the host still gets every frame")
  sockets[1].send(JSON.stringify({ id: 3, method: "Mako.untapScreencast", params: { sessionId: "S1", stream: "stream-0001" } }))
  await until(() => producerEnded)
  input.write(screencast("S1"))
  await until(() => received[1].filter((m) => m.method === "Page.screencastFrame").length === 3)
  assert.equal(posted.length, 1, "An untapped session's frames stay with the host")
  framesServer.close()
  const closing = once(sockets[0], "close")
  sockets[0].close()
  await closing
  await until(() =>
    messages.some(
      (m) => m.kind === "disconnect" && m.client === requests[0].client
    )
  )
  assert.equal(received[1].filter((m) => m.id === 1).length, 1)
  await host.close()
  await assert.rejects(stat(host.registration), { code: "ENOENT" })
  console.log(
    "Browser extension native bridge: generic Chromium discovery and identity, framing limits, private registration, origin/secret rejection, per-client routing, screencast taps, replay suppression, disconnect and cleanup passed"
  )
} finally {
  sockets.forEach((socket) => socket.terminate())
  await host.close()
  input.destroy()
  output.destroy()
  await rm(root, { recursive: true, force: true })
}
