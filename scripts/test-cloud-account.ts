import { newKeyPair, softwareSigner } from "@mako/protocol/device-trust"
import { UnlistedProjectSigner } from "@mako/host/base/project-clone"
import { DesktopProjectRequestSchema, desktopGitSigned, signDesktopGit, type DesktopGitScope, type DesktopProjectRequest } from "@mako/protocol/desktop-git"
import type { PreferencesAccount } from "@mako/host/contracts/preferences"
import type { CloudFinStatus } from "@mako/protocol/cloud-fins"
import type { AccountEvent } from "@mako/protocol/account-events"
import { PROJECTLESS_READER } from "@mako/protocol/borrow"
/**
 * The desktop's Mako account against a fake cloud that speaks the gateway's
 * protocol: the loopback hand-off with PKCE, the encrypted credential, token
 * renewal over the open socket, reconnecting without a person ever seeing a
 * blip, being removed elsewhere, and, with the cloud entitlement, this Mac
 * served to the cloud as its runtime.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { monitorNetwork } from "@mako/host/base/network-watch"
import { timedByProgress } from "@mako/host/base/answer-progress"
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { Agent as HttpsAgent } from "node:https"
import { connect, createServer as createTcpServer, Socket } from "node:net"
import { createServer as createTlsServer, rootCertificates } from "node:tls"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import { test } from "./lib/test-share.ts"
import diagnosticsChannel from "node:diagnostics_channel"
import { setTimeout as delay } from "node:timers/promises"
import { Agent as UndiciAgent, getGlobalDispatcher, Pool, Response as UndiciResponse, fetch as undiciFetch, setGlobalDispatcher } from "undici"
import WebSocket, { WebSocketServer, type WebSocket as ServerSocket } from "ws"
import { z } from "zod"
import {
  CLOSE_CODES,
  CLOUD_PLACE_LINK_VERSION,
  PING,
  PONG,
  PROTOCOL_VERSION,
  Payload,
  QUIET_OTHERS_LINK_VERSION,
  QUIET_PROJECT_LINK_VERSION,
  QUIET_VERSION,
  type RuntimeFrame,
  SUBPROTOCOL,
  decodeClientFrame,
  decodeRuntimeFrame,
  encodeGatewayClientFrame,
  encodeGatewayFrame,
  offeredCredential,
  problem,
  serveRuntime,
  subprotocols,
  PROBE_ANSWER_MS,
  SILENT_WHILE_WORKING_MS,
  TREE_NOTICES_LINK_VERSION,
  sessionStream,
  LIVE_FORM,
  LIVE_FORM_PARAM,
  declaredNumbered,
  saidLiveForm,
} from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { DIRECT_LIVE_FORM, DirectRoutesSchema } from "@mako/protocol/direct-routes"
import { DirectWatchers, type DirectSink } from "@mako/host/transport/direct-server"
import { unreservedNumbers } from "@mako/host/base/update-numbers"
import { DIRECT_KEPT, KeptUpdates } from "@mako/host/transport/kept-updates"
import { DirectTailSchema } from "@mako/host/contracts/direct-routes"
import { certificateFingerprint, makeDirectCertificate } from "@mako/host/transport/direct-cert"
import { TREE_EDGES_PATH, TREE_NOTICES_PATH, noticeIdOf, type TreeEdge } from "@mako/protocol/tree-notices"
import { QuietNoteSchema, type QuietNote } from "@mako/protocol/handoff"
import { MOVE_REASON_MAX, MoveHandOverRequestSchema, MoveRefuseRequestSchema } from "@mako/protocol/moves"
import { AdmissionRefusedError, CloudRecoveryError, OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { HostStopping } from "@mako/host/base/host-stopping"
import { HandoffSchema, type Handoff } from "@mako/host/contracts/thread-execution"
import { accountEventClock, FileAccountEventCursors, memoryAccountEventCursors } from "@mako/host/usage/account-event-cursor"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { memorySecrets, secretGrantId } from "@mako/host/base/secrets"
import { ANSWER_CUT, CloudAccounts, sessionUrls, type CloudAccountOptions, type CloudRuntime } from "@mako/host/usage/cloud-account"
import { declareCloudAccountMethods } from "@mako/host/usage/cloud-account-methods"
import { CloudAccountError, cloudFailure, malformedForCloud, retryAfterMs, SignedOut } from "@mako/host/usage/cloud-failure"
import { ACCOUNT_USAGE_PATH } from "@mako/protocol/account-usage"
import { RequestTraces } from "@mako/host/usage/request-trace"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { HostJobs } from "@mako/host/base/host-jobs"
import { CloudSignInSync } from "@mako/host/harnesses/cloud-sign-ins"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import type { Machine } from "@mako/host/base/machine"
import type { CloudSignInsState } from "@mako/host/contracts/cloud-sign-ins"
import type { CloudAccount, CloudAccountState, CloudBrowserSession, CloudDevice } from "@mako/host/contracts/cloud-account"
import type { DiagnosticEvents } from "@mako/host/contracts/telemetry"
import type { CommitAuthor } from "@mako/host/contracts/github-authorship"
import { wrappedKey } from "@mako/host/base/data-key"
import { aesSealer, fileSecrets, type Secrets } from "@mako/host/base/secrets"
import { NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import type { WrappingKeys } from "@mako/host/base/wrapping-keys"
import { standInHolder, standInKeychain, standInWrapping } from "./lib/stand-in-keychain.ts"
import { ranOut } from "./lib/ran-out.ts"

const scratch = await mkdtemp(join(tmpdir(), "mako-cloud-account-"))
after(() => rm(scratch, { recursive: true, force: true }))

/** The stand-in keychain the host's wrapping key is kept in, and one that can't be asked. */
const login = standInKeychain()
const shut = standInKeychain()
shut.open = false
const keychain = standInWrapping(login, "helper")
const noKeychain = standInWrapping(shut, "helper")
/** The host's store, under the stand-in keychain; each test's Mac keeps its sign-in under its own name. */
const vault = join(scratch, "secrets")
const secrets = (wrapping: WrappingKeys = keychain) => fileSecrets(vault, aesSealer(wrappedKey(join(vault, "data-key"), { wrapping, safeStorage: NO_SAFE_STORAGE, migrate: false })))
const recordPath = (name: string) => join(vault, "mako-sign-in", ...`${name}.json`.split("/"))

type FakeDevice = CloudDevice & { credential: string; removed: boolean; successor?: string | undefined; retired: string[] }

/** How the fake cloud answers the list: `headers` beside it, all of it held back `holdMs`. */
type ListAnswer = { status: number; body: string; holdMs?: number; headers?: Record<string, string> }

/** The gateway's identity API, in memory. */
async function fakeCloud({ runtimeEnrolled, finLimits, preferences, tree = true, withdrawal, variableReply, listing, checkpointRead, reserving, answering, says }: {
  /** What its gateway says as a runtime enrols, read each time. */
  says?: { cloudPlace?: boolean }
  preferences?: (device: string) => Promise<number>
  /** Answers each `GET /v1/sessions` itself (its `nth` from 0), as a slow path delivers it; an empty list at once without. */
  listing?: (response: ServerResponse, nth: number) => Promise<void>
  /** Answers a `GET` of a Thread's checkpoint itself, as a slow path delivers it. */
  checkpointRead?: (response: ServerResponse) => Promise<void>
  /** Answers a `POST` reserving a cloud Fin itself, as a slow path delivers it. */
  reserving?: (response: ServerResponse) => Promise<void>
  /** Answers any request itself where it gives a promise (by its method and path), before the fake's own routes. */
  answering?: (method: string, path: string, response: ServerResponse) => Promise<void> | undefined
  withdrawal?: () => Promise<number>
  variableReply?: (device: string) => Promise<number>
  runtimeEnrolled?: Promise<void>
  finLimits?: () => CloudFinStatus | null | Promise<CloudFinStatus | null>
  tree?: boolean
} = {}) {
  const codes = new Map<string, { challenge: string; device: Pick<CloudDevice, "name" | "platform" | "appVersion"> }>()
  const devices = new Map<string, FakeDevice>()
  /** Every live socket: whose device, and whether it's the account's connection or the device's runtime's link. */
  const sockets = new Map<ServerSocket, { device: string; kind: "account" | "runtime" | "client" }>()
  const calls: string[] = []
  /** What each read of the broker said of the borrowers it reads (`PROJECTLESS_READER`). */
  const borrowReaders: Array<string | undefined> = []
  const correlations: (string | string[] | undefined)[] = []
  /** What each ask to make a Thread sent. */
  const threads: Array<{ threadId: string; prepare?: boolean; standby?: boolean; standsByFor?: string }> = []
  /** Repositories asked for project bases. */
  const bases: unknown[] = []
  /** What each move's claim and refusal carried, as the cloud took them. */
  const moveProblems: ReturnType<typeof problem>[] = []
  const moves: Array<{ move: string; step: string; body: unknown }> = []
  /** The browsers signed in to the account, as the cloud lists them. */
  const browsers: Array<Omit<CloudBrowserSession, "method"> & { method: string | null }> = []
  /**
   * `tokenDelayMs`: how much later than at once an enrolment or a token request is answered, as on a slow path.
   * `runtimePongMs`: how much later a runtime link's ping is answered, as when its path is slower than the account's.
   */
  const options = { tokenSeconds: 300, clockSkewSeconds: 0, refuseTokens: false, failRefreshes: 0, rotate: false, failRemovals: 0, failCheckpoints: 0, tokenDelayMs: 0, runtimePongMs: 0 }
  /** Checkpoints kept by hash, as the Thread's records keep them. */
  const checkpoints = new Map<string, number>()
  /** The account's stream: its events, numbered, and the connections following it. */
  const accountEvents: Array<{ seq: number; at: string; text: string }> = []
  const following = new Set<ServerSocket>()
  /** Each subscription to the account's stream: `<stream> after <n>`. */
  const subscribes: string[] = []
  const displays: Array<{ type: string; watch: string; after?: number }> = []
  const offers: Array<string | null> = []
  const pings = { account: 0, runtime: 0 }
  const clientPings = new Map<ServerSocket, number>()
  const silentClients = new Set<ServerSocket>()
  /**
   * Viewers whose pings are answered with a WebSocket ping, a control frame: its bytes reach the viewer's connection and
   * no message is delivered, as a pong held behind a busy loop or threadpool isn't yet.
   */
  const undeliveredClients = new Set<ServerSocket>()
  /**
   * `clientUpgrades`, `linkUpgrades`: a client's, or an account or runtime link's, upgrade is taken in and never
   * answered, as on a path that died before the 101. `releaseLinks` ends the links' held upgrades and answers new ones.
   */
  const held = { clientUpgrades: false, linkUpgrades: false }
  const heldLinks = new Set<{ destroy(): void }>()
  const eventFrame = (event: { seq: number; at: string; text: string }) =>
    encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream: `account:${account.id}`, seq: event.seq, at: event.at, event: Payload.encoded(event.text) } })
  /** The credential each refresh came with, in order. */
  const refreshedWith: string[] = []
  let authorship: CommitAuthor = "you"
  const projectRequests: DesktopProjectRequest[] = []
  const project = { device: "", linked: false, status: 403, requests: projectRequests }
  const github = { id: "1001", login: "ada", source: "linked", linkedAt: new Date().toISOString() }
  let disconnectStatus = 404
  let deviceLink: boolean | null | undefined
  let authorshipAnswers: number | undefined
  let authorshipUnreadable = false
  /** What the account's list is answered with instead of an empty list: a server error, a refusal, a body this build can't read. */
  let listAnswer: ListAnswer | undefined
  let threadsRefused: number | undefined
  /** An answer for one path, held as a list answer may be: what a call elsewhere meets. */
  const pathAnswers = new Map<string, ListAnswer>()
  /** The body of each ask for the heads of a Mac's history, as the cloud read it. */
  const askedHeads: unknown[] = []
  const account = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", image: null, entitlements: ["cloud"] }
  /** The gateway a runtime's link reaches: the protocol's fake, which answers renewals with the same check. */
  const gateway = createFakeGateway({ renew: (value) => (verify(value) ? Math.floor(Date.now() / 1000) + options.tokenSeconds : undefined), get cloudPlace() { return says?.cloudPlace ?? false } })
  const enrolments: Extract<RuntimeFrame, { type: "enroll" }>[] = []
  /** Why each runtime link said it was going quiet, in order. */
  const quiets: string[] = []
  /** Each going-away note a device sent, as it came. */
  const notes: unknown[] = []
  const token = (deviceId: string) => {
    const iat = Math.floor(Date.now() / 1000) + options.clockSkewSeconds
    const exp = iat + options.tokenSeconds
    const body = Buffer.from(JSON.stringify({ sub: account.id, did: deviceId, iat, exp })).toString("base64url")
    return { token: `eyJhbGciOiJFZERTQSJ9.${body}.signature`, expiresAt: exp }
  }
  const verify = (value: string | undefined) => {
    const claims = value && JSON.parse(Buffer.from(value.split(".")[1] ?? "", "base64url").toString())
    const device = claims && devices.get(claims.did)
    return device && !device.removed && !options.refuseTokens ? device : undefined
  }
  const waits: Array<() => Promise<{ status: number; messages?: unknown[] }>> = []
  const publicDevice = ({ credential: _credential, removed: _removed, successor: _successor, retired: _retired, ...device }: FakeDevice): CloudDevice => device
  const json = async (request: IncomingMessage) => {
    let text = ""
    for await (const chunk of request) text += chunk
    return JSON.parse(text)
  }
  let listings = 0
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://cloud")
    calls.push(`${request.method} ${url.pathname}`)
    correlations.push(request.headers["x-mako-correlation-id"])
    const answered = answering?.(request.method ?? "GET", url.pathname, response)
    if (answered) return answered
    const send = (status: number, body?: string) => {
      response.writeHead(status, { "content-type": "application/json" }).end(body)
    }
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1]
    if (request.method === "POST" && url.pathname === "/v1/devices/enroll") {
      const { code, codeVerifier } = await json(request)
      const grant = codes.get(code)
      codes.delete(code)
      if (!grant || createHash("sha256").update(codeVerifier).digest("base64url") !== grant.challenge)
        return send(400, JSON.stringify({ title: "That sign-in code isn't valid" }))
      const device: FakeDevice = {
        id: randomUUID(),
        kind: "desktop",
        ...grant.device,
        enrolledBy: "browser",
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        credential: `mako_dc_${"a".repeat(30)}${randomUUID().replaceAll("-", "").slice(0, 13)}`,
        retired: [],
        removed: false,
      }
      devices.set(device.id, device)
      if (options.tokenDelayMs) await sleep(options.tokenDelayMs)
      return send(201, JSON.stringify({ device: publicDevice(device), credential: device.credential, connection: token(device.id), account }))
    }
    if (request.method === "POST" && url.pathname === "/v1/devices/token") {
      if (options.tokenDelayMs) await sleep(options.tokenDelayMs)
      if (options.failRefreshes > 0) {
        options.failRefreshes -= 1
        return send(503, JSON.stringify({ title: "The cloud is busy" }))
      }
      refreshedWith.push(bearer ?? "")
      // As the gateway rotates: a successor offered while rotation is due, the old one working until it's used.
      const successor = [...devices.values()].find((entry) => entry.successor === bearer && !entry.removed)
      if (successor) {
        successor.retired.push(successor.credential)
        successor.credential = successor.successor ?? ""
        successor.successor = undefined
        options.rotate = false
      }
      const reused = [...devices.values()].find((entry) => bearer !== undefined && entry.retired.includes(bearer))
      if (reused) {
        reused.removed = true
        return send(401, JSON.stringify({ title: "This device's sign-in was used somewhere else", detail: "Mako signed it out to keep your account safe. Sign in again" }))
      }
      const device = [...devices.values()].find((entry) => entry.credential === bearer && !entry.removed)
      if (!device) return send(401, JSON.stringify({ title: "This device was removed", detail: "Sign in again to use it" }))
      const answer = { device: publicDevice(device), connection: token(device.id), account }
      if (!options.rotate) return send(200, JSON.stringify(answer))
      device.successor = `mako_dc_${"s".repeat(30)}${randomUUID().replaceAll("-", "").slice(0, 13)}`
      return send(200, JSON.stringify({ ...answer, credential: device.successor }))
    }
    const caller = verify(bearer)
    if (!caller) return send(401, JSON.stringify({ title: "The connection token isn't valid here" }))
    if (url.pathname.includes("/waiting/")) {
      const answer = await waits.shift()?.()
      return send(answer?.status ?? 404, JSON.stringify({ messages: answer?.messages }))
    }
    if (url.pathname === "/v1/preferences" && preferences) {
      const status = await preferences(caller.id)
      return send(status, JSON.stringify({ revision: 0, preferences: {} }))
    }
    if (request.method === "POST" && url.pathname === "/v1/cloud/fins/reserve" && reserving) return reserving(response)
    if (request.method === "POST" && ["/v1/cloud/fins/reserve", "/v1/cloud/fins/cancel"].includes(url.pathname)) {
      const limits = await finLimits?.()
      return limits ? send(200, JSON.stringify({ ok: false, reason: "slots", limits })) : send(404)
    }
    // A tree's two paths as the account answers a device: the sender is the token's device, a notice admitted is 202,
    // a refusal 200 (`rate` with `retry-after`), and a cloud from before either path has neither.
    if (tree && request.method === "POST" && url.pathname === TREE_NOTICES_PATH) {
      let text = ""
      for await (const chunk of request) text += chunk
      const answer = await gateway.postNotice({ kind: "device", device: caller.id }, text)
      response.writeHead(answer.admitted ? 202 : 200, { "content-type": "application/json", ...(!answer.admitted && answer.reason === "rate" && { "retry-after": "2" }) }).end(JSON.stringify(answer))
      return
    }
    if (tree && request.method === "POST" && url.pathname === TREE_EDGES_PATH) {
      let text = ""
      for await (const chunk of request) text += chunk
      return send(200, JSON.stringify(await gateway.askTreeEdge(caller.id, text)))
    }
    if (request.method === "GET" && url.pathname === "/v1/cloud/fins") {
      const limits = await finLimits?.()
      return send(limits ? 200 : 404, limits ? JSON.stringify(limits) : undefined)
    }
    if (variableReply && url.pathname.startsWith(`/v1/accounts/${account.id}/variables`)) {
      const status = await variableReply(caller.id)
      if (status !== 200) return send(status, "{}")
      if (url.pathname.endsWith("/local")) return send(status, JSON.stringify({ devices: [caller.id] }))
      if (url.pathname.endsWith("/take")) return send(status, JSON.stringify({ variables: {}, versions: {} }))
      if (request.method === "DELETE") return send(status, JSON.stringify({ removed: true }))
      if (request.method === "GET") return send(status, JSON.stringify({ variables: [] }))
      return send(status, JSON.stringify({ variable: { name: "FIELD", scope: "project", updatedAt: 1, updatedBy: { kind: "web" } } }))
    }
    if (request.method === "GET" && url.pathname === "/v1/devices")
      return send(200, JSON.stringify({ devices: [...devices.values()].filter((device) => !device.removed).map(publicDevice), current: caller.id }))
    if (request.method === "GET" && url.pathname === "/v1/browser-sessions") return send(200, JSON.stringify({ sessions: browsers }))
    if (request.method === "DELETE" && url.pathname === "/v1/browser-sessions") {
      const ended = browsers.length
      browsers.length = 0
      return send(200, JSON.stringify({ ended }))
    }
    if (request.method === "DELETE" && url.pathname.startsWith("/v1/browser-sessions/")) {
      const at = browsers.findIndex((browser) => browser.id === url.pathname.split("/").at(-1))
      if (at < 0) return send(404, JSON.stringify({ title: "No such browser session" }))
      browsers.splice(at, 1)
      return send(204, "")
    }
    if (withdrawal && request.method === "DELETE" && url.pathname === `/v1/accounts/${account.id}/sign-ins/claude/accounts/work`)
      return send(await withdrawal(), "")
    if (request.method === "GET" && url.pathname === `/v1/accounts/${account.id}/sign-ins`) return send(200, JSON.stringify({ signIns: [], kept: [] }))
    const pathAnswer = pathAnswers.get(url.pathname)
    if (pathAnswer) {
      if (pathAnswer.holdMs) return void setTimeout(() => send(pathAnswer.status, pathAnswer.body), pathAnswer.holdMs).unref()
      return send(pathAnswer.status, pathAnswer.body)
    }
    if (url.pathname === "/v1/sessions" && request.method === "GET") {
      if (listing) return listing(response, listings++)
      const answer = listAnswer
      if (!answer) return send(200, JSON.stringify({ sessions: [], seq: 0 }))
      if (answer.holdMs) return void setTimeout(() => send(answer.status, answer.body), answer.holdMs).unref()
      if (answer.headers) return void response.writeHead(answer.status, { "content-type": "application/json", ...answer.headers }).end(answer.body)
      return send(answer.status, answer.body)
    }
    // A cloud without the history: the ask is read, as the cloud's strict reader does, and answered 404.
    if (url.pathname === "/v1/sessions/history/heads" && request.method === "POST") {
      askedHeads.push(await json(request))
      return send(404, "")
    }
    if (url.pathname === `/v1/accounts/${account.id}/github-account`) {
      if (deviceLink !== undefined) return send(200, JSON.stringify({ github: null, deviceLink: deviceLink ?? undefined }))
      return send(200, JSON.stringify({ github, projectRead: project.device ? caller.id === project.device : undefined }))
    }
    if (url.pathname === `/v1/accounts/${account.id}/github-account/disconnect` && request.method === "POST") {
      assert.deepEqual(await json(request), { device: caller.id, id: github.id, linkedAt: github.linkedAt })
      return send(disconnectStatus)
    }
    if (url.pathname === `/v1/accounts/${account.id}/github-account/device` && url.search === "?purpose=project-sync" && deviceLink)
      return send(201, JSON.stringify({ flow: randomUUID(), userCode: "EXAMPLE", verificationUri: "https://github.com/login/device", expiresAt: Date.now() + 10000, intervalMs: 5000 }))
    if (url.pathname.startsWith(`/v1/accounts/${account.id}/github-account/device/`)) {
      if (project.linked && request.method === "POST") return send(200, JSON.stringify({ state: "linked", github }))
      return send(request.method === "DELETE" ? 204 : 403)
    }
    if (url.pathname === `/v1/accounts/${account.id}/github-access/project-read`) {
      const signed = DesktopProjectRequestSchema.parse(await json(request))
      project.requests.push(signed)
      return send(project.status, JSON.stringify({ v: 1 }))
    }
    if (url.pathname === `/v1/accounts/${account.id}/github-access/desktop-read`) return send(404)
    // Who the account's cloud commits are authored as, answered as the gateway answers it, with no token saved.
    if (url.pathname === `/v1/accounts/${account.id}/github-authorship`) {
      if (authorshipAnswers !== undefined) return send(authorshipAnswers, JSON.stringify({ title: "No such route" }))
      if (request.method === "PUT") {
        const checked = z.object({ as: z.enum(["you", "mako"]) }).strict().safeParse(await json(request))
        if (!checked.success) return send(400, JSON.stringify({ title: "The request body isn't valid" }))
        authorship = checked.data.as
        if (authorshipUnreadable) return send(200, "not the answer")
      }
      return send(200, JSON.stringify({ as: authorship, pullRequests: authorship === "mako" ? "mako" : "mako-fallback", login: null }))
    }
    if (request.method === "POST" && url.pathname === "/v1/bases") {
      const { repositories } = z.object({ repositories: z.array(z.object({ url: z.string(), branch: z.string().optional() })) }).parse(await json(request))
      bases.push(...repositories)
      return send(202, JSON.stringify({ bases: repositories.map((repository) => ({ name: "b-0123456789abcdef", repository })) }))
    }
    if (request.method === "POST" && url.pathname === "/v1/bases/standing") {
      const { repositories } = z.object({ repositories: z.array(z.object({ url: z.string(), branch: z.string().optional() })) }).parse(await json(request))
      // A private repository the cloud's GitHub App isn't on, and one whose link would lead anywhere but GitHub.
      const standing = (url: string) => ({ state: "waiting", message: "could not read Username", reason: "no-access", install: url.endsWith("/shop") ? "https://github.com/apps/mako/installations/new" : "https://elsewhere.example/install" })
      return send(200, JSON.stringify({ bases: repositories.map((repository) => ({ repository, standing: standing(repository.url) })) }))
    }
    if (request.method === "POST" && /^\/v1\/devices\/[\w-]+\/quiet$/.test(url.pathname)) {
      const body = await json(request)
      notes.push(body)
      return send(200, JSON.stringify({ note: body.note, threads: body.threads.map((each: { thread: string }) => ({ thread: each.thread, accepted: true })) }))
    }
    const checkpoint = /^\/v1\/threads\/[\w-]+\/records\/checkpoints\/([0-9a-f]{64})$/.exec(url.pathname)
    if (checkpoint && request.method === "GET" && checkpointRead) return checkpointRead(response)
    if (checkpoint && (request.method === "HEAD" || request.method === "PUT")) {
      // A store's passing failure, as its internal error answered once.
      if (options.failCheckpoints > 0) {
        options.failCheckpoints -= 1
        for await (const _chunk of request) void _chunk
        return send(500, JSON.stringify({ title: "Something went wrong on our side" }))
      }
      if (request.method === "HEAD") return response.writeHead(checkpoints.has(checkpoint[1]!) ? 200 : 404).end()
      let bytes = 0
      for await (const chunk of request) bytes += Buffer.byteLength(chunk)
      checkpoints.set(checkpoint[1]!, bytes)
      return send(201, "{}")
    }
    if (request.method === "POST" && url.pathname === "/v1/threads") {
      const body = await json(request)
      if (threadsRefused) return send(threadsRefused, JSON.stringify({ title: "Not a Thread this cloud makes" }))
      threads.push(body)
      // A Thread made ahead is ready once it has been asked for before: its machine came up meanwhile.
      const ready = body.prepare === true && threads.filter((made) => made.threadId === body.threadId).length > 1
      return send(201, JSON.stringify({ threadId: body.threadId, home: "cloud", machine: "m-0123456789abcdef", ready }))
    }
    if (url.pathname.includes("/moves/") && moveProblems.length) {
      const failure = moveProblems.shift()!
      request.resume()
      response.writeHead(failure.status ?? 500, { "content-type": "application/problem+json" }).end(JSON.stringify(failure))
      return
    }
    // A move's answers, its bodies held to the protocol's own schemas, as the gateway holds them.
    const moving = /^\/v1\/threads\/([\w-]+)\/moves\/([\w-]+)\/(hand-over|refuse)$/.exec(url.pathname)
    if (request.method === "POST" && moving) {
      const [, , move = "", step] = moving
      const body = await json(request)
      if (step === "hand-over") {
        const checked = MoveHandOverRequestSchema.safeParse(body)
        if (!checked.success) return send(400, JSON.stringify({ title: "The request body isn't valid", detail: z.prettifyError(checked.error) }))
        moves.push({ move, step, body: checked.data })
        return send(202, JSON.stringify({ move, phase: "arriving", step: 0, of: checked.data.operations.length, since: 1, attempt: 1 }))
      }
      const checked = MoveRefuseRequestSchema.safeParse(body)
      if (!checked.success) return send(400, JSON.stringify({ title: "The request body isn't valid", detail: z.prettifyError(checked.error) }))
      moves.push({ move, step: step ?? "", body: checked.data })
      return send(200, JSON.stringify({ kind: "refused", move, at: 1, reason: checked.data.reason }))
    }
    const removing = /^\/v1\/devices\/([\w-]+)$/.exec(url.pathname)?.[1]
    if (request.method === "DELETE" && removing) {
      if (options.failRemovals > 0) {
        options.failRemovals -= 1
        return send(503, JSON.stringify({ title: "The cloud is busy" }))
      }
      const device = devices.get(removing)
      if (!device || device.removed) return send(404, JSON.stringify({ title: "No such device" }))
      device.removed = true
      for (const [socket, held] of sockets) if (held.device === removing) goodbye(socket, 4003)
      return send(204)
    }
    if (request.method === "GET" && url.pathname.startsWith("/v1/borrow/")) {
      const said = request.headers["x-mako-borrowers"]
      borrowReaders.push(Array.isArray(said) ? said.join(",") : said)
      return send(200, JSON.stringify({ grants: [], leases: [], events: [], asks: [] }))
    }
    send(404, JSON.stringify({ title: "Not found" }))
  })
  /** The reason said first, as the gateway does: `closing` to a client, `refused` to a runtime; then the close. */
  const goodbye = (socket: ServerSocket, code: number) => {
    const reason = code === 4003 ? problem("forbidden", "This device was removed", "c", "not-applied") : problem("unauthorized", "The connection's credential expired", "c", "not-applied")
    socket.send(sockets.get(socket)?.kind === "runtime" ? encodeGatewayFrame({ type: "refused", problem: reason }) : encodeGatewayClientFrame({ type: "closing", problem: reason }))
    socket.close(code, reason.title)
  }
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false) })
  server.on("upgrade", (request, socket, head) => {
    const device = verify(offeredCredential(request.headers["sec-websocket-protocol"]))
    if (!device) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n")
      return
    }
    const path = new URL(request.url ?? "/", "http://cloud").pathname
    const runtime = /^\/v1\/runtimes\/d-([\w-]+)\/connect$/.exec(path)?.[1]
    const calling = /^\/v1\/runtimes\/([\w-]+)\/clients$/.test(path)
    if (path !== `/v1/accounts/${account.id}/connect` && runtime !== device.id && !calling) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")
      return
    }
    if (calling && held.clientUpgrades) return
    if (!calling && held.linkUpgrades) return void heldLinks.add(socket)
    wss.handleUpgrade(request, socket, head, (ws) => {
      if (runtime) return bridgeRuntime(ws, device.id)
      if (calling) return bridgeClient(ws, device.id)
      offers.push(new URL(request.url ?? "/", "http://cloud").searchParams.get("copyWatch"))
      sockets.set(ws, { device: device.id, kind: "account" })
      ws.on("close", () => sockets.delete(ws))
      ws.on("message", (data) => {
        const text = String(data)
        // Answered by the cloud's edge without waking anything.
        if (text === PING) { pings.account += 1; return ws.send(PONG) }
        const frame = decodeClientFrame(text)
        if (frame.type === "copy-watch" || frame.type === "copy-unwatch") displays.push(frame)
        if (frame.type === "subscribe") {
          subscribes.push(`${frame.stream} after ${frame.after}`)
          following.add(ws)
          for (const event of accountEvents.filter((entry) => entry.seq > frame.after)) ws.send(eventFrame(event))
          return
        }
        if (frame.type !== "renew") return
        calls.push("renew")
        if (verify(frame.token)?.id === device.id) ws.send(encodeGatewayClientFrame({ type: "renewed", expiresAt: Math.floor(Date.now() / 1000) + options.tokenSeconds }))
        else goodbye(ws, 4001)
      })
    })
  })
  /** A runtime's link, carried to the fake gateway frame by frame, as the real one's object would take it. */
  const bridgeRuntime = (ws: ServerSocket, deviceId: string) => {
    sockets.set(ws, { device: deviceId, kind: "runtime" })
    void gateway.connectRuntime().then((link) => {
      ws.on("message", (data) => {
        const text = String(data)
        if (text === PING) {
          pings.runtime += 1
          if (!options.runtimePongMs) return ws.send(PONG)
          return void setTimeout(() => ws.send(PONG), options.runtimePongMs)
        }
        const frame = decodeRuntimeFrame(text)
        if (frame.type === "enroll") enrolments.push(frame)
        if (frame.type === "going-quiet") quiets.push(frame.reason)
        if (frame.type === "renew") calls.push("runtime renew")
        link.sendUnchecked(text)
      })
      ws.on("close", () => {
        sockets.delete(ws)
        link.close()
      })
      void (async () => {
        for await (const frame of link.frames()) {
          if (frame.type === "enrolled" && runtimeEnrolled) await runtimeEnrolled
          if (ws.readyState === ws.OPEN) ws.send(encodeGatewayFrame(frame))
        }
        if (ws.readyState === ws.OPEN) ws.close(1000)
      })()
    })
  }
  /** A device's session calling a runtime: its calls carried to the fake gateway, its renewals checked as the account's are. */
  const bridgeClient = (ws: ServerSocket, deviceId: string) => {
    sockets.set(ws, { device: deviceId, kind: "client" })
    ws.on("close", () => sockets.delete(ws))
    const session = gateway.connectClient({ kind: "client", client: "desktop", deviceId })
    ws.on("message", (data) => {
      const text = String(data)
      if (text === PING) {
        clientPings.set(ws, (clientPings.get(ws) ?? 0) + 1)
        if (undeliveredClients.has(ws)) ws.ping()
        else if (!silentClients.has(ws)) ws.send(PONG)
        return
      }
      const frame = decodeClientFrame(text)
      if (frame.type === "renew") {
        calls.push("client renew")
        if (verify(frame.token)?.id === deviceId) ws.send(encodeGatewayClientFrame({ type: "renewed", expiresAt: Math.floor(Date.now() / 1000) + options.tokenSeconds }))
        else goodbye(ws, 4001)
      } else if (frame.type === "call") {
        void session.then((client) => client.call(frame.operation)).then((reply) => {
          if (!silentClients.has(ws)) ws.send(encodeGatewayClientFrame({ type: "reply", reply }))
        })
      }
    })
  }
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  after(() => {
    for (const socket of sockets.keys()) socket.terminate()
    wss.close()
    server.closeAllConnections()
    server.close()
  })
  return {
    github,
    project,
    answerDisconnect: (status: number) => { disconnectStatus = status },
    offerDeviceLink: (enabled: boolean | null) => { deviceLink = enabled },
    answerAuthorship: (status: number) => { authorshipAnswers = status },
    answerListings: (answer: ListAnswer | undefined) => { listAnswer = answer },
    /** Every new cloud Thread refused with this status. */
    refuseThreads: (status: number) => { threadsRefused = status },
    answerPath: (path: string, answer: ListAnswer | undefined) => void (answer ? pathAnswers.set(path, answer) : pathAnswers.delete(path)),
    askedHeads,
    loseAuthorshipAnswers: (lost: boolean) => { authorshipUnreadable = lost },
    url,
    moves,
    moveProblems,
    browsers,
    waits,
    calls,
    borrowReaders,
    correlations,
    threads,
    checkpoints,
    bases,
    options,
    refreshedWith,
    subscribes, displays, offers,
    pings,
    clientPings,
    silentClients,
    undeliveredClients,
    held,
    /** Records an event on the account's stream, as the account's object does, and sends it to every follower. */
    announce(event: AccountEvent | { type: string }, at = new Date().toISOString()) {
      const entry = { seq: accountEvents.length + 1, at, text: JSON.stringify(event) }
      accountEvents.push(entry)
      for (const ws of following) if (ws.readyState === ws.OPEN) ws.send(eventFrame(entry))
    },
    /** Answers each account link as the cloud's edge answers its ping, unasked: what a listener of its answers hears. */
    pong() {
      for (const [ws, held] of sockets) if (held.kind === "account" && ws.readyState === ws.OPEN) ws.send(PONG)
    },
    /** A number given out and never sent, as an event lost on its way would look to a follower. */
    skip() {
      accountEvents.push({ seq: accountEvents.length + 1, at: new Date().toISOString(), text: JSON.stringify({ type: "device-joined-elsewhere" }) })
    },
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
    devices,
    /** What a browser does after the person picks an account: the cloud redirects to the loopback with a code. */
    async approve(signInUrl: string, tamper?: { state?: string }) {
      const page = new URL(signInUrl)
      const code = `code-${randomUUID()}`
      codes.set(code, {
        challenge: page.searchParams.get("code_challenge") ?? "",
        device: { name: page.searchParams.get("device_name") ?? "", platform: page.searchParams.get("platform") ?? "", appVersion: page.searchParams.get("app_version") },
      })
      const callback = new URL(page.searchParams.get("redirect_uri") ?? "")
      callback.searchParams.set("code", code)
      callback.searchParams.set("state", tamper?.state ?? page.searchParams.get("state") ?? "")
      return fetch(callback, { redirect: "manual" })
    },
    account,
    gateway,
    enrolments,
    quiets,
    notes,
    /** The account connections; `runtimes` are the devices' runtime links. */
    sockets: () => [...sockets].filter(([, held]) => held.kind === "account").map(([socket]) => socket),
    runtimes: () => [...sockets].filter(([, held]) => held.kind === "runtime").map(([socket]) => socket),
    /** Devices' sessions calling a runtime through the cloud. */
    clients: () => [...sockets].filter(([, held]) => held.kind === "client").map(([socket]) => socket),
    dropAll: () => {
      for (const socket of sockets.keys()) socket.terminate()
    },
    /** How many of the links' upgrades are held unanswered now. */
    heldLinks: () => heldLinks.size,
    releaseLinks: () => {
      held.linkUpgrades = false
      for (const socket of heldLinks) socket.destroy()
      heldLinks.clear()
    },
    closeAll: (code: number) => {
      for (const socket of sockets.keys()) goodbye(socket, code)
    },
  }
}

/** A CloudAccounts with a record of every state it announced. */
function desktop(options: Partial<CloudAccountOptions> & { url: string | undefined }) {
  const states: CloudAccountState[] = []
  const opened: string[] = []
  const waiters = new Set<() => void>()
  const accounts = new CloudAccounts({
    secrets: secrets(),
    secretName: `cloud/${randomUUID()}`,
    eventCursors: new FileAccountEventCursors(join(scratch, "account-events")),
    openExternal: async (url) => void opened.push(url),
    device: async () => ({ name: "Ada's MacBook Pro", platform: "macOS 26.0", appVersion: "0.4.0" }),
    onChange: (account: CloudAccount) => {
      states.push(account.state)
      for (const waiter of waiters) waiter()
    },
    ...options,
  })
  after(() => accounts.close())
  const until = (predicate: (state: CloudAccountState) => boolean, label: string, ms = 5_000) =>
    new Promise<CloudAccountState>((resolve, reject) => {
      const check = () => {
        const state = accounts.account().state
        if (!predicate(state)) return
        waiters.delete(check)
        clearTimeout(timer)
        resolve(state)
      }
      const timer = setTimeout(() => {
        waiters.delete(check)
        reject(new Error(`Timed out waiting for ${label}; last state ${JSON.stringify(accounts.account().state)}`))
      }, ms)
      waiters.add(check)
      check()
    })
  return { accounts, states, opened, until }
}

const connected = (state: CloudAccountState) => state.status === "signed-in" && state.connection === "connected"

/** This Mac's runtime as the host serves it, answering every operation with where it ran. */
const laptop: CloudRuntime = {
  serve: (link, { runtimeId, credential, threads }) =>
    serveRuntime(link, { runtimeId, build: "test", credential, threads, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.of("ran on this Mac") }) }),
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function signedIn(cloud: Awaited<ReturnType<typeof fakeCloud>>, options: Partial<CloudAccountOptions> = {}) {
  const mac = desktop({ url: cloud.url, ...options })
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1) ?? "")
  await mac.until(connected, "connected")
  return mac
}

/**
 * A TCP proxy in front of the fake cloud whose `sleep` stops every open connection's bytes both ways without closing
 * it, as a Mac woken on a network the sleep didn't keep finds its pooled connections. Connections opened after pass.
 */
async function sleepyProxy(port: number) {
  const pairs = new Set<{ near: Socket; far: Socket; asleep: boolean }>()
  let offline = false, refused = 0
  const proxy = createTcpServer((near) => {
    if (offline) {
      refused += 1
      near.destroy()
      return
    }
    const pair = { near, far: connect(port, "127.0.0.1"), asleep: false }
    pairs.add(pair)
    near.on("data", (chunk) => pair.asleep || pair.far.write(chunk))
    pair.far.on("data", (chunk) => pair.asleep || near.write(chunk))
    const end = () => {
      pairs.delete(pair)
      near.destroy()
      pair.far.destroy()
    }
    for (const socket of [near, pair.far]) {
      socket.on("close", end)
      socket.on("error", end)
    }
  })
  proxy.listen(0, "127.0.0.1")
  await once(proxy, "listening")
  after(() => {
    for (const pair of pairs) {
      pair.near.destroy()
      pair.far.destroy()
    }
    proxy.close()
  })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    sleep: () => pairs.forEach((pair) => (pair.asleep = true)),
    offline: (value: boolean) => { offline = value },
    refused: () => refused,
  }
}

/**
 * A TCP proxy in front of the fake cloud. `dropKept(times)` makes the next calls put on a connection that already
 * carried an answer find it closed as they arrive, as a server that closed it meanwhile would, or `afterMs` later:
 * nothing of them reaches the cloud. `hold(ms)` holds each answer that long, so calls made together overlap.
 */
async function droppingProxy(port: number) {
  const pairs = new Set<{ near: Socket; far: Socket }>()
  let dropping = 0, dropAfterMs = 0, holdMs = 0, askDelayMs = 0
  const proxy = createTcpServer((near) => {
    const pair = { near, far: connect(port, "127.0.0.1") }
    let answered = false
    pairs.add(pair)
    const end = () => {
      pairs.delete(pair)
      near.destroy()
      pair.far.destroy()
    }
    near.on("data", (chunk: Buffer) => {
      if (askDelayMs) {
        const ms = askDelayMs
        askDelayMs = 0
        return void setTimeout(() => void (pair.far.destroyed || pair.far.write(chunk)), ms)
      }
      if (answered && dropping > 0) {
        dropping -= 1
        return void setTimeout(end, dropAfterMs)
      }
      pair.far.write(chunk)
    })
    pair.far.on("data", (chunk: Buffer) => {
      answered = true
      if (holdMs) setTimeout(() => void (near.destroyed || near.write(chunk)), holdMs)
      else near.write(chunk)
    })
    for (const socket of [near, pair.far]) {
      socket.on("close", end)
      socket.on("error", end)
    }
  })
  proxy.listen(0, "127.0.0.1")
  await once(proxy, "listening")
  after(() => {
    for (const pair of pairs) {
      pair.near.destroy()
      pair.far.destroy()
    }
    proxy.close()
  })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  return { url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, dropKept: (times = 1, afterMs = 0) => {
    dropping = times
    dropAfterMs = afterMs
  }, hold: (ms: number) => { holdMs = ms }, delayNextAsk: (ms: number) => { askDelayMs = ms } }
}

/** A Mac signed in through a `droppingProxy`, with the account's request lines kept, its pool holding `kept` idle connections. */
async function behindDroppingProxy(kept: 1 | 2 = 1, options: Partial<CloudAccountOptions> = {}) {
  const cloud = await fakeCloud()
  const network = await droppingProxy(Number(new URL(cloud.url).port))
  const logged: Array<Record<string, string | number | boolean>> = []
  const mac = await signedIn(cloud, { ...options, url: network.url, log: (message, fields) => message === "cloud request" && fields && void logged.push(fields) })
  // Two calls at once go on two connections (calls of one kind at once join), held so neither is answered before the
  // other goes out.
  network.hold(50)
  await Promise.all([mac.accounts.signIns(), kept === 2 && mac.accounts.devices()])
  network.hold(0)
  // Their connections idle again in the pool.
  await sleep(50)
  const outcomes = () => logged.map((fields) => fields.outcome)
  return { cloud, network, mac, logged, outcomes }
}

test("a read put on a kept connection the cloud closed as it arrived is sent once more, on a new connection", async () => {
  const { network, mac, logged, outcomes } = await behindDroppingProxy()
  try {
    network.dropKept()
    const read = await mac.accounts.signIns().then(() => "answered", (error: Error) => `failed: ${error.message}`)
    assert.equal(read, "answered", "the read the closed connection lost is answered on a new one")
    assert.deepEqual(outcomes(), ["retry"], JSON.stringify(logged))
    assert.match(String(logged[0]?.reached), /on a connection kept from \d+ calls?/)
  } finally { await mac.accounts.close() }
})

test("a read sent as a POST, such as the heads of this Mac's history, is sent once more as a GET is", async () => {
  const { cloud, network, mac, outcomes } = await behindDroppingProxy()
  try {
    const device = await mac.accounts.deviceId()
    network.dropKept()
    // A cloud without the history answers 404, which this read takes as its answer.
    const check = { account: cloud.account.id, device: device!, rows: [] }
    assert.equal(await mac.accounts.historyHeads(check), undefined)
    assert.deepEqual(outcomes(), ["retry"])
    assert.deepEqual(cloud.askedHeads, [check], "the cloud read the ask itself, once: the first went on the connection that closed")
  } finally { await mac.accounts.close() }
})

test("a write put on a kept connection the cloud closed as it arrived is never sent again", async () => {
  const { cloud, network, mac, outcomes } = await behindDroppingProxy()
  try {
    const device = await mac.accounts.deviceId()
    network.dropKept()
    const wrote = await mac.accounts.publishHistory({ account: cloud.account.id, device: device!, revision: 0, first: true, last: true, rows: [] })
      .then(() => "answered", () => "failed")
    // It may have been done before the connection closed, as far as this end can tell: only its caller can say whether
    // it's safe to do again.
    assert.equal(wrote, "failed")
    assert.deepEqual(outcomes(), ["unreachable"])
    assert.equal(cloud.calls.filter((call) => call === "PUT /v1/sessions/history").length, 0, "the cloud never heard it")
  } finally { await mac.accounts.close() }
})

test("a list read that fails says how: no answer in time, busy, refused, the cloud's own failure, or an answer this build can't read", async () => {
  const cloud = await fakeCloud()
  const logged: Array<Record<string, string | number | boolean>> = []
  const mac = await signedIn(cloud, { requestMs: 300, log: (message, fields) => message === "cloud request" && fields && void logged.push(fields) })
  try {
    const failed = () => mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
    const listed = () => failed().then((error) => error ? cloudFailure({ error }) : "listed")
    cloud.answerListings({ status: 503, body: JSON.stringify({ title: "Down for a moment" }) })
    assert.equal(await listed(), "busy")
    cloud.answerListings({ status: 500, body: JSON.stringify({ title: "Its database is down" }) })
    assert.equal(await listed(), "failed")
    cloud.answerListings({ status: 403, body: JSON.stringify({ title: "Not this account's" }) })
    assert.equal(await listed(), "refused")
    // Statuses that say the answer will come, or that none came in time, aren't refusals.
    for (const [status, kind] of [[408, "unreachable"], [425, "busy"], [429, "busy"], [504, "unreachable"], [522, "unreachable"], [524, "unreachable"], [502, "failed"], [404, "refused"]] as const) {
      cloud.answerListings({ status, body: "" })
      assert.equal(await listed(), kind, `${status} is ${kind}`)
    }
    // With no words of the cloud's own, each says what it is: a server's failure isn't called a refusal.
    cloud.answerListings({ status: 500, body: "" })
    assert.equal((await failed())?.message, "The Mako cloud couldn't do that just now.")
    cloud.answerListings({ status: 403, body: "" })
    assert.equal((await failed())?.message, "The Mako cloud refused that.")
    // An answer slower than a call waits is no answer: what the slow link's read turns into.
    cloud.answerListings({ status: 200, body: JSON.stringify({ sessions: [], seq: 1 }), holdMs: 1_000 })
    assert.equal(await listed(), "unreachable")
    // A busy cloud's own time to ask again is kept, in seconds or as a date; none for any other kind.
    const retry = async () => {
      const error = await failed()
      assert.ok(error instanceof CloudAccountError, "a cloud failure")
      return error.retryAfterMs
    }
    cloud.answerListings({ status: 429, body: "", headers: { "retry-after": "7" } })
    assert.equal(await retry(), 7_000)
    cloud.answerListings({ status: 503, body: "", headers: { "retry-after": new Date(Date.now() + 60_000).toUTCString() } })
    const dated = await retry() ?? 0
    assert.ok(dated > 55_000 && dated <= 60_000, `a date is the time until it (${dated})`)
    cloud.answerListings({ status: 500, body: "", headers: { "retry-after": "7" } })
    assert.equal(await retry(), undefined, "a server's failure isn't busy")
    cloud.answerListings({ status: 200, body: JSON.stringify({ sessions: "not a list", seq: 1 }) })
    assert.equal(await listed(), "unreadable")
    assert.equal(await listed(), "unreadable")
    cloud.answerListings({ status: 200, body: "<html>" })
    assert.equal(await listed(), "unreadable")
    cloud.answerListings(undefined)
    assert.equal(await listed(), "listed")
    // Its request went well as HTTP goes; the line says the call failed, once while it repeats.
    assert.deepEqual(logged.filter((fields) => fields.stage === "answer").map((fields) => [fields.route, fields.outcome, fields.reason, fields.status, fields.at]),
      [["sessions.list", "failed", "unreadable", 200, "sessions"]])
  } finally { await mac.accounts.close() }
})

test("a sign-out under a call, or before one, is a sign-out to its caller, never the cloud refusing", async () => {
  // M23: what a real sign-out throws through the account is a SignedOut, so no failure of the cloud's is counted.
  const cloud = await fakeCloud()
  const reported: string[] = []
  const mac = await signedIn(cloud, { onRequest: (call) => void reported.push(`${call.route} ${call.outcome}`) })
  cloud.answerListings({ status: 200, body: JSON.stringify({ sessions: [], seq: 1 }), holdMs: 300 })
  const under = mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  await delay(50)
  await mac.accounts.signOut()
  const signedOutUnder = await under
  assert.ok(signedOutUnder instanceof SignedOut, `a sign-out under the list's read: ${String(signedOutUnder)}`)
  assert.equal(cloudFailure({ error: signedOutUnder }), undefined)
  const before = await mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  assert.ok(before instanceof SignedOut, `a guarded call after it: ${String(before)}`)
  const devices = await mac.accounts.devices().then(() => undefined, (error: Error) => error)
  assert.ok(devices instanceof SignedOut, `a call that needs a token after it: ${String(devices)}`)
  assert.equal(devices.message, "This Mac isn't signed in to Mako.", "its words still reach whoever shows them")
  assert.deepEqual(reported.filter((call) => !call.endsWith(" ok")), [], "none is reported as a call the cloud failed")
  await mac.accounts.close()
})

test("a call whose account was signed out while its answer came back is a sign-out, however the cloud answered", async () => {
  // A scoped read the cloud answers 401 after the sign-out: its account changed under it, no refusal of the cloud's.
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  cloud.answerPath(ACCOUNT_USAGE_PATH, { status: 401, body: "", holdMs: 300 })
  const read = mac.accounts.accountUsage().then(() => undefined, (error: Error) => error)
  await delay(50)
  await mac.accounts.signOut()
  const error = await read
  assert.ok(error instanceof SignedOut, `the account changed under it: ${String(error)}`)
  assert.equal(cloudFailure({ error }), undefined)
  await mac.accounts.close()
})

test("a failure says its kind: a refusal by default, none for a sign-out, and no answer for anything else", () => {
  assert.equal(cloudFailure({ error: new CloudAccountError("Not this account's.") }), "refused", "an unclassified answer is a refusal")
  assert.equal(cloudFailure({ error: new SignedOut() }), undefined, "a sign-out or switch under a call is no failure of the cloud's")
  assert.equal(cloudFailure({ error: new TypeError("fetch failed") }), "unreachable", "a network's error came with no answer")
  assert.equal(cloudFailure({ error: Object.assign(new Error("Invalid input"), { name: "ZodError" }) }), "unreadable", "an answer a schema couldn't read")
  assert.equal(retryAfterMs("12"), 12_000)
  assert.equal(retryAfterMs(new Date(Date.parse("2026-12-24T09:01:00.000Z")).toUTCString(), Date.parse("2026-12-24T09:00:00.000Z")), 60_000)
  assert.equal(retryAfterMs(new Date(Date.parse("2026-12-24T08:00:00.000Z")).toUTCString(), Date.parse("2026-12-24T09:00:00.000Z")), 0, "a date already past is now")
  assert.equal(retryAfterMs("soon"), undefined)
  assert.equal(retryAfterMs(null), undefined)
})

test("a Retry-After is read as HTTP says it, seconds or a date; anything else is none", () => {
  const now = Date.parse("1994-11-06T08:48:37.000Z")
  // The three date forms HTTP takes (RFC 9110, section 5.6.7), each a minute on.
  for (const date of ["Sun, 06 Nov 1994 08:49:37 GMT", "Sunday, 06-Nov-94 08:49:37 GMT", "Sun Nov  6 08:49:37 1994"])
    assert.equal(retryAfterMs(date, now), 60_000, date)
  assert.equal(retryAfterMs(" 5 ", now), 5_000, "space around it is no part of it")
  assert.equal(retryAfterMs("0", now), 0)
  // What a lax date reader takes for a date or a number: "1.5" reads as 2001, "-1" as the year 1, both long past.
  for (const header of ["1.5", "-1", "1e3", "+5", "5 s", "Sun, 06 Nov 1994", "2026-12-24T09:00:00Z", ""])
    assert.equal(retryAfterMs(header, now), undefined, `${JSON.stringify(header)} is no Retry-After`)
  // However long, it's what the cloud said: whoever waits on it decides how long a wait it holds to.
  assert.equal(retryAfterMs("99999999", now), 99_999_999_000)
})

test("a sign-out before a lost read goes once more is a sign-out to its caller, never the cloud unanswered", async () => {
  const { cloud, network, mac, logged } = await behindDroppingProxy()
  try {
    // The kept connection closes 150 ms after the list's read arrives; the Mac signs out before then, so the read
    // that would go again on a new connection is for an account that's gone.
    network.dropKept(1, 150)
    const read = mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
    await delay(50)
    const signingOut = mac.accounts.signOut()
    // The loop held as the sign-out begins: the read goes once more, and its answer comes, after the cloud has
    // removed this Mac and before the sign-out has forgotten the account.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    await signingOut
    const error = await read
    assert.ok(error instanceof SignedOut, `the account went before it went again: ${String(error)}`)
    const said = logged.filter((fields) => fields.route === "sessions.list" && fields.outcome !== "retry")
    assert.deepEqual(said, [], "nothing says the cloud left it unanswered")
    assert.deepEqual(cloud.calls.filter((call) => call === "GET /v1/sessions"), [], "nor does it go again for an account whose sign-out has begun")
  } finally { await mac.accounts.close() }
})

test("a read the cloud reaches only after a sign-out removed this Mac is a sign-out to its caller, never the cloud refusing it", async () => {
  const { cloud, network, mac, logged } = await behindDroppingProxy()
  try {
    // The read is out before the sign-out begins, and reaches the cloud after the sign-out's removal of this Mac.
    network.delayNextAsk(300)
    const read = mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
    await delay(50)
    await mac.accounts.signOut()
    const error = await read
    assert.ok(error instanceof SignedOut, `the account went before the cloud read it: ${String(error)}`)
    assert.deepEqual(cloud.calls.filter((call) => call === "GET /v1/sessions"), ["GET /v1/sessions"], "the cloud read it once, after the removal")
    assert.deepEqual(logged.filter((fields) => fields.route === "sessions.list"), [], "nothing says the cloud refused it")
  } finally { await mac.accounts.close() }
})

test("a read sent once more waits for its answer no longer than one sent once: its deadline runs from its first send", async () => {
  // Calls wait 600 ms for an answer. The kept connection closes 400 ms after the read arrives, and the new one's answer
  // takes 400 ms more: 800 ms after the first send, past the call's deadline, though within 600 ms of the second.
  const { network, mac, outcomes } = await behindDroppingProxy(1, { requestMs: 600 })
  try {
    network.dropKept(1, 400)
    network.hold(400)
    const read = await mac.accounts.signIns().then(() => undefined, (error: Error) => error)
    assert.ok(read instanceof CloudAccountError, "the read fails at its one deadline, not one restarted by the resend")
    assert.equal(cloudFailure({ error: read }), "unreachable")
    assert.match(read.message, /^The Mako cloud didn't answer within \d+ seconds\.$/)
    assert.deepEqual(outcomes(), ["retry", "unreachable"])
  } finally { await mac.accounts.close() }
})

test("a read goes out twice at most, however many kept connections the cloud closed", async () => {
  const { cloud, network, mac, outcomes } = await behindDroppingProxy(2)
  try {
    // One kept connection is busy, its answer held, so the read goes on the other, which closes under it 100 ms later.
    // By then the first is free again, so the read goes once more on it: kept, and closed too.
    network.hold(50)
    const heard = cloud.calls.length
    const busy = mac.accounts.devices()
    await waitFor(() => cloud.calls.slice(heard).includes("GET /v1/devices"), "the first connection busy")
    network.dropKept(2, 100)
    const before = cloud.calls.length
    const read = await mac.accounts.signIns().then(() => "answered", () => "failed")
    await busy
    // That one's failure is said, not sent a third time.
    assert.deepEqual(outcomes(), ["retry", "unreachable"])
    assert.equal(read, "failed")
    assert.equal(cloud.calls.length, before, "neither reached the cloud")
  } finally { await mac.accounts.close() }
})

test("an awake gateway-only owner checks a burst of network changes once and recovers silent sockets", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = ["devices"]
  const network = await sleepyProxy(Number(new URL(cloud.url).port))
  // Supply native and ip monitor lines on demand without changing this machine's network.
  const helper = spawn(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"])
  after(() => { helper.kill() })
  const stopped = once(helper, "close")
  let starts = 0, linked = 0, notices = 0, answered = 0
  const ran: string[] = []
  const mac = await signedIn(cloud, {
    url: network.url, direct: false,
    onAccountAnswered: () => { answered += 1 },
    runtime: {
      serve: (link, { runtimeId, credential, threads }) =>
        serveRuntime(link, { runtimeId, build: "test", credential, threads, handle: async ({ id }) => {
          ran.push(id)
          return { v: PROTOCOL_VERSION, id, ok: true }
        } }),
    },
    onRuntimeLinked: () => { linked += 1 },
    watchNetwork: (changed, signal) => {
      starts += 1
      return monitorNetwork(helper, () => { notices += 1; changed() }, signal)
    },
  })
  try {
    await waitFor(() => linked === 1 && cloud.subscribes.length === 1, "the idle owner enrolled and subscribed")
    const runtimeId = cloud.enrolments[0]!.runtimeId
    const actor = { kind: "client", client: "phone", deviceId: "phone-1" } as const
    const phone = await cloud.gateway.connectClient(actor)
    const read = (id: string) => phone.call({ v: PROTOCOL_VERSION, id, op: "files.read", target: { kind: "runtime", runtimeId }, input: Payload.of({}), correlationId: randomUUID(), actor, attempt: 1 })
    const before = randomUUID(), after = randomUUID()
    assert.ok((await read(before)).ok)
    assert.deepEqual(cloud.pings, { account: 0, runtime: 0 })
    helper.stdin.write("ready\nlocal unrelated dev lo\n" + "changed\n".repeat(32) + "Deleted default via router\n2: eth0    inet6 address\n")
    await waitFor(() => cloud.pings.account > 0 && cloud.pings.runtime > 0, "one ping on each healthy link")
    // What failed to be read while the cloud seemed away goes again on its answer (`CloudConversations`).
    await waitFor(() => answered === 1, "the account link's ping answered, and said")
    assert.equal(notices, 34)
    assert.equal(linked, 1)
    assert.equal(cloud.subscribes.length, 1)
    // Round-trip a real request on the original link after the burst.
    const during = randomUUID()
    assert.ok((await read(during)).ok)
    // A new route needn't change the machine's addresses. Lose both sockets without a close or a sleep.
    network.sleep()
    const began = performance.now()
    helper.stdin.write("changed\n".repeat(32))
    await waitFor(() => linked === 2 && cloud.subscribes.length === 2, "both links recovered through the passive listener")
    console.log(`  network signal to both links recovered in ${(performance.now() - began).toFixed(0)} ms`)
    assert.deepEqual(cloud.pings, { account: 1, runtime: 1 })
    assert.equal(starts, 1)
    assert.ok((await read(after)).ok)
    assert.deepEqual(ran, [before, during, after])
  } finally { await mac.accounts.close() }
  assert.ok(helper.killed)
  await stopped
})

test("passive network recovery survives a temporary outage even with a stranded HTTP connection", async () => {
  const cloud = await fakeCloud()
  const network = await sleepyProxy(Number(new URL(cloud.url).port))
  let notify = () => {}
  const mac = await signedIn(cloud, {
    url: network.url, direct: false, runtime: laptop,
    watchNetwork: async (changed, signal) => {
      notify = changed
      await once(signal, "abort")
    },
  })
  try {
    await waitFor(() => cloud.enrolments.length === 1 && cloud.subscribes.length === 1, "both links started")
    network.sleep()
    network.offline(true)
    notify()
    await waitFor(() => network.refused() >= 2, "both replacements found the network still down")
    network.offline(false)
    const began = performance.now()
    notify()
    await waitFor(() => cloud.enrolments.length === 2 && cloud.subscribes.length === 2, "the new route brought both links back")
    console.log(`  both links after a temporary outage in ${(performance.now() - began).toFixed(0)} ms`)
    assert.equal(cloud.refreshedWith.length, 1, "both dials share the new token")
  } finally { await mac.accounts.close() }
})

test("passive network listeners stop at sign-out and a failed helper leaves the direct fallback available", async () => {
  const cloud = await fakeCloud()
  let starts = 0, stopped = 0
  let stale = () => {}
  const mac = await signedIn(cloud, {
    watchNetwork: async (changed, signal) => {
      starts += 1
      if (starts >= 2) throw new Error("listener unavailable")
      stale = changed
      await once(signal, "abort")
      stopped += 1
    },
  })
  try {
    stale()
    await mac.accounts.signOut()
    assert.equal(stopped, 1)
    for (const attempt of [2, 3]) {
      await mac.accounts.signIn()
      await cloud.approve(mac.opened.at(-1) ?? "")
      await mac.until(connected, "connected again")
      const pings = cloud.pings.account
      stale()
      mac.accounts.addressesChanged()
      await waitFor(() => cloud.pings.account === pings + 1, "the existing address check reaches the new account")
      const subscriptions = cloud.subscribes.length
      cloud.dropAll()
      await waitFor(() => cloud.subscribes.length > subscriptions, "account reconnected")
      assert.equal(starts, attempt, "one helper attempt per sign-in, even across reconnects")
      await mac.accounts.signOut()
    }
  } finally { await mac.accounts.close() }
})

test("waking an idle owner replaces recently heard account and runtime sockets that silently lost traffic", async () => {
  const cloud = await fakeCloud()
  const network = await sleepyProxy(Number(new URL(cloud.url).port))
  let linked = 0
  const mac = await signedIn(cloud, { url: network.url, runtime: laptop, onRuntimeLinked: () => { linked += 1 } })
  try {
    await waitFor(() => linked === 1 && cloud.subscribes.length === 1, "the idle owner enrolled and subscribed")
    network.sleep()
    const began = performance.now()
    mac.accounts.wake()
    mac.accounts.wake()
    await waitFor(() => linked === 2 && cloud.subscribes.length === 2, "both links recovered without a watched send or ownership wait")
    assert.equal(cloud.enrolments.length, 2)
    assert.ok(connected(mac.accounts.account().state))
    console.log(`  idle owner recovered both links in ${(performance.now() - began).toFixed(0)} ms`)
  } finally { await mac.accounts.close() }
})

test("a held ownership check promptly replaces a half-open account, then returns to idle", async () => {
  const cloud = await fakeCloud()
  const network = await sleepyProxy(Number(new URL(cloud.url).port))
  let waiting = false
  const mac = await signedIn(cloud, { url: network.url, waitingForAccount: () => waiting })
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the first account subscription")
    const subscriptions = cloud.subscribes.length
    network.sleep() // Blackhole both directions without closing the socket; new connections still pass.
    waiting = true
    mac.accounts.checkAccountWaiting()
    const began = performance.now()
    for (const deadline = Date.now() + 6_000; cloud.subscribes.length === subscriptions;) {
      assert.ok(Date.now() < deadline, "the account reconnects within its heartbeat/pong bound, without a person")
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    waiting = false
    mac.accounts.checkAccountWaiting()
    console.log(`  half-open account replaced itself in ${(performance.now() - began).toFixed(0)} ms`)
    assert.equal(mac.accounts.account().state.status, "signed-in", "a transport failure never signs the person out")
  } finally { await mac.accounts.close() }
})

test("after a sleep, a call to the cloud never waits on a pooled connection the network dropped", async () => {
  const cloud = await fakeCloud()
  const network = await sleepyProxy(Number(new URL(cloud.url).port))
  const logged: Array<Record<string, string | number | boolean>> = []
  const mac = await signedIn(cloud, { url: network.url, log: (message, fields) => message === "cloud request" && fields && void logged.push(fields) })
  // The pool settles: each call made while it was awake is answered and its connection idle again.
  for (let call = 0; call < 3; call++) {
    await mac.accounts.signIns()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  network.sleep()
  // Node's timers stopped while the Mac slept, so the pooled connection looks fresh: a call put on it hears nothing.
  const stalled = mac.accounts.signIns().then(() => "answered", () => "dropped")
  assert.equal(await Promise.race([stalled, new Promise((resolve) => setTimeout(() => resolve("waiting"), 1_500))]), "waiting", "on the dropped connection, a call waits")
  const woke = performance.now()
  // What the call waited for rather than the runner's clock: one sent on the stalled connection waits out a probe.
  const { waits: wokeWaits } = await ranOut(async () => {
    mac.accounts.wake()
    await mac.accounts.signIns()
  })
  const ms = performance.now() - woke
  console.log(`  a call to the cloud right after waking: ${ms.toFixed(0)} ms`)
  assert.ok(wokeWaits.every((wait) => wait < 1_000), `answered on a new connection in ${ms.toFixed(0)} ms; ran out: ${wokeWaits.join(", ")}`)
  assert.equal(await stalled, "answered", "the read stranded before the wake goes again on a new connection rather than hanging")
  // Its log line says how far it got, which the cloud can't: it went out, on a connection kept from earlier calls, and
  // nothing came back.
  const stranded = logged.find((fields) => fields.outcome === "retry")
  assert.match(String(stranded?.reached), /^went out after \d+ ms on a connection kept from \d+ calls \(open \d+ ms, quiet \d+ ms since its last answer\); no answer in \d+ ms$/, JSON.stringify(stranded))
})

test("the account's list and a checkpoint are read to their ends while they keep arriving; a stall, or no answer, fails", { timeout: 40_000 }, async () => {
  // As on a 64 kbit/s link: a list a few hundred rows long, and a move's checkpoint, each arrive over 18 s, longer than
  // a call waits for its answer to begin (15 s). Beside them, a list whose bytes stop partway, and one never answered.
  // One deadline over headers and body failed the first two.
  const sent = { moving: 0, stalled: 0, checkpoint: 0 }
  const trickle = async (response: ServerResponse, count: (bytes: number) => void) => {
    for (let at = 0; at < 36; at += 1) {
      await sleep(500)
      response.write("x".repeat(1_000))
      count(1_000)
    }
  }
  const cloud = await fakeCloud({
    listing: async (response, nth) => {
      if (nth === 2) return // never answered: the call's own deadline ends it
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"archived":[],"pad":"`)
      if (nth === 1) {
        response.write("x".repeat(1_000))
        sent.stalled = 1_000
        return
      }
      await trickle(response, (bytes) => { sent.moving += bytes })
      response.end(`"}`)
    },
    checkpointRead: async (response) => {
      response.writeHead(200, { "content-type": "application/octet-stream" })
      await trickle(response, (bytes) => { sent.checkpoint += bytes })
      response.end()
    },
  })
  const lines: Array<Record<string, string | number | boolean>> = []
  const reported: DiagnosticEvents["cloud.request"][] = []
  const answers: DiagnosticEvents["cloud.answer"][] = []
  const ours = (route: string) => route === "sessions.list" || route === "moves.checkpoint-read"
  const mac = await signedIn(cloud, {
    log: (message, fields) => message === "cloud request" && ours(String(fields?.route)) && void lines.push(fields ?? {}),
    onRequest: (call) => ours(call.route) && void reported.push(call),
    onAnswer: (body) => void answers.push(body),
  })
  const started = performance.now()
  const moving = mac.accounts.sessionListings().then((listing) => ({ listing, ms: performance.now() - started }))
  await waitFor(() => sent.moving > 0, "the first list's bytes")
  const stalledAt = performance.now()
  const stalled = mac.accounts.sessionListings().then(() => ({ ms: -1 }), (error: Error) => ({ error, ms: performance.now() - stalledAt }))
  await waitFor(() => sent.stalled > 0, "the second list's bytes")
  const unansweredAt = performance.now()
  const unanswered = mac.accounts.sessionListings().then(() => ({ ms: -1 }), (error: Error) => ({ error, ms: performance.now() - unansweredAt }))
  const file = join(scratch, `checkpoint-${randomUUID()}`)
  const checkpoint = mac.accounts.readCheckpoint("t-1", "a".repeat(64), file)

  const slow = await moving
  assert.equal(slow.listing.seq, 7)
  assert.equal(sent.moving, 36_000)
  assert.ok(slow.ms > 17_000, `the list took ${Math.round(slow.ms)} ms, longer than 15 s`)
  await checkpoint
  assert.equal((await stat(file)).size, 36_000, "the checkpoint is written whole")

  const stop = await stalled
  assert.ok("error" in stop, "a list whose bytes stopped fails")
  // Its words say what happened and nothing a person can't use; how far it got is in the call's line.
  assert.equal(stop.error.name, "CloudAccountError")
  assert.equal(stop.error.message, "The Mako cloud's answer stopped arriving.")
  // An answer that went quiet is as unreachable as none: the list re-reads it when the cloud comes back.
  assert.equal(cloudFailure({ error: stop.error }), "unreachable")
  assert.ok(stop.ms < 18_000, `it failed ${Math.round(stop.ms)} ms after it was asked, soon after its bytes stopped`)

  const none = await unanswered
  assert.ok("error" in none, "a list never answered fails")
  assert.match(none.error.message, /^The Mako cloud didn't answer within 1[5-7] seconds\.$/)
  assert.ok(none.ms >= 14_900 && none.ms < 18_000, `it failed ${Math.round(none.ms)} ms after it was asked`)

  // Each call is reported once, as its answer begins, by its status; a body that stalls is its own event under the
  // call's ID. The lines say more: the slow list how long its body took, the stalled one what it got and how it stopped.
  const line = (body: string) => lines.filter((each) => each.route === "sessions.list" && each.body === body)
  assert.equal(line("done").length, 1)
  assert.equal(line("done")[0]?.stage, "body")
  assert.equal(line("done")[0]?.outcome, "ok")
  assert.ok(Number(line("done")[0]?.elapsedMs) > 17_000, "the slow list's body line counts its body's time")
  assert.equal(line("stalled").length, 1)
  assert.equal(line("stalled")[0]?.outcome, "stalled")
  assert.equal(line("stalled")[0]?.stall, "silent")
  assert.equal(line("stalled")[0]?.status, 200)
  assert.ok(Number(line("stalled")[0]?.receivedBytes) >= 1_000)
  const lists = reported.filter((call) => call.route === "sessions.list")
  assert.deepEqual(lists.map((call) => call.outcome).sort(), ["ok", "ok", "unreachable"], "three calls, each reported once")
  assert.deepEqual(reported.filter((call) => call.route === "moves.checkpoint-read").map((call) => call.outcome), ["ok"])
  assert.equal(answers.length, 1, "only the stalled body is an answer's event")
  const [stalledBody] = answers
  assert.deepEqual({ ...stalledBody, receivedBytes: 0, ms: 0 }, { route: "sessions.list", outcome: "stalled", stall: "silent", status: 200, receivedBytes: 0, ms: 0, correlationId: stalledBody?.correlationId })
  assert.ok(stalledBody && stalledBody.receivedBytes >= 1_000 && stalledBody.ms > 15_000)
  assert.ok(lists.some((call) => call.correlationId === stalledBody?.correlationId && call.outcome === "ok"), "under the ID its call was reported with")
})

test("an answer cut off as it stalled, or as nobody read it, is unreachable to its caller, never a refusal", () => {
  // A body's reader is told these (`timedByProgress`): the list asks again for them once the cloud is back, as for no answer.
  for (const [cut, words] of [[ANSWER_CUT.stalled, "The Mako cloud's answer stopped arriving."], [ANSWER_CUT.unread, "The Mako cloud's answer wasn't read in time."]] as const) {
    const error = cut()
    assert.ok(error instanceof CloudAccountError)
    assert.equal(error.message, words)
    assert.equal(cloudFailure({ error }), "unreachable")
  }
})

test("the host stopping ends a cloud answer whose body is still arriving", { timeout: 40_000 }, async () => {
  const cloud = await fakeCloud({
    listing: async (response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"archived":[],"pad":"`)
      // Bytes keep coming, more often than a stall: only the host's stop can end it.
      for (let at = 0; at < 40; at++) {
        await sleep(500)
        if (response.destroyed) return
        response.write("x")
      }
      response.end(`"}`)
    },
  })
  const mac = await signedIn(cloud)
  const host = new HostStopping()
  const read = host.run(() => mac.accounts.sessionListings()).then(() => "read whole", (error: Error) => `failed: ${error.name}`)
  await sleep(1_500)
  void host.stop()
  const outcome = await Promise.race([read, sleep(5_000).then(() => "still reading 5 s after the host stopped")])
  assert.equal(outcome, "failed: HostStoppingError", "the stop ends its body as it ends its headers")
  await mac.accounts.close()
})

test("an answer's body is timed by its progress: its headers by their deadline, a stall or a trickle promptly, a slow reader never", { timeout: 30_000 }, async () => {
  // As ANSWER_STALL_MS and ANSWER_SLOWEST, scaled down: 15 s becomes 600 ms, a minute's grace 1.5 s, 1 KB a second
  // a byte a millisecond.
  const stallMs = 600
  const slowest = { graceMs: 1_500, bytesPerSecond: 1_000 }
  const chunks: Array<{ wait: number; bytes: number } | "stall"> = []
  const server = createServer(async (_request, response) => {
    const plan = chunks.splice(0)
    if (plan[0] === "stall" && plan.length === 1) return // never answers: the headers' deadline ends it
    response.writeHead(200, { "content-type": "application/octet-stream" })
    for (const step of plan) {
      if (step === "stall") return
      await sleep(step.wait)
      if (response.destroyed) return
      response.write(Buffer.alloc(step.bytes, 1))
    }
    response.end()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  after(() => { server.closeAllConnections(); server.close() })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const pool = new Pool(url)
  after(() => pool.destroy())
  const read = (headersMs: number) => timedByProgress((signal) => undiciFetch(url, { signal, dispatcher: pool }), {
    headersBy: AbortSignal.timeout(headersMs),
    stallMs,
    slowest,
    rebuild: (body, from) => new UndiciResponse(body, { status: from.status, statusText: from.statusText, headers: from.headers }),
    stalled: ({ kind, received }) => new Error(`${kind} after ${received} bytes`),
    unread: () => new Error("never read"),
  })
  const bytesOf = async (response: Awaited<ReturnType<typeof read>>) => (await response.arrayBuffer()).byteLength

  // Moving: twelve chunks 150 ms apart take 1.8 s, three times the stall deadline, past the grace and longer than the
  // headers' 1 s; each chunk earns more time than it took.
  chunks.push(...Array.from({ length: 12 }, () => ({ wait: 150, bytes: 512 })))
  const moving = await read(1_000)
  assert.equal(moving.status, 200)
  assert.equal(await bytesOf(moving), 12 * 512)

  // Stalled: two chunks, then nothing; it fails a stall's time after the last.
  chunks.push({ wait: 0, bytes: 100 }, { wait: 50, bytes: 100 }, "stall")
  const stalled = await read(1_000)
  const asked = performance.now()
  await assert.rejects(bytesOf(stalled), /silent after 200 bytes/)
  const failedIn = performance.now() - asked
  assert.ok(failedIn >= stallMs && failedIn < stallMs + 1_000, `it failed ${Math.round(failedIn)} ms in`)

  // A trickle: a byte every 560 ms, each within the stall deadline (as a byte every 14 s against 15 s), fails once its
  // waiting passes the grace and what its bytes earned. A body timed by its stalls alone read all twenty, for 11 s.
  chunks.push(...Array.from({ length: 20 }, () => ({ wait: 560, bytes: 1 })))
  const trickle = await read(1_000)
  const trickled = performance.now()
  await assert.rejects(bytesOf(trickle), /slow after [1-3] bytes/)
  const cutIn = performance.now() - trickled
  assert.ok(cutIn >= slowest.graceMs && cutIn < slowest.graceMs + 1_000, `the trickle was cut ${Math.round(cutIn)} ms in`)

  // A reader that waits longer than the stall deadline and the grace between reads while the bytes are already here
  // isn't failed: neither clock runs while nothing waits on the network.
  chunks.push({ wait: 0, bytes: 64 }, { wait: 0, bytes: 64 })
  const patient = await read(1_000)
  const reader = patient.body!.getReader()
  const first = await reader.read()
  let total = first.value?.byteLength ?? 0
  await sleep(slowest.graceMs + stallMs)
  for (let next = await reader.read(); !next.done; next = await reader.read()) total += next.value.byteLength
  assert.equal(total, 128)

  // No headers: the headers' deadline ends it as before, with its own error.
  chunks.push("stall")
  await assert.rejects(read(200), { name: "TimeoutError" })
})

test("an answer nobody reads, or reads and cancels, lets its connection go", { timeout: 20_000 }, async () => {
  // One connection, a 4 MB answer a paused reader can't take whole: the next call needs that connection back. A body
  // nobody reads held it for as long as the process ran, its stream locked to the timing so neither undici's
  // collection of a dropped answer nor its body timeout let it go.
  const stallMs = 400
  let served = 0
  const server = createServer((request, response) => {
    served += 1
    if (request.url === "/small") return response.end("{}")
    response.writeHead(200, { "content-type": "application/octet-stream" })
    response.end(Buffer.alloc(4 * 1024 * 1024, 1))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  after(() => { server.closeAllConnections(); server.close() })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const pool = new Pool(url, { connections: 1 })
  after(() => pool.destroy())
  const read = (path: string) => timedByProgress((signal) => undiciFetch(`${url}${path}`, { signal, dispatcher: pool }), {
    headersBy: AbortSignal.timeout(5_000),
    stallMs,
    slowest: { graceMs: 60_000, bytesPerSecond: 1_000 },
    rebuild: (body, from) => new UndiciResponse(body, { status: from.status, statusText: from.statusText, headers: from.headers }),
    stalled: ({ received }) => new Error(`stalled after ${received} bytes`),
    unread: () => new Error("never read"),
  })
  const answeredIn = async () => {
    const asked = performance.now()
    await (await read("/small")).text()
    return performance.now() - asked
  }

  // Never read: let go a stall's time after its headers, and a read after says why.
  const unread = await read("/large")
  const waited = await answeredIn()
  assert.ok(waited >= stallMs * 0.9 && waited < stallMs + 2_000, `the next call waited ${Math.round(waited)} ms`)
  await assert.rejects(unread.arrayBuffer(), /never read/)

  // Read a little, then cancelled (as a pipeline does when its file can't be written): let go at once.
  const cancelled = await read("/large")
  const reader = cancelled.body!.getReader()
  await reader.read()
  await reader.cancel(new Error("the disk is full"))
  assert.ok(await answeredIn() < stallMs, "the next call didn't wait on a cancelled body's connection")
  assert.equal(served, 4)
})

test("a list answered after its sign-in ended is let go unread, so its connection doesn't stay held", { timeout: 30_000 }, async () => {
  // A list on a slow link, its answer arriving after the person signed out: the read refuses it without reading its
  // body, and the body is let go at once rather than holding its socket paused for as long as the process runs.
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => { release = resolve })
  let socketClosed = false
  let asked = false
  const cloud = await fakeCloud({
    listing: async (response) => {
      asked = true
      response.socket?.once("close", () => { socketClosed = true })
      await released
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"pad":"`)
      response.end(`${"x".repeat(8 * 1024 * 1024)}"}`)
    },
  })
  const mac = await signedIn(cloud)
  const listing = mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  await waitFor(() => asked, "the list asked for")
  await mac.accounts.signOut()
  release()
  assert.ok(await listing instanceof Error, "the list read after sign-out is refused")
  await waitFor(() => socketClosed, "the refused list's connection let go")
})

test("a refused answer the call drops unread lets its connection go: one whose token lapsed, an admission after a sign-out", { timeout: 30_000 }, async () => {
  // Each answer's body is large and arrives no further than its start, as on a slow link: undici holds its socket
  // until it's read or let go, and the call reads neither. Unread, the body's own timer lets it go only 15 s later.
  const closed = { lapsed: 0, admission: 0 }
  const held: Array<() => void> = []
  after(() => { for (const release of held) release() })
  const hold = (response: ServerResponse, status: number, which: keyof typeof closed) => {
    response.socket?.once("close", () => { closed[which] = performance.now() })
    response.writeHead(status, { "content-type": "application/json" })
    response.write(`{"pad":"${"x".repeat(64 * 1024)}`)
    return new Promise<void>((resolve) => held.push(resolve))
  }
  let releaseAdmission: () => void = () => undefined
  const admissionAnswered = new Promise<void>((resolve) => { releaseAdmission = resolve })
  let admissionAsked = false
  const cloud = await fakeCloud({
    listing: async (response, nth) => {
      if (nth === 0) return hold(response, 401, "lapsed")
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sessions: [], seq: 3 }))
    },
    reserving: async (response) => {
      admissionAsked = true
      await admissionAnswered
      return hold(response, 200, "admission")
    },
  })
  const mac = await signedIn(cloud)
  // The token lapsed on its way: the call asks again with a fresh one, and the first answer is let go at once.
  const listedAt = performance.now()
  assert.equal((await mac.accounts.sessionListings()).seq, 3)
  await waitFor(() => closed.lapsed > 0, "the lapsed token's answer let go")
  assert.ok(closed.lapsed - listedAt < 5_000, `let go ${Math.round(closed.lapsed - listedAt)} ms after it was asked, not when its timer ran out`)

  // An admission answered after the person signed out may have reserved a machine; its answer isn't read for that.
  const reserved = mac.accounts.reserveCloudFin({ op: "start:session:next", thread: "t-" + "a".repeat(16), inputSha256: "a".repeat(64) }).then(() => undefined, (error: Error) => error)
  await waitFor(() => admissionAsked, "the admission asked for")
  await mac.accounts.signOut()
  const answeredAt = performance.now()
  releaseAdmission()
  assert.ok(await reserved instanceof CloudRecoveryError, "the admission is held for recovery, not read")
  await waitFor(() => closed.admission > 0, "the admission's answer let go")
  assert.ok(closed.admission - answeredAt < 5_000, `let go ${Math.round(closed.admission - answeredAt)} ms after it was answered`)
})

test("the product's slowest-read rule cuts a body trickling a byte at a time at its ceiling", { timeout: 20_000 }, async () => {
  // ANSWER_STALL_MS and ANSWER_SLOWEST as the product's calls use them, scaled through `answerScale` to a twentieth:
  // a byte every 14 s becomes one every 700 ms, inside the stall's 750 ms, the minute's grace 3 s, and 1 KB a second
  // 20 KB a scaled second. Without the rule the trickle is read whole, 14 s later; a body moving at twice the slowest
  // rate is read whole past the grace, as 5,000 rows at 64 kbit/s are.
  const scale = 0.05
  let sent = 0
  const cloud = await fakeCloud({
    listing: async (response, nth) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"pad":"`)
      if (nth === 1) {
        for (let at = 0; at < 120 && !response.destroyed; at += 1) {
          await sleep(50)
          response.write("x".repeat(2_000))
        }
        if (!response.destroyed) response.end(`"}`)
        return
      }
      for (let at = 0; at < 20 && !response.destroyed; at += 1) {
        await sleep(14_000 * scale)
        if (!response.destroyed) response.write("x")
        sent += 1
      }
      if (!response.destroyed) response.end(`"}`)
    },
  })
  const answers: DiagnosticEvents["cloud.answer"][] = []
  const lines: Array<Record<string, string | number | boolean>> = []
  const mac = await signedIn(cloud, { answerScale: scale, onAnswer: (body) => void answers.push(body), log: (message, fields) => message === "cloud request" && fields?.route === "sessions.list" && void lines.push(fields) })
  const started = performance.now()
  const failed = await mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  const ms = performance.now() - started
  assert.equal(failed?.message, "The Mako cloud's answer stopped arriving.")
  assert.ok(ms >= 2_900 && ms < 4_500, `cut ${Math.round(ms)} ms after it was asked: at the grace, with a byte's time to spare`)
  assert.ok(sent < 8, `${sent} bytes came before it was cut`)
  assert.deepEqual(answers.map((answer) => [answer.outcome, answer.stall]), [["stalled", "slow"]])
  assert.equal(lines.find((line) => line.stage === "body")?.stall, "slow", "the line says a trickle, not a silence")

  const movingAt = performance.now()
  assert.equal((await mac.accounts.sessionListings()).seq, 7, "a body moving at twice the slowest rate is read whole")
  assert.ok(performance.now() - movingAt > 5_500, "past the grace")
  assert.equal(answers.length, 1)
})

/**
 * The fake cloud over TLS 1.2, behind a proxy holding every byte `delayMs` each way as it passes (0 until a test slows
 * it): a new connection's two round trips of handshake stand for TCP's and TLS 1.3's on a real path, since a proxy
 * delaying bytes can't charge for TCP's. `pairs` are the proxy's connections, each with its end toward the cloud, and
 * `opened` how many it ever took; `links` the local ports of those ends that carried a WebSocket upgrade (the links).
 */
async function slowTlsPath(cloud: Awaited<ReturnType<typeof fakeCloud>>) {
  const { key, cert } = makeDirectCertificate("localhost")
  const links = new Set<number>()
  const front = createTlsServer({ key, cert, maxVersion: "TLSv1.2" }, (clear) => {
    const far = connect(Number(new URL(cloud.url).port), "127.0.0.1")
    clear.once("data", (chunk: Buffer) => { if (/^upgrade: websocket/im.test(chunk.toString("latin1"))) links.add(clear.remotePort ?? 0) })
    clear.pipe(far).pipe(clear)
    for (const socket of [clear, far]) socket.on("error", () => { clear.destroy(); far.destroy() })
  })
  front.listen(0, "127.0.0.1")
  await once(front, "listening")
  const path = { delayMs: 0, pairs: new Map<Socket, Socket>(), links, cert, url: "", opened: 0 }
  const proxy = createTcpServer((near) => {
    // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
    const far = connect((front.address() as AddressInfo).port, "127.0.0.1")
    path.pairs.set(near, far)
    path.opened += 1
    near.on("data", (chunk) => setTimeout(() => far.destroyed || far.write(chunk), path.delayMs))
    far.on("data", (chunk) => setTimeout(() => near.destroyed || near.write(chunk), path.delayMs))
    // A close crosses the path as late as the bytes before it: the cloud closing a kept connection 5 s after it
    // answered mustn't drop the answer still on its way.
    const end = () => setTimeout(() => { path.pairs.delete(near); near.destroy(); far.destroy() }, path.delayMs)
    for (const socket of [near, far]) { socket.on("close", end); socket.on("error", end) }
  })
  proxy.listen(0, "127.0.0.1")
  await once(proxy, "listening")
  after(() => { for (const near of path.pairs.keys()) near.destroy(); proxy.close(); front.close() })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  path.url = `https://localhost:${(proxy.address() as AddressInfo).port}`
  return path
}

test("a connection that outlasts its measure's allowance leaves the account's working link on the slowed path alone", { timeout: 90_000 }, async () => {
  // The links over the same TLS path: Node's own WebSocket, which the links use, trusts the fake cloud's certificate
  // through the global dispatcher while this runs.
  const cloud = await fakeCloud()
  const path = await slowTlsPath(cloud)
  const previous = getGlobalDispatcher()
  setGlobalDispatcher(new UndiciAgent({ connect: { ca: [...rootCertificates, path.cert] } }))
  after(() => setGlobalDispatcher(previous))
  const mac = desktop({ url: path.url, cloudCertificate: path.cert })
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1) ?? "")
  await mac.until(connected, "connected")
  await waitFor(() => mac.accounts.dialRoundTrip() !== undefined, "the account link's round trip")
  const fast = mac.accounts.dialRoundTrip()
  assert.ok(fast !== undefined && fast < 1_000, `the fast path's round trip: ${fast}`)
  // undici closes an idle connection after 4 s: past that, the links' connections are the path's only ones.
  await sleep(5_000)
  const kept = [...path.pairs].filter(([, far]) => path.links.has(far.localPort ?? -1)).map(([near]) => near)
  assert.ok(kept.length > 0, "the account link's connection")

  // The path turns slow under the open link, which keeps working (its pongs come 8 s late, well within its silence's
  // minute). A list's new connection, given 15 s by the fast measure, outlasts it.
  path.delayMs = 4_000
  const opened = path.opened
  const staleAt = performance.now()
  const stale = await mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  assert.match(String(stale?.message), /^The Mako cloud didn't answer within 1[5-6] seconds\.$/)
  assert.ok(performance.now() - staleAt < 17_000)
  const since = mac.accounts.dialRoundTrip()
  assert.ok(since === undefined || since > 1_000, `the fast measure times no more dials: ${since}`)
  // A wake would have probed the link with 1.5 s past its old round trip, and on an 8 s round trip replaced it: its new
  // connection is dialled at once, and its old one closes as late as its close handshake crosses the path.
  await sleep(6_000)
  assert.equal(path.opened - opened, 1, "no connection opened since but the list's: the link wasn't dialled again")
  assert.ok(kept.every((near) => !near.destroyed), "the working link kept its connection")
})

test("a call whose answer is late after it went out leaves the path's measure standing", { timeout: 30_000 }, async () => {
  // The request left on a connection that opened at once, so the 15 s that ran out were its answer's: they say nothing
  // of how long a connection takes to open.
  const cloud = await fakeCloud({ listing: async () => undefined })
  const mac = desktop({ url: cloud.url, links: false })
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1) ?? "")
  await mac.until((state) => state.status === "signed-in", "signed in")
  await mac.accounts.optionalConnectionToken()
  const fast = mac.accounts.dialRoundTrip()
  assert.ok(fast !== undefined, "the token's request measured the path")
  const late = await mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  assert.match(String(late?.message), /^The Mako cloud didn't answer within 1[5-6] seconds\.$/)
  assert.equal(mac.accounts.dialRoundTrip(), fast, "the measure stands")
})

test("a key revoked lets the cloud's answer go unread, so its connection doesn't wait on the body", { timeout: 20_000 }, async () => {
  // The answer's body is large and arrives no further than its start, as on a slow link; the caller needs its status.
  let closedAt = 0
  const held: Array<() => void> = []
  after(() => { for (const release of held) release() })
  const cloud = await fakeCloud({
    answering: (method, path, response) => {
      if (method !== "DELETE" || !path.startsWith("/v1/keys/")) return undefined
      response.socket?.once("close", () => { closedAt = performance.now() })
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"pad":"${"x".repeat(64 * 1024)}`)
      return new Promise<void>((resolve) => held.push(resolve))
    },
  })
  const mac = await signedIn(cloud)
  const askedAt = performance.now()
  await mac.accounts.revokeApiKey("k-1")
  await waitFor(() => closedAt > 0, "the answer let go")
  assert.ok(closedAt - askedAt < 5_000, `let go ${Math.round(closedAt - askedAt)} ms after it was asked, not when its timer ran out`)
})

test("a body cut because this host is stopping isn't reported as the cloud's failure", { timeout: 20_000 }, async () => {
  let wrote = false
  const cloud = await fakeCloud({
    listing: async (response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"pad":"`)
      wrote = true
    },
  })
  const answers: DiagnosticEvents["cloud.answer"][] = []
  const mac = await signedIn(cloud, { onAnswer: (body) => void answers.push(body) })
  const host = new HostStopping()
  const listing = host.run(() => mac.accounts.sessionListings()).then(() => undefined, (error: Error) => error)
  await waitFor(() => wrote, "the list's first bytes")
  await sleep(100)
  await host.stop()
  assert.ok(await listing instanceof Error, "the read ends with the host")
  assert.deepEqual(answers, [])
})

test("a call on a new connection seconds from the cloud waits for its handshakes before its answer's deadline starts; a measure they outlast is dropped", { timeout: 90_000 }, async () => {
  // The fake cloud over TLS 1.2, behind a proxy holding every byte 4 s each way: a new connection's two round trips of
  // handshake take 16 s, as TCP's and TLS 1.3's do on a real path (a proxy delaying bytes can't charge for TCP's), and
  // its answer comes 8 s after the request goes out. One 15 s deadline from the call's start, and undici's own 10 s for
  // the handshake, failed every such call before it went out; so does a handshake allowance timed by a round trip the
  // path showed before it slowed, until that measure is dropped.
  const cloud = await fakeCloud()
  const path = await slowTlsPath(cloud)
  const mac = desktop({ url: path.url, cloudCertificate: path.cert, links: false })
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1) ?? "")
  await mac.until((state) => state.status === "signed-in", "signed in")
  await mac.accounts.sessionListings()
  // A token asked for on the fast path measures it: a dial's allowance is timed by that for the minute it stands.
  await mac.accounts.optionalConnectionToken()
  const fast = mac.accounts.dialRoundTrip()
  assert.ok(fast !== undefined && fast < 1_000, `the fast path's round trip: ${fast}`)

  // The path turns slow, and the kept connection goes: the next call opens a new one through it, given 15 s by the
  // fast measure, and its 16 s handshake outlasts that. Its connection not opening in time drops the measure.
  path.delayMs = 4_000
  for (const near of path.pairs.keys()) near.destroy()
  const staleAt = performance.now()
  const stale = await mac.accounts.sessionListings().then(() => undefined, (error: Error) => error)
  assert.match(String(stale?.message), /^The Mako cloud didn't answer within 1[5-6] seconds\.$/)
  assert.ok(performance.now() - staleAt < 17_000)
  assert.equal(mac.accounts.dialRoundTrip(), undefined, "a connection that outlasted its measure's allowance drops the measure")

  // The next call is given a new connection's most (23 s with nothing measured) for its handshakes, then its 15 s.
  // Without the measure dropped, it would be given 15 s again and fail the same way.
  const started = performance.now()
  const listing = await mac.accounts.sessionListings()
  const ms = performance.now() - started
  assert.equal(listing.seq, 0)
  assert.ok(ms > 23_000, `the list took ${Math.round(ms)} ms: 16 s of handshake, then 8 s for its answer`)
})

test("a call that fails says whether it ever left this Mac, and on which connection", async () => {
  // A server that takes connections and never answers, behind a pool of one connection: the first call goes out on a
  // new connection and hears nothing; the second never goes out at all.
  let heard = (): void => undefined
  const wentOut = new Promise<void>((resolve) => { heard = resolve })
  const silent = createTcpServer((socket) => socket.on("data", () => heard()))
  silent.listen(0, "127.0.0.1")
  await once(silent, "listening")
  const sockets = new Set<Socket>()
  silent.on("connection", (socket) => sockets.add(socket))
  after(() => {
    for (const socket of sockets) socket.destroy()
    silent.close()
  })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1/threads/t-1/records/checkpoints/abc`
  const pool = new Pool(new URL(url).origin, { connections: 1 })
  after(() => pool.destroy())
  const traces = new RequestTraces("x-test-correlation")
  const call = async (id: string, signal: AbortSignal) => {
    const trace = traces.follow(id)
    try {
      await undiciFetch(url, { method: "HEAD", headers: { "x-test-correlation": id }, dispatcher: pool, signal })
      return "answered"
    } catch {
      return trace.describe()
    } finally {
      trace.end()
    }
  }
  // Each stops in turn, not on a timer of its own: the first's abort frees the connection, and a second still waiting
  // goes out on a new one.
  const [stopFirst, stopSecond] = [new AbortController(), new AbortController()]
  const first = call(randomUUID(), stopFirst.signal)
  const second = call(randomUUID(), stopSecond.signal)
  await Promise.race([wentOut, first])
  // Long enough for the second to have gone, had a connection been free.
  await delay(50)
  stopSecond.abort()
  assert.match(await second, /^waited \d+ ms and never went out: no connection took it$/)
  stopFirst.abort()
  assert.match(await first, /^went out after \d+ ms on a new connection; no answer in \d+ ms$/)
  // A call no trace follows is left alone, and nothing listens once none is on its way.
  assert.equal(diagnosticsChannel.channel("undici:request:create").hasSubscribers, false)
})

test("a build without a cloud, or with one it may not reach, offers no sign-in", async () => {
  for (const [url, fixture, message] of [
    [undefined, false, /aren't available in this build/],
    ["not a url", false, /isn't a URL/],
    ["http://cloud.example.com", false, /must use https/],
    ["https://cloud.example.com", true, /fixture desk signs in only to a Mako cloud running on this Mac/],
  ] as const) {
    const { accounts } = desktop({ url, fixture })
    const { state } = await accounts.ready()
    assert.equal(state.status, "unavailable")
    assert.match(state.status === "unavailable" ? state.message : "", message)
    await assert.rejects(accounts.signIn(), message)
  }
  const { accounts } = desktop({ url: "http://127.0.0.1:9", fixture: true })
  assert.equal((await accounts.ready()).state.status, "signed-out", "a fixture desk may sign in to a cloud on loopback")
})

test("signing in through the browser enrolls this Mac, keeps its credential sealed, and connects", async () => {
  const cloud = await fakeCloud()
  const mac = desktop({ url: cloud.url })
  const account = await mac.accounts.signIn()
  assert.equal(account.cloud, new URL(cloud.url).host)
  assert.equal(account.state.status, "signing-in")
  const page = new URL(mac.opened[0] ?? "")
  assert.equal(page.origin + page.pathname, `${cloud.url}/sign-in`)
  assert.equal(page.searchParams.get("code_challenge_method"), "S256")
  assert.match(page.searchParams.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  assert.equal(page.searchParams.get("device_name"), "Ada's MacBook Pro")
  assert.equal(page.searchParams.get("device_kind"), "desktop")

  await mac.accounts.signIn()
  assert.equal(mac.opened.length, 2, "asking again while waiting reopens the page")
  assert.equal(mac.opened[1], mac.opened[0], "and it's the same sign-in")

  const forged = await cloud.approve(mac.opened[0] ?? "", { state: "someone-else" })
  assert.equal(forged.status, 303)
  assert.equal(forged.headers.get("location"), `${cloud.url}/sign-in/done?result=failed`)
  assert.equal(mac.accounts.account().state.status, "signing-in", "a callback with the wrong state finishes nothing")

  const browser = await cloud.approve(mac.opened[0] ?? "")
  assert.equal(browser.status, 303)
  assert.equal(browser.headers.get("location"), `${cloud.url}/sign-in/done`, "the browser lands on the cloud's done page after enrolment")
  const state = await mac.until(connected, "connected")
  assert.equal(state.status === "signed-in" && state.account.email, "ada@example.com")
  assert.equal(state.status === "signed-in" && state.kept, "keychain")
  assert.deepEqual(
    mac.states.map((entry) => (entry.status === "signed-in" ? `signed-in:${entry.connection}` : entry.status)),
    ["signing-in", "signed-in:connecting", "signed-in:connected"]
  )

  const device = [...cloud.devices.values()][0]
  assert.ok(device)
  const files = (await readdir(vault, { recursive: true })).filter((name) => /data-key$|\.json$/.test(name))
  const written = await Promise.all(files.map((name) => readFile(join(vault, name), "utf8")))
  const keyFile = JSON.parse(await readFile(join(vault, "data-key"), "utf8"))
  assert.deepEqual(keyFile.wraps.map((entry: { holder: string }) => entry.holder), [standInHolder("helper")], "the data key is kept wrapped under the keychain's key")
  assert.ok(written.some((text) => text.includes('"sealer":"aes-256-gcm"')), "the credential is written sealed")
  assert.ok(!written.some((text) => text.includes(device.credential)), "never in the clear")

  const port = new URL(page.searchParams.get("redirect_uri") ?? "").port
  await assert.rejects(fetch(`http://127.0.0.1:${port}/callback`), "the loopback listener is gone once signed in")
})

test("this Mac's reads of the broker say it reads a borrower in no project, so the cloud leaves none out", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  assert.deepEqual(await mac.accounts.borrowSnapshot(0), { grants: [], leases: [], events: [], asks: [] })
  assert.deepEqual(await mac.accounts.borrowLeases(), [])
  assert.equal(cloud.borrowReaders.length, 5)
  assert.ok(cloud.borrowReaders.every((said) => said === PROJECTLESS_READER.value), JSON.stringify(cloud.borrowReaders))
  assert.equal(PROJECTLESS_READER.header, "x-mako-borrowers")
})

for (const status of [401, 200]) test(`variable calls cannot follow a late ${status} onto a replacement device`, async () => {
  const repository = "https://github.com/acme/shop"
  const received: string[] = []
  const release = Promise.withResolvers<void>()
  const dispatched = Promise.withResolvers<void>()
  const cloud = await fakeCloud({ variableReply: async (device) => {
    received.push(device)
    if (received.length === 6) dispatched.resolve()
    await release.promise
    return status
  } })
  cloud.account.entitlements = []
  const { accounts, opened, until } = await signedIn(cloud)
  const device = await accounts.deviceId()
  assert.ok(device)
  const answers = Promise.allSettled([
    accounts.variablesHere(repository, true),
    accounts.variablesHere(repository, false),
    accounts.removeVariable("FIELD", "project", { repository }),
    accounts.takeVariables(repository),
    accounts.variables(repository),
    accounts.putVariable({ name: "FIELD", scope: "project", repository, value: "fixture" }, { account: "u1", device }),
  ])
  await dispatched.promise
  await accounts.signOut()
  await accounts.signIn()
  await cloud.approve(opened.at(-1) ?? "")
  await until(connected, "a second enrollment on the same account")
  assert.notEqual(await accounts.deviceId(), device)
  release.resolve()
  const replies = await answers
  assert.equal(received.length, 6, "no old operation is sent a second time")
  assert.ok(received.every((id) => id === device))
  assert.equal(replies.filter((reply) => reply.status === "fulfilled").length, 0, "late successes cannot supply state either")
})

test("only an explicit 401 renews a variable request on the same device", async () => {
  const received: string[] = []
  const statuses = [401, 200, 503]
  const cloud = await fakeCloud({ variableReply: async (id) => {
    received.push(id)
    return statuses.shift() ?? 200
  } })
  cloud.account.entitlements = []
  cloud.options.rotate = true
  const { accounts } = await signedIn(cloud)
  const device = await accounts.deviceId()
  const repository = "https://github.com/acme/shop"
  assert.deepEqual(await accounts.variablesHere(repository, true), [device])
  await assert.rejects(accounts.variablesHere(repository, false))
  assert.deepEqual(received, [device, device, device])
})

test("the sign-in survives a restart and reconnects from the sealed credential", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/restart"
  const first = await signedIn(cloud, { secretName })
  assert.equal(((await stat(recordPath(secretName))).mode & 0o777).toString(8), "600")
  await first.accounts.close()

  const again = desktop({ url: cloud.url, secretName })
  const resumed = await again.accounts.ready()
  assert.equal(resumed.state.status, "signed-in", "the first answer after a restart is already signed in")
  await again.until(connected, "reconnected")

  const elsewhere = desktop({ url: "http://127.0.0.1:1", secretName })
  assert.equal((await elsewhere.accounts.ready()).state.status, "signed-out", "another cloud's credential is never used")
})

test("a fresh token is handed over the open socket before the old one lapses", async () => {
  const cloud = await fakeCloud()
  cloud.options.tokenSeconds = 3
  const mac = await signedIn(cloud)
  const socket = cloud.sockets()[0]
  await sleep(2_200)
  assert.ok(cloud.calls.includes("renew"), "renewed over the socket")
  assert.equal(cloud.sockets()[0], socket, "without reconnecting")
  assert.ok(connected(mac.accounts.account().state))
})

test("a cloud clock far from this Mac's doesn't make every token look expired", async () => {
  const cloud = await fakeCloud()
  cloud.options.clockSkewSeconds = -3_600
  await signedIn(cloud)
  await sleep(1_500)
  assert.equal(cloud.calls.filter((call) => call === "POST /v1/devices/token").length, 0, "the enrolment's token is still good")
  assert.ok(!cloud.calls.includes("renew"))
})

test("a dropped connection comes back by itself; an expired token reconnects at once", async () => {
  const cloud = await fakeCloud()
  // Shown offline only once it has been down a while: here a tenth of a second, so the drop shows.
  const mac = await signedIn(cloud, { offlineAfterMs: 100 })
  cloud.dropAll()
  await mac.until((state) => state.status === "signed-in" && state.connection === "offline", "offline")
  await mac.until(connected, "reconnected after a drop")

  const refreshes = cloud.calls.filter((call) => call === "POST /v1/devices/token").length
  const before = cloud.sockets()[0]
  const { waits: expiredWaits } = await ranOut(async () => {
    cloud.closeAll(4001)
    while (cloud.sockets().length !== 1 || cloud.sockets()[0] === before) await sleep(10)
  })
  // A backoff's step is a second or more; the test's own look every 10 ms is the rest.
  assert.ok(expiredWaits.every((ms) => ms < 1_000), `no backoff for an expired token: ${expiredWaits.join(", ")}`)
  assert.ok(connected(mac.accounts.account().state), "and no flicker to offline while it reconnects")
  assert.equal(cloud.calls.filter((call) => call === "POST /v1/devices/token").length, refreshes + 1, "after exactly one refresh")
})

test("removed from another device, this Mac signs out at once and forgets its credential", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/removed"
  const mac = await signedIn(cloud, { secretName })
  const other = await signedIn(cloud)
  const own = mac.accounts.account().state
  assert.equal(own.status, "signed-in")
  const { devices } = await other.accounts.devices()
  assert.equal(devices.length, 2)
  await other.accounts.removeDevice(own.status === "signed-in" ? own.device.id : "")
  const state = await mac.until((entry) => entry.status === "signed-out", "signed out")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "removed")
  await assert.rejects(stat(recordPath(secretName)), "the credential file is gone")
  assert.ok(connected(other.accounts.account().state), "the other device stays connected")
})

test("a Mac removed while Mako was closed finds out on its first refresh", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/removed-offline"
  const mac = await signedIn(cloud, { secretName })
  await mac.accounts.close()
  for (const device of cloud.devices.values()) device.removed = true
  const again = desktop({ url: cloud.url, secretName })
  assert.equal((await again.accounts.ready()).state.status, "signed-in", "it doesn't know yet")
  const state = await again.until((entry) => entry.status === "signed-out", "signed out on resume")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "removed")
})

test("a successor credential is kept before it's used, and used from the next refresh on, across a restart", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/rotate"
  const first = await signedIn(cloud, { secretName })
  const device = [...cloud.devices.values()][0]
  assert.ok(device)
  const original = device.credential
  await first.accounts.close()

  // A day on, the cloud offers a successor with the next token: kept sealed, then used.
  cloud.options.rotate = true
  const again = desktop({ url: cloud.url, secretName })
  await again.accounts.ready()
  await again.until(connected, "connected from the sealed credential")
  assert.equal(cloud.refreshedWith.at(-1), original, "the refresh that was offered one came with the old credential")
  const successor = device.successor
  assert.ok(successor, "a successor was offered")
  assert.ok(!(await readFile(recordPath(secretName), "utf8")).includes(successor), "kept sealed, never in the clear")
  await again.accounts.close()

  // After a restart, the successor is this Mac's credential: the old one is never sent again.
  const later = desktop({ url: cloud.url, secretName })
  await later.accounts.ready()
  await later.until(connected, "connected with the successor")
  assert.equal(cloud.refreshedWith.at(-1), successor)
  assert.equal(device.credential, successor, "the cloud took the successor as the device's own")
  assert.ok(!cloud.refreshedWith.slice(cloud.refreshedWith.indexOf(successor)).includes(original), "the retired credential is never used again")
  await later.accounts.close()
})

test("a sign-in the cloud saw used from somewhere else signs this Mac out, saying so", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/reused"
  const mac = await signedIn(cloud, { secretName })
  await mac.accounts.close()
  const device = [...cloud.devices.values()][0]
  assert.ok(device)
  // Someone else's copy took over first: the credential this Mac holds is retired.
  device.retired.push(device.credential)
  device.credential = `mako_dc_${"t".repeat(43)}`
  const again = desktop({ url: cloud.url, secretName })
  await again.accounts.ready()
  const state = await again.until((entry) => entry.status === "signed-out", "signed out")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "reused")
  assert.match(state.status === "signed-out" ? state.notice?.message ?? "" : "", /used from somewhere else/)
})

/** Waits for `check` to hold, a few ms at a time, failing with `label` after five seconds. */
async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !(await check()); await new Promise((resolve) => setTimeout(resolve, 10)))
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`)
}

const InlineCursorSchema = z.object({ credential: z.string(), seen: z.number().optional() })
async function inlineCursor(store: Secrets, name: string) {
  const record = await store.read("mako-sign-in", name)
  assert.ok(record)
  return InlineCursorSchema.parse(JSON.parse(record.value))
}

/** Whether the broker's grant for the sign-in saved under `name` stands: `GrantedSecrets.write` gives it after saving. */
async function signInGranted(granted: GrantedSecrets, store: Secrets, name: string): Promise<boolean> {
  const record = await store.read("mako-sign-in", name)
  return !!record && (await granted.broker.grants()).some((grant) => grant.id === secretGrantId(record))
}

/** The last account event the sealed sign-in under `secretName` says this Mac heard. */
async function heardUpTo(secretName: string): Promise<number | undefined> {
  const record = await secrets().read("mako-sign-in", secretName)
  if (!record) return undefined
  const saved = z.object({ cloud: z.string(), account: z.object({ id: z.string() }), device: z.object({ id: z.string(), createdAt: z.string() }), seen: z.number().optional() }).parse(JSON.parse(record.value))
  return Math.max(saved.seen ?? 0, await new FileAccountEventCursors(join(scratch, "account-events")).read({ cloud: saved.cloud, account: saved.account.id, device: saved.device.id, createdAt: saved.device.createdAt }) ?? 0)
}

test("the account's stream says when a device joins, once, and a Mac that was off hears it when it's back", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/account-events"
  const heard: Array<{ seq: number; type: string; mine: boolean }> = []
  const first = await signedIn(cloud, { secretName, onAccountEvent: (event) => heard.push({ seq: event.seq, type: event.event.type, mine: event.mine }) })
  const self = [...cloud.devices.values()][0]
  assert.ok(self)
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 0`), "followed the account's stream from its start")
  const joined = (id: string) => ({ type: "device-joined", device: { id, kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
  cloud.announce(joined(randomUUID()))
  await waitFor(() => heard.length === 1, "a device that joined is said")
  assert.deepEqual(heard[0], { seq: 1, type: "device-joined", mine: false })
  cloud.announce({ type: "a-kind-this-build-doesnt-know" })
  cloud.announce({ type: "device-removed", deviceId: self.id, reason: "removed", by: null }, new Date().toISOString())
  await waitFor(() => heard.length === 2, "a removal is said, as this Mac's own")
  assert.deepEqual(heard[1], { seq: 3, type: "device-removed", mine: true }, "an unknown kind is passed over, never refused")
  // Heard, then kept: closing keeps the last one heard rather than wait for the next write.
  await first.accounts.close()
  await waitFor(async () => (await heardUpTo(secretName)) === 3, "the last event heard kept")

  // While this Mac was off a device joined; another joined before this Mac did, which isn't news to it.
  cloud.announce(joined(randomUUID()))
  const again: typeof heard = []
  const later = desktop({ url: cloud.url, secretName, onAccountEvent: (event) => again.push({ seq: event.seq, type: event.event.type, mine: event.mine }) })
  await later.accounts.ready()
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 3`), "followed on from the last event heard")
  await waitFor(() => again.length === 1, "what happened while it was off is said when it's back")
  assert.equal(again[0]?.seq, 4)
  await later.accounts.close()
  const fresh = await fakeCloud()
  fresh.announce(joined(randomUUID()), "2020-01-01T00:00:00.000Z")
  const seen: number[] = []
  const newMac = await signedIn(fresh, { secretName: "cloud/account-events-new", onAccountEvent: (event) => seen.push(event.seq) })
  await waitFor(() => fresh.subscribes.length > 0, "followed")
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(seen, [], "a device that joined before this Mac did isn't news to it")
  await newMac.accounts.close()
})

test("a number the account's stream skipped, or one it says was lost, is said as a gap, so what lists the account reads it whole again", async () => {
  const cloud = await fakeCloud()
  const gaps: Array<{ after: number; seq: number; why: string }> = []
  const heard: number[] = []
  await signedIn(cloud, { secretName: "cloud/account-gaps", onAccountEvent: (event) => heard.push(event.seq), onAccountGap: (gap) => gaps.push(gap) })
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 0`), "followed the account's stream")
  const joined = () => ({ type: "device-joined", device: { id: randomUUID(), kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
  cloud.announce(joined())
  await waitFor(() => heard.length === 1, "the first heard")
  assert.deepEqual(gaps, [], "in order: no gap")
  cloud.skip()
  cloud.announce(joined())
  await waitFor(() => heard.length === 2, "the one after the skipped number heard")
  assert.deepEqual(gaps, [{ after: 1, seq: 3, why: "skipped" }])
  cloud.announce({ type: "lost" })
  await waitFor(() => gaps.length === 2, "a lost one said")
  assert.deepEqual(gaps[1], { after: 3, seq: 4, why: "lost" })
})

test("each time the account's stream opens, and again once a dropped one is back, what reads the account's list is told", async () => {
  const cloud = await fakeCloud()
  let linked = 0
  await signedIn(cloud, { secretName: "cloud/account-linked", onAccountLinked: () => linked++ })
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 0`), "followed the account's stream")
  await waitFor(() => linked === 1, "told as it opens")
  cloud.dropAll()
  await waitFor(() => linked === 2, "told again once it's back")
})

test("account event cursors are monotonic, identity-scoped and atomic without changing newer formats", async () => {
  const directory = join(scratch, randomUUID())
  const cursors = new FileAccountEventCursors(directory)
  const scope = { cloud: "https://example.test", account: "account", device: "device", createdAt: "2026-01-01T00:00:00Z" }
  assert.equal(await cursors.read(scope), undefined)
  await Promise.all([cursors.write(scope, 7), cursors.write(scope, 3)])
  const reopened = new FileAccountEventCursors(directory)
  assert.equal(await reopened.read(scope), 7)
  assert.equal(await reopened.read({ ...scope, createdAt: "2026-01-02T00:00:00Z" }), undefined)
  const [name] = await readdir(directory)
  assert.ok(name)
  const file = join(directory, name)
  const saved = JSON.parse(await readFile(file, "utf8"))
  await writeFile(file, JSON.stringify({ ...saved, extra: { kept: true } }))
  await reopened.write(scope, 8)
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).extra, { kept: true })
  const newer = JSON.stringify({ ...saved, version: 2, reads: 1 })
  await writeFile(file, newer)
  assert.equal(await reopened.read(scope), 7)
  await assert.rejects(reopened.write(scope, 9), /cannot change/)
  assert.equal(await readFile(file, "utf8"), newer)
  await writeFile(file, JSON.stringify({ ...saved, version: 2, reads: 2 }))
  await assert.rejects(reopened.read(scope), /newer Mako/)
  await writeFile(file, " ".repeat(16 * 1024 + 1))
  await assert.rejects(reopened.read(scope), /too large/)
  await writeFile(file, JSON.stringify(saved))
  await reopened.write(scope, 10)
  assert.equal(await reopened.read(scope), 10, "a refused write does not poison the queue")
})

test("ordinary event checkpoints preserve grants; first checkpoint and clean shutdown keep the legacy cursor", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/stable-event-grant"
  const inner = memorySecrets()
  const granted = new GrantedSecrets(inner)
  let writes = 0
  const counted: Secrets = {
    durable: () => granted.durable(), read: (kind, name) => granted.read(kind, name),
    list: kind => granted.list(kind), delete: (kind, name) => granted.delete(kind, name),
    write: (kind, name, value, options) => { writes++; return granted.write(kind, name, value, options) },
  }
  const eventCursors = memoryAccountEventCursors()
  const heard: number[] = []
  const mac = await signedIn(cloud, { secretName, secrets: counted, eventCursors, onAccountEvent: event => heard.push(event.seq) })
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 0`), "following")
  const enrollmentWrites = writes
  const joined = () => ({ type: "device-joined", device: { id: randomUUID(), kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
  for (let event = 0; event < 5; event++) cloud.announce(joined())
  await waitFor(async () => (await inlineCursor(inner, secretName)).seen === 5, "first checkpoint inline for rollback")
  assert.equal(writes, enrollmentWrites + 1, "fresh enrollment gets one initial compatibility save")
  const record = await inner.read("mako-sign-in", secretName)
  assert.ok(record)
  const originalGrants = await granted.broker.grants()
  const lease = await granted.lend("mako-sign-in", secretName, { thread: "working", repository: "/work/example" }, "a running connection", "one-launch")
  assert.ok("lease" in lease)
  const device = [...cloud.devices.values()][0]!
  const scope = { cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }
  const baseline = writes
  for (let event = 0; event < 5; event++) cloud.announce(joined())
  await waitFor(async () => (await eventCursors.read(scope)) === 10, "ordinary sidecar checkpoint")
  assert.equal(writes, baseline, "ordinary checkpoints do not rewrite the credential")
  assert.equal((await inner.read("mako-sign-in", secretName))?.version, record.version)
  assert.deepEqual(await granted.broker.grants(), originalGrants)
  assert.equal((await granted.broker.lease(lease.lease.id))?.ended, undefined)
  assert.equal((await inlineCursor(inner, secretName)).seen, 5)
  assert.deepEqual(heard, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  const observer = desktop({ url: cloud.url, secretName, secrets: counted, eventCursors, links: false })
  await observer.accounts.ready()
  await observer.accounts.close()
  assert.equal(writes, baseline, "a read-only status observer must not checkpoint the credential")
  assert.equal((await inlineCursor(inner, secretName)).seen, 5)
  await mac.accounts.close()
  assert.equal((await inlineCursor(inner, secretName)).seen, 10, "the old reader's inline value is current at clean shutdown")
  assert.equal(writes, baseline + 1)
  // An empty cursor port models an old binary that cannot read the sidecar, using only the sealed inline value.
  const again = desktop({ url: cloud.url, secretName, secrets: counted, eventCursors: memoryAccountEventCursors() })
  await again.accounts.ready()
  await again.until(connected, "connected again")
  await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 10`), "resumed at the legacy inline cursor")
  assert.equal(writes, baseline + 1, "resuming a current inline value creates no grant")
  const nextLease = await granted.lend("mako-sign-in", secretName, { thread: "working", repository: "/work/example" }, "a new connection", "next-launch")
  assert.ok("lease" in nextLease)
  cloud.options.rotate = true
  cloud.closeAll(4001)
  await waitFor(() => writes > baseline + 1, "a real credential successor saved")
  await again.until(connected, "connected with the successor")
  assert.equal(writes, baseline + 2)
  assert.equal((await granted.broker.lease(nextLease.lease.id))?.ended, "revoked")
  await again.accounts.close()
  assert.equal(writes, baseline + 2, "a current inline cursor needs no extra quit save")
})

/**
 * Another host holding the borrowing lock under `folder`, the lock this host's broker takes for each change. It takes
 * the lock as a second host does, trying again while this one holds it, and says why if it never holds it.
 */
async function otherHostHolding(folder: string) {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { acquireHostLock } from "@mako/host/base/host-lock"
    const until = Date.now() + 10_000
    let lock = await acquireHostLock(process.argv[1], { purpose: "borrowing", waitMs: 0 })
    while (lock.kind !== "held" && Date.now() < until) {
      await new Promise((done) => setTimeout(done, 5))
      lock = await acquireHostLock(process.argv[1], { purpose: "borrowing", waitMs: 0 })
    }
    if (lock.kind !== "held") throw new Error("The fixture couldn't hold the borrowing lock in 10 s: " + JSON.stringify(lock))
    process.send("held")
    process.on("message", async () => { await lock.release(); process.exit(0) })
  `, folder], { stdio: ["ignore", "ignore", "pipe", "ipc"] })
  let stderr = ""
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk })
  const exited = once(child, "exit")
  const end = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await exited
  }
  try {
    await Promise.race([once(child, "spawn"), once(child, "error").then(([error]) => { throw new Error(`The lock holder didn't start: ${String(error)}`) })])
    const [message] = await Promise.race([once(child, "message"), exited.then(([code, signal]) => {
      throw new Error(`The lock holder exited before readiness (exit ${code ?? signal}): ${stderr.trim() || "no stderr"}`)
    })])
    assert.equal(message, "held")
  } catch (error) {
    await end()
    throw error
  }
  return { holding: () => child.exitCode === null && child.signalCode === null, end }
}

test("heard events are remembered while a rollback checkpoint waits for another host's lock", { timeout: 20_000 }, async () => {
  const cloud = await fakeCloud(), inner = memorySecrets(), cursors = memoryAccountEventCursors()
  const folder = join(scratch, randomUUID()), secretName = "cloud/cursor-past-lock"
  const granted = new GrantedSecrets(inner, folder)
  const mac = await signedIn(cloud, { secretName, secrets: granted, eventCursors: cursors })
  const joined = () => ({ type: "device-joined", device: { id: randomUUID(), kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
  await waitFor(() => cloud.subscribes.length > 0, "following")
  const device = [...cloud.devices.values()][0]!
  const scope = { cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }
  await waitFor(() => signInGranted(granted, inner, secretName), "sign-in granted")
  const other = await otherHostHolding(folder)
  try {
    cloud.announce(joined())
    // The first event's rollback checkpoint saves the sign-in, then waits for the other host's lock to grant it.
    await waitFor(async () => (await inlineCursor(inner, secretName)).seen === 1, "inline checkpoint saved before its grant")
    cloud.announce(joined())
    await waitFor(async () => await cursors.read(scope) === 2, "sidecar checkpoint while the grant waits")
    assert.ok(other.holding(), "the other host still holds the lock")
  } finally {
    await mac.accounts.close()
    await other.end()
    await granted.broker.close()
  }
})

test("quit bounds the rollback checkpoint and drains its broker while another process holds the lock", { timeout: 40_000 }, async (t) => {
  for (const mode of ["seeded", "cold", "hourly"]) await t.test(mode, async (t) => {
    const cloud = await fakeCloud(), inner = memorySecrets()
    const folder = join(scratch, randomUUID()), secretName = `cloud/quit-${mode}`
    let granted = new GrantedSecrets(inner, folder)
    const cursors = memoryAccountEventCursors()
    const logs: string[] = [], log = (message: string) => { logs.push(message) }
    let offset = 0
    const clock = accountEventClock(), eventClock = { ...clock, now: () => clock.now() + offset }
    let mac = await signedIn(cloud, { secretName, secrets: granted, eventCursors: cursors, eventClock, log })
    const joined = () => ({ type: "device-joined", device: { id: randomUUID(), kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
    await waitFor(() => cloud.subscribes.length > 0, "following")
    cloud.announce(joined())
    await waitFor(async () => (await inlineCursor(inner, secretName)).seen === 1, "first inline checkpoint")
    // The sign-in is saved before its grant: the other host takes the lock only once the checkpoint's grant stands, or
    // the checkpoint would still wait for it when the next one is due.
    await waitFor(() => signInGranted(granted, inner, secretName), "first inline checkpoint granted")
    if (mode === "cold") {
      await mac.accounts.close()
      await granted.broker.close()
      granted = new GrantedSecrets(inner, folder)
      mac = desktop({ url: cloud.url, secretName, secrets: granted, eventCursors: cursors, eventClock, log })
      await mac.accounts.ready()
      await mac.until(connected, "reopened without seeding grants")
      await waitFor(() => cloud.subscribes.includes(`account:${cloud.account.id} after 1`), "following again")
    }
    const device = [...cloud.devices.values()][0]!
    const scope = { cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }
    const other = await otherHostHolding(folder)
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const listing = t.mock.method(granted.broker, "grants")
      if (mode === "hourly") offset = 60 * 60_000
      cloud.announce(joined())
      await waitFor(async () => await cursors.read(scope) === 2, "latest sidecar checkpoint")
      if (mode === "hourly") await waitFor(() => listing.mock.callCount() > 0, "hourly checkpoint already waiting for the lock")
      const started = performance.now()
      await Promise.race([
        (async () => { await mac.accounts.close(); await granted.broker.close() })(),
        new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error("Quit did not drain within its checkpoint bound")), 4_000) }),
      ])
      assert.ok(logs.some(message => message.includes("quit cursor checkpoint skipped")), "the skipped checkpoint is logged")
      assert.ok(other.holding(), "quit did not require the other host to release its lock")
      t.diagnostic(`quit and broker drain with held lock: ${Math.round(performance.now() - started)} ms`)
    } finally {
      clearTimeout(deadline)
      await other.end()
      await mac.accounts.close()
      await granted.broker.close()
    }
  })
})

test("300 checkpoints create at most one compatibility grant per hour and the deadline needs no new event", { timeout: 30_000 }, async (t) => {
  const cloud = await fakeCloud()
  cloud.options.tokenSeconds = 24 * 60 * 60
  const inner = memorySecrets(), granted = new GrantedSecrets(inner)
  const given = t.mock.method(granted.broker, "grant")
  const secretName = "cloud/hourly-inline"
  let now = Date.now(), timerId = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock = { now: () => now, after(ms: number, run: () => void) { const id = ++timerId; timers.set(id, { at: now + ms, run }); return () => { timers.delete(id) } } }
  const advance = (ms: number) => {
    const target = now + ms
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > target) break
      now = next[1].at; timers.delete(next[0]); next[1].run()
    }
    now = target
  }
  const savedAt: number[] = []
  let heard = 0, checkpoint = 0
  const counted: Secrets = {
    durable: () => granted.durable(), read: (kind, name) => granted.read(kind, name), list: kind => granted.list(kind), delete: (kind, name) => granted.delete(kind, name),
    write: async (kind, name, value, options) => { const saved = await granted.write(kind, name, value, options); savedAt.push(now); return saved },
  }
  const cursors = memoryAccountEventCursors()
  let eventHeard: (() => void) | undefined
  const mac = await signedIn(cloud, { secretName, secrets: counted, eventClock: clock,
    eventCursors: { read: scope => cursors.read(scope), write: async (scope, seen) => { await cursors.write(scope, seen); checkpoint = seen } },
    onAccountEvent: () => { heard++; eventHeard?.() },
  })
  await waitFor(() => cloud.subscribes.length > 0, "following")
  const enrollment = savedAt.length
  const turn = () => new Promise<void>(resolve => setImmediate(resolve))
  const emit = async () => {
    const received = new Promise<void>(resolve => { eventHeard = resolve })
    cloud.announce({ type: "device-removed", deviceId: randomUUID(), reason: "removed", by: null })
    await received
    advance(2_000)
    await turn()
    assert.equal(checkpoint, heard)
  }
  await emit()
  assert.equal(savedAt.length, enrollment + 1)
  const first = savedAt.at(-1)!
  for (let n = 1; n < 300; n++) { advance(10_000); await emit() }
  assert.equal(savedAt.length, enrollment + 1, "300 two-second checkpoints do not mint more grants within the hour")
  assert.equal((await inlineCursor(inner, secretName)).seen, 1)
  assert.equal(checkpoint, 300)
  advance(60 * 60_000 - (now - first))
  await turn()
  assert.equal(savedAt.length, enrollment + 2, "the owned deadline catches up even without a new event")
  assert.equal(savedAt.at(-1)! - first, 60 * 60_000)
  assert.equal((await inlineCursor(inner, secretName)).seen, 300)
  assert.equal(given.mock.callCount(), enrollment + 2, "count actual grant creation, not lease events")
  await mac.accounts.close()
  assert.equal(savedAt.length, enrollment + 2, "no duplicate shutdown save when already current")
  assert.equal(timers.size, 0, "shutdown cancels every persistence deadline")
})

test("clean shutdown cannot restore the old credential behind a queued rotation", { timeout: 15_000 }, async () => {
  const cloud = await fakeCloud(), inner = memorySecrets(), cursors = memoryAccountEventCursors()
  const secretName = "cloud/inline-rotation-order"
  let hold = false, successor: string | undefined
  let entered: () => void = () => {}, release: () => void = () => {}
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const late: Secrets = {
    durable: () => inner.durable(), read: (kind, name) => inner.read(kind, name), list: kind => inner.list(kind), delete: (kind, name) => inner.delete(kind, name),
    write: async (kind, name, value, options) => {
      if (hold) { hold = false; successor = InlineCursorSchema.parse(JSON.parse(value)).credential; entered(); await gate }
      return inner.write(kind, name, value, options)
    },
  }
  const mac = await signedIn(cloud, { secretName, secrets: late, eventCursors: cursors })
  const device = [...cloud.devices.values()][0]!
  const scope = { cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }
  await waitFor(() => cloud.subscribes.length > 0, "following")
  cloud.announce({ type: "device-removed", deviceId: randomUUID(), reason: "removed", by: null })
  await waitFor(async () => (await inlineCursor(inner, secretName)).seen === 1, "first inline checkpoint")
  cloud.announce({ type: "device-removed", deviceId: randomUUID(), reason: "removed", by: null })
  await waitFor(async () => (await cursors.read(scope)) === 2, "new sidecar checkpoint")
  const original = (await inlineCursor(inner, secretName)).credential
  hold = true; cloud.options.rotate = true; cloud.closeAll(4001)
  await waiting
  let closed = false
  const closing = mac.accounts.close().then(() => { closed = true })
  await Promise.resolve()
  assert.equal(closed, false, "close joins the credential write already in flight")
  release()
  await closing
  const saved = await inlineCursor(inner, secretName)
  assert.ok(successor && successor !== original)
  assert.equal(saved.credential, successor, "the shutdown checkpoint never writes the captured old credential over its successor")
  assert.equal(saved.seen, 2)
})

test("a compatibility checkpoint keeps a successor accepted while durable storage was unavailable", { timeout: 15_000 }, async () => {
  const cloud = await fakeCloud(), inner = memorySecrets(), cursors = memoryAccountEventCursors()
  const secretName = "cloud/inline-memory-rotation"
  let available = true
  let refusedSave: () => void = () => {}
  const refused = new Promise<void>(resolve => { refusedSave = resolve })
  const store: Secrets = {
    durable: async () => { if (!available) refusedSave(); return available }, read: (kind, name) => inner.read(kind, name), list: kind => inner.list(kind), delete: (kind, name) => inner.delete(kind, name),
    write: (kind, name, value, options) => inner.write(kind, name, value, options),
  }
  const mac = await signedIn(cloud, { secretName, secrets: store, eventCursors: cursors })
  const device = [...cloud.devices.values()][0]!
  const scope = { cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }
  await waitFor(() => cloud.subscribes.length > 0, "following")
  cloud.announce({ type: "device-removed", deviceId: randomUUID(), reason: "removed", by: null })
  await waitFor(async () => (await inlineCursor(inner, secretName)).seen === 1, "first inline checkpoint")
  const original = (await inlineCursor(inner, secretName)).credential
  const subscriptions = cloud.subscribes.length
  available = false; cloud.options.rotate = true; cloud.closeAll(4001)
  await refused
  await waitFor(() => cloud.subscribes.length > subscriptions, "the new stream uses the accepted in-memory successor")
  const successor = device.successor
  assert.ok(successor && successor !== original)
  assert.equal((await inlineCursor(inner, secretName)).credential, original, "the old credential is still on disk")
  available = true; cloud.options.rotate = false
  cloud.announce({ type: "device-removed", deviceId: randomUUID(), reason: "removed", by: null })
  await waitFor(async () => (await cursors.read(scope)) === 2, "new sidecar checkpoint")
  await mac.accounts.close()
  const saved = await inlineCursor(inner, secretName)
  assert.equal(saved.credential, successor, "a restored keychain receives the accepted successor, never the old durable snapshot")
  assert.equal(saved.seen, 2)
})

test("account events are delivered while their cursor write waits, and close joins the latest checkpoint", async () => {
  const cloud = await fakeCloud()
  const eventCursors = memoryAccountEventCursors()
  let letGo: () => void = () => {}
  let entered: () => void = () => {}
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const release = new Promise<void>(resolve => { letGo = resolve })
  const heard: number[] = []
  const mac = await signedIn(cloud, {
    eventCursors: { read: scope => eventCursors.read(scope), write: async (scope, seen) => { entered(); await release; await eventCursors.write(scope, seen) } },
    onAccountEvent: event => heard.push(event.seq),
  })
  const joined = () => ({ type: "device-joined", device: { id: randomUUID(), kind: "cli", name: "build-box", platform: "Linux", enrolledBy: "device-code", from: { city: "Frankfurt", region: null, country: "DE" } } })
  await waitFor(() => cloud.subscribes.length > 0, "following")
  cloud.announce(joined())
  await waiting
  for (let event = 0; event < 4; event++) cloud.announce(joined())
  await waitFor(() => heard.length === 5, "events delivered despite the blocked writer")
  let closed = false
  const closing = mac.accounts.close().then(() => { closed = true })
  await Promise.resolve()
  assert.equal(closed, false, "close joins the writer")
  letGo()
  await closing
  const device = [...cloud.devices.values()][0]!
  assert.equal(await eventCursors.read({ cloud: cloud.url, account: cloud.account.id, device: device.id, createdAt: device.createdAt }), 5)
})

test("a sign-out the cloud didn't hear is kept sealed and finished, here or after a restart, never leaving a working credential", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/sign-out-unfinished"
  const mac = await signedIn(cloud, { secretName })
  const device = [...cloud.devices.values()][0]
  assert.ok(device)
  // The cloud fails the removal: the sign-out is finished by the next asking, here or after a restart.
  cloud.options.failRemovals = 1
  const account = await mac.accounts.signOut()
  assert.deepEqual(account.state, { status: "signed-out", finishing: true }, "signed out here at once, and said to be finishing")
  assert.equal(device.removed, false, "the cloud hasn't heard yet")
  assert.ok(!(await readFile(recordPath(`${secretName}.signing-out`), "utf8")).includes(device.credential), "the credential kept to finish it is sealed")
  await mac.accounts.close()

  // After a restart, the sign-out is finished first: the device is removed in the cloud.
  const again = desktop({ url: cloud.url, secretName })
  await again.accounts.ready()
  await waitFor(() => device.removed, "the device removed once the cloud answers")
  assert.deepEqual(again.accounts.account().state, { status: "signed-out" }, "not said to be finishing")
  // It goes once the cloud has answered, after the cloud has removed the device.
  await waitFor(() => !existsSync(recordPath(`${secretName}.signing-out`)), "the credential it kept gone")
  await again.accounts.close()
})

test("signing out removes this device from the account", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/sign-out"
  const mac = await signedIn(cloud, { secretName })
  const account = await mac.accounts.signOut()
  assert.deepEqual(account.state, { status: "signed-out" }, "no notice: the person did it")
  assert.ok([...cloud.devices.values()].every((device) => device.removed))
  await assert.rejects(stat(recordPath(secretName)))
  assert.deepEqual((await mac.accounts.signOut()).state, { status: "signed-out" }, "signing out twice is signing out once")
})

test("the browsers signed in to the account are listed, and signed out one at a time, again, or all", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/browsers" })
  const place = { city: "Tokyo", region: "Tokyo", country: "JP" }
  const at = new Date().toISOString()
  cloud.browsers.push(
    { id: "b1", method: "github", browser: "Chrome", os: "macOS", signedInAt: at, signedInFrom: null, lastSeenAt: at, lastSeenFrom: null, expiresAt: at },
    { id: "b2", method: "a method of tomorrow", browser: "Firefox", os: "Windows", signedInAt: at, signedInFrom: place, lastSeenAt: at, lastSeenFrom: place, expiresAt: at },
    { id: "b3", method: "google", browser: null, os: null, signedInAt: at, signedInFrom: null, lastSeenAt: at, lastSeenFrom: null, expiresAt: at },
  )
  const listed = await mac.accounts.browserSessions()
  assert.deepEqual(listed.map((browser) => [browser.id, browser.method]), [["b1", "github"], ["b2", null], ["b3", "google"]], "a method this build doesn't know reads as none")
  await mac.accounts.endBrowserSession("b2")
  await mac.accounts.endBrowserSession("b2")
  assert.deepEqual(cloud.browsers.map((browser) => browser.id), ["b1", "b3"], "one already signed out is done")
  assert.equal(await mac.accounts.endBrowserSessions(), 2)
  assert.deepEqual(await mac.accounts.browserSessions(), [])
  assert.equal(mac.accounts.account().state.status, "signed-in", "this Mac stays signed in")
})

test("a paired desktop without cloud can only begin the GitHub approval flow when the gateway offers it", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  const mac = await signedIn(cloud)
  cloud.offerDeviceLink(null)
  await assert.rejects(mac.accounts.githubAccount(), /unavailable|isn't available/)
  cloud.offerDeviceLink(false)
  await assert.rejects(mac.accounts.githubAccount(), /unavailable|isn't available/)
  cloud.offerDeviceLink(true)
  assert.equal(await mac.accounts.githubAccount(), null)
  await assert.rejects(mac.accounts.connectGitHub("unused"), /paired desktop/)
  assert.equal(cloud.calls.some((call) => call.startsWith("PUT") && call.endsWith("/github-account")), false)
  const { flow } = await mac.accounts.githubDeviceStart()
  assert.deepEqual(await mac.accounts.githubDevicePoll(flow), { state: "gone" })
  await mac.accounts.githubDeviceCancel(flow)
})

test("disconnect checks the enrollment and exact link, and never sends an old gateway an unconditional deletion", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  const mac = await signedIn(cloud)
  const state = mac.accounts.account().state
  assert.equal(state.status, "signed-in")
  const expected = { account: state.account.id, device: state.device.id, createdAt: state.device.createdAt, id: cloud.github.id, linkedAt: cloud.github.linkedAt }
  const disconnect = mac.accounts.githubDisconnect.bind(mac.accounts)
  for (const stale of [{ account: "another" }, { device: "other" }, { createdAt: "earlier" }, { id: "1002" }, { linkedAt: "before" }])
    assert.equal(await disconnect({ ...expected, ...stale }), "changed")
  cloud.github.source = "sign-in"
  assert.equal(await disconnect(expected), "changed")
  assert.equal(cloud.calls.some((call) => call.endsWith("/disconnect")), false)
  cloud.github.source = "linked"
  assert.equal(await disconnect(expected), "unavailable")
  cloud.answerDisconnect(409)
  assert.equal(await disconnect(expected), "changed")
  cloud.answerDisconnect(204)
  assert.equal(await disconnect(expected), "disconnected")
  assert.equal(cloud.calls.some((call) => call.startsWith("DELETE") && call.includes("/github-account")), false)
  assert.equal(mac.accounts.account().state.status, "signed-in")
})

test("only this enrollment's GitHub approval permits a fresh project read and no outcome retries it", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  let wakes = 0
  const mac = await signedIn(cloud, { onProjectReadChanged: () => { wakes++ } })
  const other = await signedIn(cloud)
  const device = await mac.accounts.deviceId()
  const sibling = await other.accounts.deviceId()
  assert.ok(device && sibling && device !== sibling)
  const signer = await softwareSigner(await newKeyPair())
  const key = { id: signer.id, spki: signer.spki, name: "Mac", device, posture: "file" as const }
  const input = { account: cloud.account.id, device, remote: "https://github.com/acme/shop", folder: join(scratch, randomUUID()),
    operation: "clone" as const, confirm: (id: string) => id === "1001" }
  const allowed = async () => true
  const posts = () => cloud.calls.filter(call => call.includes("github-access/"))
  cloud.project.device = sibling
  const wait = await mac.accounts.desktopGitRead(input, async (scope, proof) => {
    assert.equal(proof?.verified, false)
    throw new UnlistedProjectSigner(scope.githubId, () => !!proof?.current() && proof.eligible(), true)
  }, allowed).catch((error: Error) => error)
  assert.ok(wait instanceof UnlistedProjectSigner && !wait.eligible())
  assert.equal(existsSync(input.folder), false)
  assert.deepEqual(posts(), [])
  cloud.project.device = device
  cloud.project.linked = true
  assert.equal((await mac.accounts.githubDevicePoll(randomUUID())).state, "linked")
  assert.equal(wakes, 1)
  assert.deepEqual(await mac.accounts.githubAccount(), cloud.github)
  assert.equal(wakes, 1)
  assert.ok(wait.eligible())
  const sign = async (scope: DesktopGitScope) => ({ grant: await signDesktopGit(scope, cloud.url, signer, Date.now()), key })
  let siblingApproval: boolean | undefined
  assert.equal(await other.accounts.desktopGitRead({ ...input, device: sibling }, async (scope, proof) => {
    siblingApproval = proof?.verified
    return { ...await sign(scope), key: { ...key, device: sibling } }
  }, allowed), false)
  assert.equal(siblingApproval, false)
  assert.equal(await mac.accounts.desktopGitRead({ ...input, confirm: undefined }, sign, allowed), false)
  assert.equal(await mac.accounts.desktopGitRead({ ...input, confirm: () => false }, sign, allowed), false)
  assert.deepEqual(posts(), [])
  for (const status of [401, 403, 404, 409, 500, 200]) {
    cloud.project.status = status
    const count = posts().length
    assert.equal(await mac.accounts.desktopGitRead(input, async (scope, proof) => {
      assert.ok(proof?.verified && proof.eligible())
      return sign(scope)
    }, allowed), false)
    assert.deepEqual(posts().slice(count), ["POST /v1/accounts/u1/github-access/project-read"])
    assert.equal(existsSync(input.folder), false)
    const signed = cloud.project.requests.at(-1)!
    assert.equal(signed.grant.repository, "acme/shop")
    assert.ok(await desktopGitSigned(signed.grant, signed.key))
  }
  assert.equal(new Set(cloud.project.requests.map(row => row.grant.nonce)).size, 6)
  await mac.accounts.signOut()
  assert.ok(!wait.eligible())
})

test("a desktop asks only on explicit clone and an old gateway leaves the peer fallback available", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  const device = await mac.accounts.deviceId()
  assert.ok(device)
  const input = { account: cloud.account.id, device, remote: "https://github.com/acme/shop", folder: join(scratch, randomUUID()), operation: "clone" as const }
  const key = await softwareSigner(await newKeyPair())
  const signRead = (scope: DesktopGitScope) => signDesktopGit(scope, cloud.url, key, Date.now())
  const allowed = async () => true
  const requests = () => cloud.calls.filter((call) => call.includes("/github-"))
  await mac.accounts.ready()
  await mac.accounts.sessionListings()
  mac.accounts.session().close()
  assert.deepEqual(requests(), [], "opening the account session and listing Threads ask nothing about GitHub")
  assert.equal(await mac.accounts.desktopGitRead({ ...input, account: "wrong" }, signRead, allowed), false)
  assert.equal(await mac.accounts.desktopGitRead({ ...input, device: "other" }, signRead, allowed), false)
  assert.equal(await mac.accounts.desktopGitRead(input, signRead, async () => false), false)
  assert.deepEqual(requests(), [])
  assert.equal(await mac.accounts.desktopGitRead(input, signRead, allowed), false)
  assert.deepEqual(requests(), ["GET /v1/accounts/u1/github-account", "POST /v1/accounts/u1/github-access/desktop-read"])
  assert.equal(existsSync(input.folder), false)
  let current = true
  assert.equal(await mac.accounts.desktopGitRead(input, async (scope) => {
    current = false
    return signRead(scope)
  }, async () => current), false)
  assert.equal(requests().length, 3, "a placement change during signing prevents dispatch")
  assert.equal(await mac.accounts.desktopGitRead(input, async (scope) => {
    await mac.accounts.signOut()
    return signRead(scope)
  }, allowed), false)
  assert.equal(requests().length, 4, "no dispatch on a changed enrollment")
})

test("who cloud commits are authored as is read and chosen through the account, As you until chosen otherwise", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/authorship" })
  assert.deepEqual(await mac.accounts.githubAuthorship(), { as: "you", pullRequests: "mako-fallback", login: null }, "As you by default; without a token the App opens pull requests")
  assert.deepEqual(await mac.accounts.saveGitHubAuthorship("mako"), { as: "mako", pullRequests: "mako", login: null })
  assert.deepEqual(await mac.accounts.githubAuthorship(), { as: "mako", pullRequests: "mako", login: null }, "kept by the account")
  assert.deepEqual(await mac.accounts.saveGitHubAuthorship("you"), { as: "you", pullRequests: "mako-fallback", login: null })
  assert.deepEqual(cloud.calls.filter((call) => call.endsWith("/github-authorship")), ["GET", "PUT", "GET", "PUT"].map((method) => `${method} /v1/accounts/u1/github-authorship`))
})

test("a save that landed with its answer lost fails, and reading the account says it landed", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/authorship-unanswered" })
  cloud.loseAuthorshipAnswers(true)
  await assert.rejects(mac.accounts.saveGitHubAuthorship("mako"))
  cloud.loseAuthorshipAnswers(false)
  assert.deepEqual(await mac.accounts.githubAuthorship(), { as: "mako", pullRequests: "mako", login: null })
})

test("a cloud without who commits are authored as says so with no error, and any other failure stays one", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/authorship-missing" })
  cloud.answerAuthorship(404)
  assert.equal(await mac.accounts.githubAuthorship(), null, "a gateway before the route")
  cloud.answerAuthorship(500)
  await assert.rejects(mac.accounts.githubAuthorship(), "a gateway that has it and failed isn't one without it")
})

test("a move handed over goes as JSON carries its handoff, and its refusal within what the cloud keeps, so neither is lost", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/moves" })
  const move = randomUUID()
  // A handoff as the Thread store writes it: an untitled Thread's title is undefined, and so is a first Session's parent.
  const handoff: Handoff = HandoffSchema.parse({
    move, releasedAt: 1,
    source: { kind: "device", device: randomUUID() }, target: { kind: "cloud", runtime: randomUUID() },
    thread: { id: randomUUID(), owner: randomUUID(), title: undefined },
    sessions: [{ id: randomUUID(), origin: "started", parent: undefined, position: 0, generation: 2, journals: [randomUUID()] }],
  })
  assert.ok("title" in handoff.thread && handoff.thread.title === undefined, "the store's handoff carries the field, undefined")
  const handed = await mac.accounts.handOverMove("t-0123456789abcdef", move, { claim: { thread: randomUUID(), sessions: [{ id: randomUUID(), generation: 2 }], handoff }, operations: ["an operation"] })
  assert.deepEqual([handed.phase, handed.of], ["arriving", 1])
  const { claim } = MoveHandOverRequestSchema.parse(cloud.moves[0]?.body)
  assert.deepEqual(claim.handoff, JSON.parse(JSON.stringify(handoff)), "sent as JSON, undefined fields left out")
  // A failure's whole text can run to pages; the cloud keeps a sentence, so it's cut rather than refused.
  const refused = await mac.accounts.refuseMove("t-0123456789abcdef", randomUUID(), `The arrival failed: ${"x".repeat(5_000)}`)
  assert.equal(refused.kind, "refused")
  const { reason } = MoveRefuseRequestSchema.parse(cloud.moves[1]?.body)
  assert.equal(reason.length, MOVE_REASON_MAX)
  assert.ok(reason.startsWith("The arrival failed: ") && reason.endsWith("…"))

  const thread = "t-0123456789abcdef"
  for (const outcome of ["unknown", "not-applied"] as const) {
    for (const ask of [
      () => mac.accounts.moveAnswer(thread, move),
      () => mac.accounts.handOverMove(thread, move, { claim, operations: ["an operation"] }),
      () => mac.accounts.refuseMove(thread, move, "could not arrive"),
    ]) {
      cloud.moveProblems.push(problem("owner-unavailable", "Held", "c", outcome, { status: 409 }))
      await assert.rejects(ask(), (error) => error instanceof CloudRecoveryError && error.unconfirmed === (outcome === "unknown"))
    }
  }
  for (const failure of [problem("owner-unavailable", "Temporary", "c", "unknown", { status: 503 }), problem("failed", "Conflict", "c", "not-applied", { status: 409 })]) {
    cloud.moveProblems.push(failure)
    await assert.rejects(mac.accounts.moveAnswer(thread, move), { message: failure.title })
  }
  assert.equal(cloud.moves.length, 2, "no held operation was retried")
})

test("a base the cloud can't read says where on GitHub to give it access, and only ever a GitHub page", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { secretName: "cloud/bases" })
  const read = await mac.accounts.baseStandings([{ url: "https://github.com/acme/shop" }, { url: "https://github.com/acme/other" }])
  assert.deepEqual(read?.map(({ standing }) => (standing.state === "waiting" ? [standing.reason, standing.install] : standing.state)), [
    ["no-access", "https://github.com/apps/mako/installations/new"],
    ["no-access", undefined],
  ])
})

test("without a keychain the sign-in lasts until Mako quits and nothing is written", async () => {
  const cloud = await fakeCloud()
  const secretName = "cloud/no-keychain"
  const mac = await signedIn(cloud, { secretName, secrets: secrets(noKeychain) })
  const state = mac.accounts.account().state
  assert.equal(state.status === "signed-in" && state.kept, "memory")
  await assert.rejects(stat(recordPath(secretName)))
})

test("every call to the cloud goes under its own correlation ID, and is reported by route, never by path", async () => {
  const cloud = await fakeCloud()
  const reported: DiagnosticEvents["cloud.request"][] = []
  const loggedCalls: string[] = []
  const mac = await signedIn(cloud, {
    onRequest: (call) => void reported.push(call),
    log: (_message, fields) => {
      if (fields?.correlationId !== undefined) loggedCalls.push(String(fields.route))
    },
  })
  await mac.accounts.devices()
  await assert.rejects(mac.accounts.removeDevice("not-a-device"), /No such device/)
  assert.equal(await mac.accounts.moveAnswer("t-0123456789abcdef", "11111111-1111-4111-8111-111111111111"), undefined, "nobody answered the move yet")

  assert.deepEqual(
    reported.map(({ route, outcome, status }) => ({ route, outcome, status })),
    [
      { route: "devices.enroll", outcome: "ok", status: 201 },
      { route: "devices.list", outcome: "ok", status: 200 },
      { route: "devices.remove", outcome: "refused", status: 404 },
      // An answer its caller asks for is no refusal: a move's answer not there yet is how every move begins.
      { route: "moves.answer", outcome: "ok", status: 404 },
    ]
  )
  const sent = cloud.correlations.filter((id) => id !== undefined)
  assert.equal(sent.length, cloud.calls.length, "every call carries one")
  assert.deepEqual(
    reported.map((call) => call.correlationId),
    sent,
    "the ID reported is the ID the cloud saw"
  )
  assert.equal(new Set(sent).size, sent.length, "no two calls share one")
  for (const call of reported) assert.ok(Number.isInteger(call.ms) && call.ms >= 0)
  assert.deepEqual(loggedCalls, ["devices.remove"], "only what failed is logged")

  cloud.stop()
  await assert.rejects(mac.accounts.devices())
  assert.equal(reported.at(-1)?.outcome, "unreachable")
  assert.equal(reported.at(-1)?.status, undefined)
})

test("a cloud Thread made ahead is asked for as one, reported apart from a start, and its answer says when its machine is ready", async () => {
  const cloud = await fakeCloud()
  const reported: DiagnosticEvents["cloud.request"][] = []
  const mac = await signedIn(cloud, { onRequest: (call) => void reported.push(call) })
  const repository = { url: "https://github.com/octocat/Hello-World" }
  assert.deepEqual(await mac.accounts.createThread("t-0123456789abcdef", repository, { prepare: true }), { ready: false })
  assert.deepEqual(await mac.accounts.createThread("t-0123456789abcdef", repository, { prepare: true }), { ready: true }, "asked again, its machine is there")
  assert.deepEqual(await mac.accounts.createThread("t-fedcba9876543210", repository), { ready: false })
  assert.deepEqual(cloud.threads.map((made) => made.prepare === true), [true, true, false], "only a Thread made ahead says so")
  assert.deepEqual(reported.filter((call) => call.route.startsWith("threads.")).map((call) => call.route), ["threads.prepare", "threads.prepare", "threads.create"])
  // One kept ready for a Thread of this Mac's names that Thread, so the account can trust it as its standby.
  const thread = "0b6f1f2a-3c4d-4e5f-8a9b-1c2d3e4f5a6b"
  await mac.accounts.createThread("t-00112233aabbccdd", repository, { standby: true, folder: "/Users/ada/worktrees/fix", standsByFor: thread })
  assert.equal(cloud.threads.at(-1)?.standsByFor, thread)
  assert.equal(cloud.threads.at(-1)?.standby, true)
  // Never on a Thread that doesn't stand by.
  await mac.accounts.createThread("t-99887766aabbccdd", repository, { standsByFor: thread })
  assert.equal(cloud.threads.at(-1)?.standsByFor, undefined)
  // A request the cloud can't take as written is told from a refusal something else may cure: only the first is never
  // asked again as it is.
  for (const [status, malformed] of [[400, true], [401, false], [403, false], [409, false], [429, false], [500, false]] as const) {
    cloud.refuseThreads(status)
    const error = await mac.accounts.createThread("t-0011223344556677", repository, { standby: true }).then(() => undefined, (error: Error) => error)
    assert.ok(error, `${status} fails the call`)
    assert.equal(malformedForCloud({ error }), malformed, `${status}`)
  }
})

test("a move's checkpoint is sent again after a store's passing failure, and kept once by its hash", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  const file = join(mkdtempSync(join(tmpdir(), "checkpoint-")), "checkpoint.bundle")
  writeFileSync(file, "a checkpoint's bytes")
  const sha256 = "a".repeat(64)
  cloud.options.failCheckpoints = 2
  assert.deepEqual(await mac.accounts.sendCheckpoint("t-0123456789abcdef", { sha256, bytes: 20 }, file), { sent: true }, "a 500 on asking, then on sending, and it went")
  assert.equal(cloud.checkpoints.get(sha256), 20)
  assert.deepEqual(await mac.accounts.sendCheckpoint("t-0123456789abcdef", { sha256, bytes: 20 }, file), { sent: false }, "kept: not sent again")
  cloud.options.failCheckpoints = 10
  await assert.rejects(mac.accounts.sendCheckpoint("t-0123456789abcdef", { sha256: "b".repeat(64), bytes: 20 }, file), /refused that|went wrong/, "one that keeps failing is given up, saying why")
  cloud.options.failCheckpoints = 0
})

test("project bases are asked for with the repositories only, reported as their own route", async () => {
  const cloud = await fakeCloud()
  const reported: DiagnosticEvents["cloud.request"][] = []
  const mac = await signedIn(cloud, { onRequest: (call) => void reported.push(call) })
  await mac.accounts.askBases([{ url: "https://github.com/octocat/Hello-World" }])
  assert.deepEqual(cloud.bases, [{ url: "https://github.com/octocat/Hello-World" }])
  assert.equal(reported.at(-1)?.route, "bases.ask")
})

test("cancelling closes the loopback listener; a code that fails to enroll says so", async () => {
  const cloud = await fakeCloud()
  const mac = desktop({ url: cloud.url })
  await mac.accounts.signIn()
  const redirect = new URL(new URL(mac.opened[0] ?? "").searchParams.get("redirect_uri") ?? "")
  assert.deepEqual(mac.accounts.cancelSignIn().state, { status: "signed-out" })
  await assert.rejects(fetch(redirect), "nothing listens after cancelling")
  assert.deepEqual(mac.accounts.cancelSignIn().state, { status: "signed-out" }, "cancelling twice is harmless")

  await mac.accounts.signIn()
  const page = new URL(mac.opened.at(-1) ?? "")
  page.searchParams.set("code_challenge", "not-the-challenge-for-this-verifier-000000")
  const response = await cloud.approve(page.toString())
  assert.equal(response.headers.get("location"), `${cloud.url}/sign-in/done?result=failed`)
  const state = await mac.until((entry) => entry.status === "signed-out", "failed")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "failed")
  assert.match(state.status === "signed-out" ? (state.notice?.message ?? "") : "", /sign-in code isn't valid/)
  assert.equal(mac.accounts.dialRoundTrip(), undefined, "a refused enrolment gave no token, so it times no dial")
})

test("a reconnect over in seconds, after a deploy or a network change, is never shown", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  const before = mac.states.length
  cloud.dropAll()
  while (cloud.sockets().length !== 1) await sleep(10)
  await sleep(200)
  assert.ok(connected(mac.accounts.account().state))
  assert.deepEqual(mac.states.slice(before), [], "not one state changed: nothing a person could see")
})

test("a token refresh that fails while renewing is tried again, and the connection never drops", async () => {
  const cloud = await fakeCloud()
  cloud.options.tokenSeconds = 3
  const mac = await signedIn(cloud)
  const socket = cloud.sockets()[0]
  // The first renewal's refresh fails; the next try, a second later, gets one.
  cloud.options.failRefreshes = 1
  await sleep(3_400)
  assert.ok(cloud.calls.includes("renew"), "renewed over the socket after the failed refresh")
  assert.equal(cloud.sockets()[0], socket, "on the same connection")
  assert.ok(connected(mac.accounts.account().state))
})

test("with the cloud entitlement this Mac is the account's runtime, d-<device>, and answers its other devices", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  const state = mac.accounts.account().state
  const runtimeId = `d-${state.status === "signed-in" ? state.device.id : ""}`
  while (cloud.enrolments.length === 0) await sleep(10)
  assert.equal(cloud.enrolments[0]?.runtimeId, runtimeId)
  const phone = await cloud.gateway.connectClient({ kind: "client", client: "phone", deviceId: "phone-1" })
  const reply = await phone.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "files.read", target: { kind: "runtime", runtimeId }, input: Payload.of({}), correlationId: randomUUID(), actor: { kind: "client", client: "phone", deviceId: "phone-1" }, attempt: 1 })
  assert.equal(reply.ok && reply.value?.decode(), "ran on this Mac")
})

test("without the cloud entitlement nothing of the runtime ever runs; an upgrade starts it, its end stops it", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  cloud.options.tokenSeconds = 2
  const mac = await signedIn(cloud, { runtime: laptop })
  await sleep(300)
  assert.equal(cloud.runtimes().length, 0, "a free account: no runtime link at all")
  cloud.account.entitlements = ["cloud"]
  // The upgrade reaches this Mac with its next token, a second or so on here.
  while (cloud.runtimes().length === 0) await sleep(20)
  assert.ok(connected(mac.accounts.account().state))
  cloud.account.entitlements = []
  while (cloud.runtimes().length !== 0) await sleep(20)
  assert.ok(connected(mac.accounts.account().state), "the account's own connection stays")
})

test("the runtime's link comes back by itself and claims its Threads, so the gateway keeps them with it", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  const state = mac.accounts.account().state
  const runtimeId = `d-${state.status === "signed-in" ? state.device.id : ""}`
  while (cloud.enrolments.length === 0) await sleep(10)
  const generation = await cloud.gateway.assign("th-1", runtimeId)
  await sleep(100)
  for (const socket of cloud.runtimes()) socket.terminate()
  while (cloud.enrolments.length < 2) await sleep(10)
  assert.deepEqual(cloud.enrolments[1]?.threads, [{ threadId: "th-1", generation }], "claimed again on the new link")
  assert.ok(connected(mac.accounts.account().state), "and no one saw it")
})

test("a viewer connection whose upgrade the cloud never answers is given up a dial past the account link's round trip, not half a minute later", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { direct: false })
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the account link's subscription")
    cloud.held.clientUpgrades = true
    const session = mac.accounts.session()
    const stream = sessionStream("elsewhere", "first")
    const watch = session.subscribe({ stream, after: 0 })
    const ended = watch.next()
    const began = performance.now()
    let settled = false
    ended.then(() => (settled = true), () => (settled = true))
    // A follower of a conversation at work asks after each silence; here, often, so the bound is what's measured.
    while (!settled && performance.now() - began < 10_000) {
      session.probe(stream, PROBE_ANSWER_MS)
      await sleep(100)
    }
    const tookMs = performance.now() - began
    await assert.rejects(ended, { name: "LinkClosedError" }, "given up")
    // The account link's round trip on loopback is milliseconds: its slack, a dial's 3 s besides its round trips (for a
    // lost handshake packet, a fresh name lookup and the gateway's own work) and three of them, not three of 10 s.
    assert.ok(tookMs < PROBE_ANSWER_MS + 3_000 + 3_000, `given up ${Math.round(tookMs)} ms after the dial`)
    session.close()
  } finally { await mac.accounts.close() }
})

test("a viewer's dial is timed at the links' round trip; at what its token's request took only while no link shows one, and not after a wake", async () => {
  const cloud = await fakeCloud()
  // The enrolment brings the first token: answered a second late, its request took far longer than loopback's round trip.
  const TOKEN_DELAY_MS = 1_000
  cloud.options.tokenDelayMs = TOKEN_DELAY_MS
  const mac = await signedIn(cloud, { direct: false })
  cloud.options.tokenDelayMs = 0
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the account link's subscription")
    const linked = mac.accounts.dialRoundTrip()
    assert.ok(linked !== undefined && linked < 100, `the account link's loopback round trip, not the request's second: ${linked}`)
    // The links go, and their next upgrades aren't answered: nothing closer shows the path than the token's request.
    cloud.held.linkUpgrades = true
    cloud.dropAll()
    await waitFor(() => !mac.accounts.accountHeard(), "the account link gone")
    const token = mac.accounts.dialRoundTrip()
    assert.ok(token !== undefined && token >= TOKEN_DELAY_MS && token < TOKEN_DELAY_MS + 500, `the enrolment's request while no link shows one: ${token}`)
    mac.accounts.wake()
    assert.equal(mac.accounts.dialRoundTrip(), undefined, "a wake drops what the request took on the path before it")
    cloud.releaseLinks()
    await waitFor(() => mac.accounts.dialRoundTrip() !== undefined, "a link back, showing its round trip")
    const back = mac.accounts.dialRoundTrip()
    assert.ok(back !== undefined && back < 100, `the links' round trip again: ${back}`)
  } finally { await mac.accounts.close() }
})

test("a token asked for before the network changed doesn't time a dial after it: it measured the path before", async () => {
  const cloud = await fakeCloud()
  let notify = () => {}
  const mac = await signedIn(cloud, { direct: false, watchNetwork: async (changed, signal) => { notify = changed; await once(signal, "abort") } })
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the account link's subscription")
    // The links' tokens expire, and their next upgrades aren't answered, so only the refresh could show a round trip.
    const TOKEN_DELAY_MS = 1_000
    cloud.options.tokenDelayMs = TOKEN_DELAY_MS
    cloud.held.linkUpgrades = true
    const refreshes = () => cloud.calls.filter((call) => call === "POST /v1/devices/token").length
    const before = refreshes()
    cloud.closeAll(4001)
    await waitFor(() => refreshes() > before, "the links' refresh after their tokens expired")
    // The network changes while the refresh is out; the links are told after the burst's 200 ms. The refresh is timed,
    // or not, before the link dials with its token, so the dial, held, says the answer was taken.
    notify()
    await waitFor(() => cloud.heldLinks() > 0, "the link's dial with the refreshed token")
    assert.equal(mac.accounts.dialRoundTrip(), undefined, "the refresh answered after the change times nothing")
    cloud.releaseLinks()
  } finally { await mac.accounts.close() }
})

test("a viewer's dial is timed at the longer of the two links' round trips, not the account link's alone", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop, direct: false })
  try {
    await waitFor(() => cloud.enrolments.length > 0, "the runtime link's enrolment")
    // The runtime link's path is slower: a wake measures both links afresh from their answers.
    const PONG_MS = 300
    cloud.options.runtimePongMs = PONG_MS
    mac.accounts.wake()
    // Looked at until the runtime link's late answer shows, for 5 s: what it was then says which link timed the dial.
    let timed = mac.accounts.dialRoundTrip()
    for (const deadline = Date.now() + 5_000; (timed ?? 0) < PONG_MS && Date.now() < deadline; timed = mac.accounts.dialRoundTrip()) await sleep(10)
    assert.ok(timed !== undefined && timed >= PONG_MS, `the dial is timed at ${timed} ms: the account link's loopback, not the runtime link's ${PONG_MS} ms and its variation`)
    cloud.options.runtimePongMs = 0
  } finally { await mac.accounts.close() }
})

test("a token refused by a busy cloud times no dial: only a request given a token measures the path", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { direct: false })
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the account link's subscription")
    // The links' tokens expire and every refresh is answered 503; their upgrades wouldn't be answered either.
    cloud.held.linkUpgrades = true
    cloud.options.failRefreshes = 1_000
    const refreshes = () => cloud.calls.filter((call) => call === "POST /v1/devices/token").length
    cloud.closeAll(4001)
    await waitFor(() => !mac.accounts.accountHeard(), "the account link gone")
    // A wake drops the enrolment's time; the refreshes asked after it are refused.
    mac.accounts.wake()
    const before = refreshes()
    // A second refresh is asked only once the first's 503 was taken.
    await waitFor(() => refreshes() >= before + 2, "a second refresh after the wake, once the first was refused")
    assert.equal(mac.accounts.dialRoundTrip(), undefined, "the 503s time nothing")
    cloud.options.failRefreshes = 0
    cloud.releaseLinks()
  } finally { await mac.accounts.close() }
})

test("what a token's request took stands for a minute, as a link's round trip does, and one taken across a stall counts for nothing", async (t) => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { direct: false })
  const realNow = performance.now.bind(performance)
  let ahead = 0
  t.mock.method(performance, "now", () => realNow() + ahead)
  try {
    await waitFor(() => cloud.subscribes.length > 0, "the account link's subscription")
    cloud.held.linkUpgrades = true
    cloud.dropAll()
    await waitFor(() => !mac.accounts.accountHeard(), "the account link gone")
    assert.ok(mac.accounts.dialRoundTrip() !== undefined, "the enrolment's time, with no link open")
    ahead = 61_000
    const old = mac.accounts.dialRoundTrip()
    ahead = 0
    assert.equal(old, undefined, "a minute on, it no longer stands for the path")
    // The links come back; then their tokens expire, and the refresh is answered while the clock moves on 10 s (a
    // stalled process, a sleep): it measured the pause, not the path.
    cloud.releaseLinks()
    await waitFor(() => mac.accounts.accountHeard(), "the account link back after its upgrades were released")
    cloud.held.linkUpgrades = true
    cloud.options.tokenDelayMs = 300
    const refreshes = () => cloud.calls.filter((call) => call === "POST /v1/devices/token").length
    const before = refreshes()
    cloud.closeAll(4001)
    await waitFor(() => refreshes() > before, "the link's refresh after its token expired")
    ahead = 10_000
    // The refresh is timed before the link dials with its token, so the dial, held, says the answer was taken.
    await waitFor(() => cloud.heldLinks() > 0, "the link's dial with the refreshed token")
    assert.equal(mac.accounts.dialRoundTrip(), undefined, "the stalled refresh times nothing, and the enrolment's time is gone")
    cloud.options.tokenDelayMs = 0
    cloud.releaseLinks()
  } finally {
    ahead = 0
    await mac.accounts.close()
  }
})

test("a runtime link silent while it sends what another device watches is asked whether it's alive: one that answers is kept, a stalled one is replaced within seconds", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  while (cloud.enrolments.length === 0) await sleep(10)
  await sleep(SILENT_WHILE_WORKING_MS + 100)
  mac.accounts.liveSent()
  await sleep(PROBE_ANSWER_MS + 300)
  assert.equal(cloud.enrolments.length, 1, "it answered: kept")
  // Stalled: nothing it sends is read, nothing answers, and nothing closes it.
  const [socket] = cloud.runtimes()
  // `ws` keeps the TCP socket under it as `_socket`: paused, it reads nothing and answers nothing, and stays open.
  z.object({ _socket: z.instanceof(Socket) }).loose().parse(socket)._socket.pause()
  const stalled = Date.now()
  await sleep(SILENT_WHILE_WORKING_MS + 100)
  const { waits: stallWaits } = await ranOut(async () => {
    mac.accounts.liveSent()
    await waitFor(() => cloud.enrolments.length === 2, "replaced by a new link")
  })
  // Found by its probe going unanswered (1.5 s past the link's loopback round trip, a few milliseconds), and by no
  // longer wait: what ran out, not the runner's clock.
  const ranOutMs = stallWaits.filter((ms) => ms >= 1_000)
  assert.ok(ranOutMs.length === 1 && ranOutMs[0]! >= 1_500 && ranOutMs[0]! < 1_600, `found in ${Date.now() - stalled} ms, by its probe: ${ranOutMs.join(", ")} ms ran out`)
})

test("a device removed while its runtime is connected signs out, and its runtime stops", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  const other = await signedIn(cloud)
  while (cloud.runtimes().length === 0) await sleep(10)
  const own = mac.accounts.account().state
  await other.accounts.removeDevice(own.status === "signed-in" ? own.device.id : "")
  const state = await mac.until((entry) => entry.status === "signed-out", "signed out")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "removed")
  await sleep(200)
  assert.equal(cloud.runtimes().length, 0)
})

test("a Mac going to sleep says so on its runtime's link first, which stays closed until the wake; shutting down, quitting and signing out say it too", async () => {
  // Receiving enroll at the gateway is not the host having received enrolled.
  // Hold that answer to prove the test waits for the host's own readiness.
  const enrolled = Promise.withResolvers<void>()
  after(() => enrolled.resolve())
  const cloud = await fakeCloud({ runtimeEnrolled: enrolled.promise })
  let linked = 0
  const mac = await signedIn(cloud, { runtime: laptop, onRuntimeLinked: () => { linked += 1 } })
  while (cloud.enrolments.length === 0) await sleep(10)
  assert.equal(linked, 0, "the gateway's answer has not reached the host")
  enrolled.resolve()
  await waitFor(() => linked === 1, "this Mac's runtime finished enrollment")
  mac.accounts.leaving("sleep")
  await waitFor(() => cloud.runtimes().length === 0, "the runtime's link closed at once")
  assert.deepEqual(cloud.quiets, ["sleep"], "said before it closed, so the cloud takes the device as quiet now")
  // Longer than the first reconnect's backoff: a link the cloud let go isn't opened again while the Mac sleeps.
  await sleep(1_200)
  assert.equal(cloud.enrolments.length, 1, "not opened again before the wake")
  assert.ok(connected(mac.accounts.account().state), "and nothing shown for it")
  mac.accounts.wake()
  await waitFor(() => linked === 2 && cloud.enrolments.length === 2 && cloud.runtimes().length === 1, "back at the wake")

  mac.accounts.leaving("quit")
  await waitFor(() => cloud.runtimes().length === 0, "shutting down")
  mac.accounts.wake()
  await waitFor(() => linked === 3 && cloud.enrolments.length === 3 && cloud.runtimes().length === 1, "back")
  await mac.accounts.signOut()
  await waitFor(() => cloud.quiets.length === 3, "signing out")
  assert.deepEqual(cloud.quiets, ["sleep", "quit", "sign-out"])

  let otherLinked = 0
  const other = await signedIn(cloud, { runtime: laptop, onRuntimeLinked: () => { otherLinked += 1 } })
  await waitFor(() => otherLinked === 1 && cloud.runtimes().length === 1, "the other Mac's runtime")
  await other.accounts.close()
  await waitFor(() => cloud.quiets.length === 4, "quitting Mako")
  assert.equal(cloud.quiets.at(-1), "quit")
})

test("a Mac on a gateway older than the frame closes its runtime's link for the sleep all the same, and says nothing it can't", async () => {
  const cloud = await fakeCloud()
  const older: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max: QUIET_VERSION - 1 }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let linked = 0
  const mac = await signedIn(cloud, { runtime: older, onRuntimeLinked: () => { linked += 1 } })
  await waitFor(() => linked === 1, "the older gateway's runtime finished enrollment")
  mac.accounts.leaving("sleep")
  await waitFor(() => cloud.runtimes().length === 0, "closed cleanly, which any gateway hears")
  assert.deepEqual(cloud.quiets, [], "no frame it doesn't know")
  mac.accounts.wake()
  await waitFor(() => linked === 2 && cloud.enrolments.length === 2, "back at the wake")
})

test("a quiet note names a project folder's project worktree only to a gateway whose link agreed it", async () => {
  const note = (project: string): QuietNote => ({ note: randomUUID(), reason: "sleep", at: 1, threads: [{ thread: "t-device", project, sessions: [{ session: randomUUID(), generation: 1 }] }] })
  const project = "/Users/ada/.mako/worktrees/shop/both-sides"
  const cloud = await fakeCloud()
  /** The last note the gateway took, as its schema reads it. */
  const last = () => QuietNoteSchema.parse(cloud.notes.at(-1)).threads[0]!
  // Before any runtime link has agreed a version, nothing says the gateway takes it.
  const unlinked = await signedIn(cloud)
  await unlinked.accounts.quiet(note(project))
  assert.equal(cloud.notes.length, 1)
  assert.equal(last().project, undefined, "never sent blind")
  await unlinked.accounts.close()
  // A gateway whose link agrees one before it: left out, and the rest of the note goes as it was.
  const before: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max: QUIET_PROJECT_LINK_VERSION - 1 }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let linked = 0
  const older = await signedIn(cloud, { runtime: before, onRuntimeLinked: () => { linked += 1 } })
  await waitFor(() => linked === 1, "the older link enrolled")
  const sent = note(project)
  const recorded: QuietNote[] = []
  await older.accounts.quiet(sent, async (each) => void recorded.push(each))
  const { project: _left, ...rest } = sent.threads[0]!
  assert.deepEqual(cloud.notes.at(-1), { ...sent, threads: [rest] }, "only the project left out")
  assert.deepEqual(recorded, [cloud.notes.at(-1)], "what a going-away records is the note as it went")
  await older.accounts.close()
  // A gateway whose link agreed it: named, and still once the link has dropped (a Mac going away often has none).
  let agreed = 0
  const mac = await signedIn(cloud, { runtime: laptop, onRuntimeLinked: () => { agreed += 1 } })
  await waitFor(() => agreed === 1, "the link enrolled")
  await mac.accounts.quiet(note(project))
  assert.equal(last().project, project)
  mac.accounts.leaving("sleep")
  await waitFor(() => cloud.runtimes().length === 0, "the link closed for the sleep")
  await mac.accounts.quiet(note(project))
  assert.equal(last().project, project, "the version its link last agreed")
  await mac.accounts.close()
})

test("a quiet note names a project folder's other repositories only to a gateway whose link agreed them", async () => {
  const project = "/Users/ada/.mako/worktrees/shop/both-sides"
  const checkpoint = { version: 1 as const, sha256: "e".repeat(64), bytes: 300, head: "f".repeat(40), branch: "mako/both-sides", index: "1".repeat(40), work: "2".repeat(40) }
  const others = [{ path: `${project}/web`, url: "https://github.com/acme/web", branch: "mako/both-sides", checkpoint }]
  const projectFrom = "/Users/ada/shop"
  const note = (): QuietNote => ({ note: randomUUID(), reason: "sleep", at: 1, threads: [{ thread: "t-device", project, projectFrom, others, sessions: [{ session: randomUUID(), generation: 1 }] }] })
  const cloud = await fakeCloud()
  const last = () => QuietNoteSchema.parse(cloud.notes.at(-1)).threads[0]!
  // A gateway whose link agrees the project's version but not the others': the project goes, the others don't.
  const projectOnly: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max: QUIET_OTHERS_LINK_VERSION - 1 }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let linked = 0
  const older = await signedIn(cloud, { runtime: projectOnly, onRuntimeLinked: () => { linked += 1 } })
  await waitFor(() => linked === 1, "the older link enrolled")
  await older.accounts.quiet(note())
  assert.equal(last().project, project, "the project, which it takes")
  assert.equal(last().others, undefined, "never the others sent blind")
  assert.equal(last().projectFrom, undefined, "nor the folder the project mirrors")
  await older.accounts.close()
  // A gateway whose link agreed them: both named.
  let agreed = 0
  const mac = await signedIn(cloud, { runtime: laptop, onRuntimeLinked: () => { agreed += 1 } })
  await waitFor(() => agreed === 1, "the link enrolled")
  await mac.accounts.quiet(note())
  assert.equal(last().project, project)
  assert.deepEqual(last().others, others)
  assert.equal(last().projectFrom, projectFrom)
  await mac.accounts.close()
})

test("a going-away records the very note that goes, though the link agreed a lower version after the note was made", async () => {
  const project = "/Users/ada/.mako/worktrees/shop/both-sides"
  const checkpoint = { version: 1 as const, sha256: "e".repeat(64), bytes: 300, head: "f".repeat(40), branch: "mako/both-sides", index: "1".repeat(40), work: "2".repeat(40) }
  const note: QuietNote = { note: randomUUID(), reason: "sleep", at: 1, threads: [{ thread: "t-device", project, projectFrom: "/Users/ada/shop", others: [{ path: `${project}/web`, url: "https://github.com/acme/web", checkpoint }], sessions: [{ session: randomUUID(), generation: 1 }] }] }
  const cloud = await fakeCloud()
  // A gateway that agrees 26, then, on the link's next enrolment, 25: as one rolled back between the note and its send.
  let max = QUIET_OTHERS_LINK_VERSION
  const rolling: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let linked = 0
  const mac = await signedIn(cloud, { runtime: rolling, onRuntimeLinked: () => { linked += 1 } })
  await waitFor(() => linked === 1, "enrolled at 26")
  // The note is made while the link agrees 26 (readiness names the others); the link then agrees 25 before it goes.
  max = QUIET_OTHERS_LINK_VERSION - 1
  mac.accounts.leaving("sleep")
  await waitFor(() => cloud.runtimes().length === 0, "the link closed")
  mac.accounts.wake()
  await waitFor(() => linked === 2 && cloud.runtimes().length === 1, "enrolled again, at 25")
  const recorded: QuietNote[] = []
  await mac.accounts.quiet(note, async (each) => void recorded.push(each))
  const went = QuietNoteSchema.parse(cloud.notes.at(-1))
  assert.equal(went.threads[0]!.others, undefined, "the others left out, as a gateway at 25 takes it")
  assert.equal(went.threads[0]!.project, project, "the project, which 25 takes")
  assert.deepEqual(recorded, [cloud.notes.at(-1)], "recorded is exactly what went: no others the record would claim")
  // A record that can't be kept sends nothing: the way back would have no word of what went.
  const before = cloud.notes.length
  await assert.rejects(mac.accounts.quiet(note, async () => { throw new Error("disk full") }), /disk full/)
  assert.equal(cloud.notes.length, before, "nothing sent")
  await mac.accounts.close()
})

test("a quiet note names where a machine holds a folder it can't make only to a gateway that says it continues from there", async () => {
  const checkpoint = { version: 1 as const, sha256: "e".repeat(64), bytes: 300, head: "f".repeat(40), branch: "mako/both-sides", index: "1".repeat(40), work: "2".repeat(40) }
  const there = "/home/mako/projects/acme/api"
  const sessions = (folder?: string) => [{ session: randomUUID(), generation: 1, ...folder && { folder } }]
  // Threads of one note: a Windows project of two, a repository outside home, and two whose folder both places share.
  const note = (): QuietNote => ({ note: randomUUID(), reason: "sleep", at: 1, threads: [
    { thread: "t-windows", checkpoint: { ...checkpoint, standby: "t-a" }, project: there, projectFrom: "C:\\Users\\ada\\shop", others: [{ path: `${there}/web`, url: "https://github.com/acme/web", checkpoint }], sessions: sessions(`${there}/web/Src`) },
    { thread: "t-volume", checkpoint: { ...checkpoint, standby: "t-b" }, project: "/home/mako/repos/acme/api", projectFrom: "/Volumes/work/api", sessions: sessions("/home/mako/repos/acme/api") },
    { thread: "t-same", checkpoint: { ...checkpoint, standby: "t-c" }, project: "/Users/ada/trees/shop", projectFrom: "/Users/ada/shop", sessions: sessions() },
    // This device's own folder, its user being `mako`: one path for both places, whatever it looks like.
    { thread: "t-mako", checkpoint: { ...checkpoint, standby: "t-d" }, project: "/home/mako/projects/acme/api", projectFrom: "/home/mako/projects/acme/api", sessions: sessions() },
    // In a main checkout both places share, the worktree of its own branch elsewhere: only its Sessions' folders are the machine's alone.
    { thread: "t-main", checkpoint: { ...checkpoint, standby: "t-e" }, project: "/home/mako/repos/acme/api", projectFrom: "/Users/ada/api", sessions: sessions("/home/mako/repos/acme/api/Src") },
  ] })
  const unnamed = (sessions: readonly { session: string; generation: number }[]) => sessions.map(({ session, generation }) => ({ session, generation }))
  const says = { cloudPlace: false }
  const cloud = await fakeCloud({ says })
  let max = CLOUD_PLACE_LINK_VERSION - 1
  const rolling: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let linked = 0
  const mac = await signedIn(cloud, { runtime: rolling, onRuntimeLinked: () => { linked += 1 } })
  const again = async (version: number) => {
    max = version
    mac.accounts.leaving("sleep")
    await waitFor(() => cloud.runtimes().length === 0, "the link closed")
    const next = linked + 1
    mac.accounts.wake()
    await waitFor(() => linked === next && cloud.runtimes().length === 1, `enrolled again, at ${version}`)
  }
  /** Any other gateway gets the two with nothing to continue from, so they wait for this device; the others whole. None hears a Session's folder there. */
  const without = async () => {
    assert.equal(mac.accounts.takesCloudPlace(), false)
    const sent = note()
    const recorded: QuietNote[] = []
    await mac.accounts.quiet(sent, async (each) => void recorded.push(each))
    assert.deepEqual(cloud.notes.at(-1), { ...sent, threads: [...sent.threads.slice(0, 2).map(({ thread, sessions }) => ({ thread, sessions: unnamed(sessions) })), ...sent.threads.slice(2).map((each) => ({ ...each, sessions: unnamed(each.sessions) }))] })
    assert.deepEqual(recorded, [cloud.notes.at(-1)], "what a going-away records is the note as it went")
    // Alone in its note, a Thread whose other folders any gateway reads still says no Session's.
    const alone = { ...sent, note: randomUUID(), threads: sent.threads.slice(-1) }
    await mac.accounts.quiet(alone)
    assert.deepEqual(cloud.notes.at(-1), { ...alone, threads: alone.threads.map((each) => ({ ...each, sessions: unnamed(each.sessions) })) })
  }
  assert.equal(mac.accounts.takesCloudPlace(), false, "no link has agreed one yet")
  await waitFor(() => linked === 1, "the older link enrolled")
  await without()
  // One built on this package agrees the version whether or not it has the code: it says so itself, or nothing's named.
  await again(CLOUD_PLACE_LINK_VERSION)
  await without()
  says.cloudPlace = true
  await again(CLOUD_PLACE_LINK_VERSION)
  assert.equal(mac.accounts.takesCloudPlace(), true)
  const whole = note()
  await mac.accounts.quiet(whole)
  assert.deepEqual(cloud.notes.at(-1), whole)
  assert.ok(QuietNoteSchema.safeParse(cloud.notes.at(-1)).success, "a gateway reads it")
  // One rolled back since the note was made, its code or its version.
  says.cloudPlace = false
  await again(CLOUD_PLACE_LINK_VERSION)
  await without()
  says.cloudPlace = true
  await again(CLOUD_PLACE_LINK_VERSION - 1)
  await without()
  await mac.accounts.close()
})

/** Another device's call to `runtimeId` through its session, as that device. */
function callThrough(session: ReturnType<CloudAccounts["session"]>, from: CloudAccounts, runtimeId: string) {
  const state = from.account().state
  const actor = { kind: "client", client: "desktop", deviceId: state.status === "signed-in" ? state.device.id : "" } as const
  return session.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "files.read", target: { kind: "runtime", runtimeId }, input: Payload.of({}), correlationId: randomUUID(), actor, attempt: 1 })
}

test("passive changes release shared watches on a silent viewer and preserve other links without replay", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = ["devices"]
  const ran: string[] = []
  const owner = await signedIn(cloud, {
    runtime: {
      serve: (link, { runtimeId, credential, threads }) =>
        serveRuntime(link, { runtimeId, build: "test", credential, threads, handle: async ({ id }) => {
          ran.push(id)
          return { v: PROTOCOL_VERSION, id, ok: true, value: Payload.of(ran.length) }
        } }),
    },
  })
  await waitFor(() => cloud.enrolments.length === 1, "owner linked")
  const runtimeId = cloud.enrolments[0]!.runtimeId
  let notify = () => {}
  const { accounts } = await signedIn(cloud, {
    runtime: laptop, direct: false,
    watchNetwork: async (changed, signal) => {
      notify = changed
      await once(signal, "abort")
    },
  })
  try {
    await waitFor(() => cloud.enrolments.length === 2 && cloud.subscribes.length === 2, "both accounts and runtimes linked")
    const session = accounts.session()
    const streams = [`session:${runtimeId}:first`, `session:${runtimeId}:second`]
    const watches = streams.map((stream) => session.subscribe({ stream, after: 0 }))
    const healthy = accounts.session()
    assert.ok((await callThrough(session, accounts, runtimeId)).ok)
    assert.equal(cloud.clients().length, 1, "two watches and the read share one connection")
    const silent = cloud.clients()[0]!
    assert.ok((await callThrough(healthy, accounts, runtimeId)).ok)
    const kept = cloud.clients()[1]!
    cloud.silentClients.add(silent)
    const lost = callThrough(session, accounts, runtimeId)
    await waitFor(() => ran.length === 3, "owner handled the request whose answer is lost")
    const began = performance.now()
    for (let i = 0; i < 32; i++) notify()
    await Promise.all(watches.map((watch) => assert.rejects(watch.next(5_000), { name: "LinkClosedError" })))
    const reply = await lost
    assert.equal(!reply.ok && reply.problem.outcome, "unknown")
    assert.equal(cloud.clientPings.get(silent), 1)
    assert.equal(cloud.clientPings.get(kept), 1)
    assert.deepEqual(cloud.pings, { account: 1, runtime: 1 })
    const fresh = streams.map((stream) => session.subscribe({ stream, after: 1 }))
    const read = await callThrough(session, accounts, runtimeId)
    assert.equal(read.ok && read.value?.decode(), 4)
    assert.equal(new Set(ran).size, 4)
    const replacement = cloud.clients().find((socket) => socket !== silent && socket !== kept)!
    fresh.forEach((_, index) => replacement.send(encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream: streams[index]!, seq: 2, at: new Date().toISOString(), event: Payload.of(index) } })))
    assert.deepEqual(await Promise.all(fresh.map(async (watch) => (await watch.next(1_000)).event.decode())), [0, 1])
    console.log(`  viewer released two watches and read fresh answers in ${(performance.now() - began).toFixed(0)} ms`)
    assert.ok(cloud.clients().includes(kept))
    assert.equal(cloud.subscribes.length, 2)
    assert.equal(cloud.enrolments.length, 2)
  } finally {
    await accounts.close()
    await owner.accounts.close()
  }
})

test("a viewer whose answer to a wake reached its connection, not yet delivered, is kept: the host's sessions see what reaches each connection", async () => {
  const cloud = await fakeCloud()
  const { accounts } = await signedIn(cloud, { direct: false })
  try {
    const session = accounts.session()
    session.subscribe({ stream: "session:d-peer:held", after: 0 })
    await waitFor(() => cloud.clients().length === 1, "viewer connected")
    const viewer = cloud.clients()[0]!
    await callThrough(session, accounts, "d-peer")
    cloud.undeliveredClients.add(viewer)
    const asked = cloud.clientPings.get(viewer) ?? 0
    accounts.wake()
    await waitFor(() => (cloud.clientPings.get(viewer) ?? 0) > asked, "the wake asked the viewer")
    // Past the wake's check: three seconds past the connection's round trip, which is a few milliseconds here.
    await delay(4_500)
    assert.equal(viewer.readyState, viewer.OPEN, "the viewer whose answer reached its connection is kept")
    assert.deepEqual(cloud.clients(), [viewer], "and not replaced")
  } finally {
    await accounts.close()
  }
})

test("passive changes queued before sleep, while asleep or after shutdown cannot probe a viewer", async (t) => {
  const cloud = await fakeCloud()
  let notify = () => {}
  const { accounts } = await signedIn(cloud, {
    direct: false,
    watchNetwork: async (changed, signal) => {
      notify = changed
      await once(signal, "abort")
    },
  })
  const session = accounts.session()
  session.subscribe({ stream: "session:d-peer:hold", after: 0 })
  await waitFor(() => cloud.clients().length === 1, "viewer connected")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    notify()
    accounts.leaving("sleep")
    notify()
    t.mock.timers.tick(1_000)
    t.mock.timers.reset()
    // A round trip on the same socket observes any pings sent ahead of this request.
    await callThrough(session, accounts, "d-peer")
    assert.equal(cloud.clientPings.size, 0)
    accounts.wake()
    await callThrough(session, accounts, "d-peer")
    assert.deepEqual([...cloud.clientPings.values()], [1], "explicit wake resumes the viewer")
    notify()
    session.close()
    await accounts.close()
    notify()
    assert.deepEqual([...cloud.clientPings.values()], [1])
  } finally { await accounts.close() }
})

test("a follower or call draining after account shutdown cannot reopen a session", async () => {
  const cloud = await fakeCloud()
  const { accounts } = await signedIn(cloud)
  const session = accounts.session()
  const subscription = session.subscribe({ stream: "session:d-peer:drain", after: 0 })
  await waitFor(() => cloud.clients().length === 1, "watch open")
  const closing = accounts.close()
  assert.equal(await accounts.deviceId(), undefined, "a follower can no longer acquire a session as this device")
  await closing
  await assert.rejects(subscription.next())
  await waitFor(() => cloud.clients().length === 0, "watch closed")
  assert.throws(() => accounts.session(), /account connection is closed/)
  await assert.rejects(callThrough(session, accounts, "d-peer"), /account connection is closed/)
  assert.throws(() => session.subscribe({ stream: "session:d-peer:drain", after: 0 }), /account connection is closed/)
  const media = { threadId: "drain", stream: randomUUID(), request: Payload.of({}) }
  assert.throws(() => session.watch(media), /account connection is closed/)
  assert.throws(() => session.ssh(media), /account connection is closed/)
  assert.equal(cloud.clients().length, 0)
})

test("another Mac calls this one through the cloud as itself; its session renews in the socket, and signing out closes it", async () => {
  const cloud = await fakeCloud()
  // Tokens 3 s long are due as soon as they're handed out, so the session renews about every second.
  cloud.options.tokenSeconds = 3
  const mac = await signedIn(cloud, { runtime: laptop })
  const studio = await signedIn(cloud)
  const own = mac.accounts.account().state
  const runtimeId = `d-${own.status === "signed-in" ? own.device.id : ""}`
  while (cloud.enrolments.length === 0) await sleep(10)
  const session = studio.accounts.session()
  const first = await callThrough(session, studio.accounts, runtimeId)
  assert.equal(first.ok && first.value?.decode(), "ran on this Mac")
  const socket = cloud.clients()[0]
  while (!cloud.calls.includes("client renew")) await sleep(20)
  const second = await callThrough(session, studio.accounts, runtimeId)
  assert.equal(second.ok && second.value?.decode(), "ran on this Mac")
  assert.deepEqual(cloud.clients(), [socket], "renewed in place, on the same connection")
  await studio.accounts.signOut()
  while (cloud.clients().length) await sleep(10)
})

test("a device removed while its session is open signs out, and its session's connections close", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  const studio = await signedIn(cloud)
  const own = mac.accounts.account().state
  const runtimeId = `d-${own.status === "signed-in" ? own.device.id : ""}`
  while (cloud.enrolments.length === 0) await sleep(10)
  const session = studio.accounts.session()
  await callThrough(session, studio.accounts, runtimeId)
  assert.equal(cloud.clients().length, 1)
  const removing = studio.accounts.account().state
  await mac.accounts.removeDevice(removing.status === "signed-in" ? removing.device.id : "")
  const state = await studio.until((entry) => entry.status === "signed-out", "signed out")
  assert.equal(state.status === "signed-out" && state.notice?.kind, "removed")
  while (cloud.clients().length) await sleep(10)
  const later = await callThrough(session, studio.accounts, runtimeId)
  assert.equal(later.ok, false, "a signed-out device's session calls nothing")
})

test("a Mac's sessions ask both routes to another device for the owner's numbers, in the live form its followers read", () => {
  const endpoint = { kind: "runtime", runtimeId: "d-studio" } as const
  const routes = [["gateway", sessionUrls.gateway(endpoint, "https://cloud.example.com"), LIVE_FORM], ["direct", sessionUrls.direct(endpoint, { url: "https://192.0.2.10:4100" }), DIRECT_LIVE_FORM]] as const
  for (const [route, url, form] of routes) {
    assert.equal(declaredNumbered(url), true, `${route}: it reads the owner's numbers`)
    assert.equal(saidLiveForm(url.searchParams.get(LIVE_FORM_PARAM)), form, `${route}: in the form its followers read`)
  }
})

test("another device removed from the account is never reached directly again by this Mac's sessions", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud, { runtime: laptop })
  // How the session says each other device is reached, as Diagnostics reads it in the log.
  const routes: Array<Record<string, string | number | boolean>> = []
  const studio = await signedIn(cloud, { log: (message, fields) => void (message === "another device is reached another way" && routes.push({ ...fields })) })
  const own = mac.accounts.account().state
  const macId = own.status === "signed-in" ? own.device.id : ""
  const runtimeId = `d-${macId}`
  while (cloud.enrolments.length === 0) await sleep(10)
  const session = studio.accounts.session()
  await callThrough(session, studio.accounts, runtimeId)
  await waitFor(() => routes.some(route => route.stage === "route"), "the other Mac asked how else it's reached")
  cloud.announce({ type: "device-removed", deviceId: macId, reason: "removed", by: null })
  await waitFor(() => routes.some((route) => route.runtime === undefined && route.via === "gateway" && route.why === "removed"), "the removed device held to the gateway")
  session.close()
})

test("every listener of the account's calls hears each call, until it stops listening", async () => {
  // M29: the fan-out the list's cures hear the cloud answering through.
  const cloud = await fakeCloud()
  delete process.env.MAKO_CLOUD_URL
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  const account = declareCloudAccountMethods(methods, {
    environment: { dataRoot: join(scratch, randomUUID()), version: "0.4.0", build: { makoCloud: cloud.url } },
    secrets: { secrets: secrets(), adoptLegacy: () => {} },
    machine,
    emit: () => {},
    fixture: false,
    jobs: new HostJobs(),
  })
  after(() => account.stop())
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  const heard: string[] = []
  const stopFirst = account.onCloudRequest?.((call) => { if (call.route === "devices.list") heard.push(`first ${call.outcome}`) })
  account.onCloudRequest?.((call) => { if (call.route === "devices.list") heard.push(`second ${call.outcome}`) })
  await account.devices?.()
  assert.deepEqual(heard, ["first ok", "second ok"])
  stopFirst?.()
  heard.length = 0
  await account.devices?.()
  assert.deepEqual(heard, ["second ok"], "one that stopped hears nothing more")
})

test("every listener of the account's answers hears each body that broke off, and so does its diagnostics, until it stops listening", async () => {
  // The fan-out the list hears a stalled or broken answer through (`onCloudAnswer`), beside the host's own `cloud.answer`.
  const cloud = await fakeCloud({
    listing: async (response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.write(`{"seq":7,"sessions":[],"pad":"`)
      // The answer began, and its connection then broke off mid-body.
      await sleep(50)
      response.destroy()
    },
  })
  delete process.env.MAKO_CLOUD_URL
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  const recorded: DiagnosticEvents["cloud.answer"][] = []
  const account = declareCloudAccountMethods(methods, {
    environment: { dataRoot: join(scratch, randomUUID()), version: "0.4.0", build: { makoCloud: cloud.url } },
    secrets: { secrets: secrets(), adoptLegacy: () => {} },
    machine,
    emit: () => {},
    fixture: false,
    jobs: new HostJobs(),
    answer: (body) => void recorded.push(body),
  })
  after(() => account.stop())
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  const heard: string[] = []
  const stopFirst = account.onCloudAnswer?.((body) => void heard.push(`first ${body.route} ${body.outcome}`))
  account.onCloudAnswer?.((body) => void heard.push(`second ${body.route} ${body.outcome}`))
  const broken = () => account.sessionListings?.().then(() => "read", () => "failed")
  assert.equal(await broken(), "failed")
  await waitFor(() => heard.length === 2, "both listeners hearing the broken body")
  assert.deepEqual(heard, ["first sessions.list failed", "second sessions.list failed"])
  assert.deepEqual(recorded.map((body) => `${body.route} ${body.outcome}`), ["sessions.list failed"], "the host's own diagnostics heard it too")
  stopFirst?.()
  heard.length = 0
  assert.equal(await broken(), "failed")
  await waitFor(() => recorded.length === 2, "the second broken body recorded")
  assert.deepEqual(heard, ["second sessions.list failed"], "one that stopped hears nothing more")
})

test("another device removed from the account loses its direct connections to this Mac at once", async () => {
  const cloud = await fakeCloud()
  delete process.env.MAKO_CLOUD_URL
  // The gateway's published keys, and a token signed with them for another of the account's devices.
  const signing = generateKeyPairSync("ed25519")
  const jwks = JSON.stringify({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA" }] })
  const tokenFor = (device: string) => {
    const iat = Math.floor(Date.now() / 1000)
    const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url")
    const body = Buffer.from(JSON.stringify({ sub: cloud.account.id, did: device, dkd: "desktop", ent: ["cloud"], iat, exp: iat + 300, iss: "mako:test", aud: "mako:test:connect" })).toString("base64url")
    return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), signing.privateKey).toString("base64url")}`
  }
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  const account = declareCloudAccountMethods(methods, {
    environment: { dataRoot: join(scratch, randomUUID()), version: "0.4.0", build: { makoCloud: cloud.url } },
    secrets: { secrets: secrets(), adoptLegacy: () => {} },
    machine,
    emit: () => {},
    fixture: false,
    jobs: new HostJobs(),
    directRoutes: { addresses: () => ["127.0.0.1"], tailscale: async () => ({ code: 127, stdout: "" }), fetch: async () => new Response(jwks, { headers: { "content-type": "application/json" } }) },
  })
  after(() => account.stop())
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  const routes = async () => DirectRoutesSchema.parse(JSON.parse(String(await methods.invoke("mako:direct-routes", [], "web", true))))
  await waitFor(async () => (await routes()).routes.some((route) => route.kind === "lan"), "this Mac listening directly")
  const said = await routes()
  const lan = said.routes.find((route) => route.kind === "lan")
  assert.ok(lan?.cert)
  const pinned = certificateFingerprint(lan.cert)
  const open = (device: string) => {
    const socket = new WebSocket(`${lan.url}/v1/runtimes/${said.runtimeId}/clients`, subprotocols(tokenFor(device)), { agent: new HttpsAgent({ ca: lan.cert, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === pinned ? undefined : new Error("not its certificate")) }) })
    const opening = new Promise<"open" | number>((resolve) => {
      socket.once("open", () => resolve("open"))
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0))
      socket.once("error", () => resolve(0))
    })
    return { socket, opening }
  }
  const removed = randomUUID()
  const kept = randomUUID()
  const gone = open(removed)
  const stays = open(kept)
  assert.equal(await gone.opening, "open")
  assert.equal(await stays.opening, "open")
  const closed = new Promise<number>((resolve) => gone.socket.once("close", (code) => resolve(code)))
  // The account says it was removed: its token is good for minutes yet, and its connection ends now.
  cloud.announce({ type: "device-removed", deviceId: removed, reason: "removed", by: null })
  assert.equal(await Promise.race([closed, delay(3_000).then(() => "still open after 3 s")]), CLOSE_CODES.credentialRevoked)
  assert.equal(await open(removed).opening, 403, "and it's refused from then on")
  assert.equal(stays.socket.readyState, WebSocket.OPEN, "another device's connection carries on")
  stays.socket.close()
})

test("a device answers what its direct route sent, through its registered call, only of a conversation it still publishes", async () => {
  const cloud = await fakeCloud()
  delete process.env.MAKO_CLOUD_URL
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  // The host's Session publisher, as far as the direct route sees it: where its watchers are, what it keeps of each
  // conversation for them, and what it still publishes.
  let watchers: DirectSink | undefined
  const kept = new KeptUpdates(unreservedNumbers(1_000))
  const published = new Set(["c"])
  const account = declareCloudAccountMethods(methods, {
    environment: { dataRoot: join(scratch, randomUUID()), version: "0.4.0", build: { makoCloud: cloud.url } },
    secrets: { secrets: secrets(), adoptLegacy: () => {} },
    machine,
    emit: () => {},
    fixture: false,
    jobs: new HostJobs(),
    sessions: { report: () => {}, linked: () => {}, watch: () => {}, direct: (sink) => {
      sink?.from({ head: (id) => kept.head(id), open: (id) => kept.open(id), since: (id, after, reads) => kept.since(id, after, reads), unwatched: (id) => kept.drop(id) })
      watchers = sink ?? watchers
    }, published: (conversation) => published.has(conversation) },
    directRoutes: { addresses: () => ["127.0.0.1"], tailscale: async () => ({ code: 127, stdout: "" }) },
  })
  after(() => account.stop())
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  await waitFor(() => watchers !== undefined, "this Mac's direct watchers up")
  const direct = watchers
  assert.ok(direct instanceof DirectWatchers)
  const [head] = direct.watch("c", "phone", 0)
  assert.ok(head?.type === "event")
  const place = head.event.seq
  const n = kept.number("c")
  kept.keep("c", { n, text: "one" }, DIRECT_KEPT)
  direct.live("c", "one", { n })
  const asked = async () => DirectTailSchema.nullable().parse(JSON.parse(String(await methods.invoke("mako:direct-tail", ["c", place, DIRECT_LIVE_FORM]))))
  assert.deepEqual(await asked(), { head: place + 1, lines: ["one"] })
  // Archived, or no longer shared, while it's kept: the call says nothing of it.
  published.delete("c")
  assert.equal(await asked(), null)
})

test("a late 401 never retries another enrollment’s sign-in withdrawal", async () => {
  const entered = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<number>()
  let sent = 0
  const cloud = await fakeCloud({ withdrawal: async () => {
    sent++
    entered.resolve()
    return answer.promise
  } })
  const mac = await signedIn(cloud)
  const original = mac.accounts.signInEnrollment()
  const removal = assert.rejects(mac.accounts.removeAccountSignIn("claude", "work"))
  await entered.promise
  await mac.accounts.signOut()
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1) ?? "")
  await mac.until(connected, "re-enrolled")
  assert.notEqual(mac.accounts.signInEnrollment(), original)
  answer.resolve(401)
  await removal
  assert.equal(sent, 1)
})

test("a grant or a revoke while signed in reads the sign-ins again, with nothing else asking", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  cloud.options.tokenSeconds = 2
  delete process.env.MAKO_CLOUD_URL
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const shown: CloudSignInsState[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  const dataRoot = join(scratch, randomUUID())
  const account = declareCloudAccountMethods(
    methods,
    {
      environment: { dataRoot, version: "0.4.0", build: { makoCloud: cloud.url } },
      secrets: { secrets: secrets(), adoptLegacy: () => {} },
      machine,
      emit: (event) => {
        if (event.type === "cloud-sign-ins") shown.push(event.signIns)
      },
      fixture: false,
      jobs: new HostJobs(),
      // No harnesses here, so there is nothing of this Mac’s to read.
      harnessSignIns: (options) => new CloudSignInSync({ ...options, accounts: new HarnessAccounts(registry, new AccountRoot(join(scratch, "user"))), capabilities: registry }),
    }
  )
  after(() => account.stop())
  const until = async (blocked: string | undefined, label: string) => {
    const deadline = Date.now() + 5_000
    while (!shown.length || shown.at(-1)?.blocked !== blocked) {
      if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}; last shown ${JSON.stringify(shown.at(-1))}`)
      await sleep(20)
    }
  }
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  while (!(await account.deviceId())) await sleep(10)
  // As Settings reads it: an account without the cloud can't keep sign-ins there.
  const read = z.object({ sharing: z.literal(false), blocked: z.string().optional() }).loose()
  assert.equal(read.parse(JSON.parse(z.string().parse(await methods.invoke("mako:cloud-sign-ins", [], "web", true)))).blocked, "no-cloud")
  shown.length = 0
  cloud.account.entitlements = ["cloud"]
  // The grant reaches this Mac with its next token, a second or so on here, and the sign-ins follow it.
  await until(undefined, "the grant")
  cloud.account.entitlements = []
  await until("no-cloud", "the revoke")
})

test("the cloud answering the account's link reaches each listener the host's account gives it to, until it lets go", async () => {
  const cloud = await fakeCloud()
  delete process.env.MAKO_CLOUD_URL
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const opened: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error("Not used by the account")
  }
  const machine: Machine = { kind: "present", offer: unused, reveal: unused, open: unused, openUrl: async (url) => void opened.push(url), chooseFolder: unused, defaultBrowser: unused, thumbnail: unused }
  const account = declareCloudAccountMethods(methods, {
    environment: { dataRoot: join(scratch, randomUUID()), version: "0.4.0", build: { makoCloud: cloud.url } },
    secrets: { secrets: secrets(), adoptLegacy: () => {} },
    machine,
    emit: () => {},
    fixture: false,
    jobs: new HostJobs(),
    // Ownership waits, so the link is pinged when asked, as while away notes are held.
    waitingForAccount: () => true,
  })
  after(() => account.stop())
  let answered = 0
  let kept = 0
  const stop = account.onAccountAnswered?.(() => { answered += 1 })
  const keep = account.onAccountAnswered?.(() => { kept += 1 })
  after(() => keep?.())
  await methods.invoke("mako:cloud-sign-in", [])
  await cloud.approve(opened[0] ?? "")
  await waitFor(() => cloud.pings.account > 0, "the account's link pinged")
  await waitFor(() => answered > 0 && kept > 0, "its pong heard by each listener")
  stop?.()
  const heard = answered
  const keptHeard = kept
  // The cloud answers again. The listener still held hearing it is what says it arrived, so the one let go would have
  // heard it in the same turn: no ping's timer is waited on.
  cloud.pong()
  await waitFor(() => kept > keptHeard, "the cloud's next answer heard by the listener still held")
  assert.equal(answered, heard, "a listener let go hears no more")
})

test("cloud Fin limits come from the signed-in account and clear on sign-out; an old gateway grants nothing", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const limits: CloudFinStatus = { at: Date.now(), day: new Date().toISOString().slice(0, 10), planSandboxes: 3, sandboxCentsPerHour: 20, runningSandboxes: 1, dailySpendCents: 100, spentTodayCents: 4, reservedTodayCents: 21 }
  let answer: CloudFinStatus | null = limits
  let pushed = 0
  const cloud = await fakeCloud({ finLimits: () => answer })
  const mac = await signedIn(cloud, { onFinLimitsChanged: () => { pushed += 1 } })
  assert.equal(mac.accounts.heldCloudFinLimits(), undefined)
  assert.deepEqual(await mac.accounts.cloudFinLimits(), limits)
  assert.deepEqual(mac.accounts.heldCloudFinLimits(), limits)
  const pushes = pushed
  assert.deepEqual(await mac.accounts.cloudFinLimits(), limits)
  assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, 1, "a fresh cache never refetches")
  assert.equal(pushed, pushes)
  now += 30_001
  answer = null
  assert.equal(await mac.accounts.cloudFinLimits(), null)
  assert.equal(mac.accounts.heldCloudFinLimits(), undefined)
  now += 30_001
  answer = limits
  await mac.accounts.cloudFinLimits()
  await mac.accounts.signOut()
  assert.equal(mac.accounts.heldCloudFinLimits(), undefined)
  assert.equal(await mac.accounts.cloudFinLimits(), null)
})


test("cloud Fin limits are read per change the account says, not every 30 seconds; a cloud that says none is polled as before", async (t) => {
  let now = Date.UTC(2026, 10, 29, 12)
  t.mock.method(Date, "now", () => now)
  const CHANGES = 3
  /** An hour of the host's job (every `CLOUD_FIN_LIMITS_MS`), the account changing its limits `CHANGES` times. */
  const hour = async (says: boolean): Promise<number> => {
    let revision = 1
    const limits = (): CloudFinStatus => ({ at: now, day: "2026-11-29", unavailable: "usage", runningSandboxes: 0, reservedTodayCents: 0, ...(says && { revision }) })
    const cloud = await fakeCloud({ finLimits: limits })
    const mac = await signedIn(cloud)
    const before = cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length
    for (let tick = 0; tick < 120; tick += 1) {
      if (tick && tick % 30 === 0) {
        revision += 1
        mac.accounts.heardFinLimits(revision)
        // The same word again (a resend, this Mac's own change heard back) reads nothing more.
        mac.accounts.heardFinLimits(revision)
      }
      await mac.accounts.cloudFinLimits(30_000)
      now += 30_000
    }
    return cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length - before
  }
  const polled = await hour(false)
  const pushed = await hour(true)
  console.log(`cloud Fin limits over an hour of 30-second ticks, ${CHANGES} changes: ${polled} reads polled, ${pushed} pushed`)
  assert.equal(polled, 120, "a cloud that says nothing of its changes is read every 30 seconds, as before")
  assert.equal(pushed, 1 + CHANGES, "one that says its changes is read at the start and once per change")
})


test("a Fin's placement reads the cloud Fin limits again once they're due, with no client watching to run the job", async (t) => {
  // An Apex places Fins overnight with no window open: the job that reads ahead waits on a client, and midnight UTC passes.
  let now = Date.UTC(2026, 10, 29, 23, 30)
  t.mock.method(Date, "now", () => now)
  const day = () => new Date(now).toISOString().slice(0, 10)
  const limits = (): CloudFinStatus => ({ at: now, day: day(), planSandboxes: 3, sandboxCentsPerHour: 20, runningSandboxes: 0, dailySpendCents: 100, spentTodayCents: day() === "2026-11-29" ? 100 : 0, reservedTodayCents: 0, revision: 1 })
  const cloud = await fakeCloud({ finLimits: limits })
  let pushed = 0
  const mac = await signedIn(cloud, { onFinLimitsChanged: () => { pushed += 1 } })
  const reads = () => cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length
  await mac.accounts.cloudFinLimits()
  const first = reads()
  for (let look = 0; look < 50; look += 1) assert.equal(mac.accounts.currentCloudFinLimits()?.spentTodayCents, 100)
  await sleep(20)
  assert.equal(reads(), first, "a fresh reading answers every look without a request")
  now = Date.UTC(2026, 10, 30, 0, 0, 1)
  const before = pushed
  assert.equal(mac.accounts.currentCloudFinLimits()?.day, "2026-11-29", "the look past its refresh answers with what's held, at once")
  for (let look = 0; look < 50; look += 1) mac.accounts.currentCloudFinLimits()
  for (const deadline = performance.now() + 5_000; pushed === before; await sleep(10)) assert.ok(performance.now() < deadline, "the reading behind it arrived")
  assert.equal(reads(), first + 1, "one read for every look past the refresh")
  assert.deepEqual(mac.accounts.currentCloudFinLimits(), limits(), "the new day's reading, with its spend started over")
  await sleep(20)
  assert.equal(reads(), first + 1)
})


test("cloud Fin refresh is single-flight and publishes on completion", async () => {
  const pending = Promise.withResolvers<CloudFinStatus | null>()
  const cloud = await fakeCloud({ finLimits: () => pending.promise })
  let pushed = 0
  const mac = await signedIn(cloud, { onFinLimitsChanged: () => { pushed += 1 } })
  const first = mac.accounts.cloudFinLimits()
  const second = mac.accounts.cloudFinLimits()
  await waitFor(() => cloud.calls.some((call) => call === "GET /v1/cloud/fins"), "the background refresh reached the fake cloud")
  assert.equal(mac.accounts.heldCloudFinLimits(), undefined, "held reads stay immediate while the request waits")
  assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, 1)
  const before = pushed
  const result: CloudFinStatus = { at: Date.now(), day: new Date().toISOString().slice(0, 10), unavailable: "policy", runningSandboxes: 0, reservedTodayCents: 0 }
  pending.resolve(result)
  assert.deepEqual(await first, result)
  assert.deepEqual(await second, result)
  assert.equal(pushed, before + 1, "subscribers hear the completed background result once")
  assert.deepEqual(mac.accounts.heldCloudFinLimits(), result)
})


test("replayed Fin changes share one follow-up read and publish only the new answer", async () => {
  const pending = Promise.withResolvers<CloudFinStatus>()
  const status: CloudFinStatus = { at: Date.now(), day: new Date().toISOString().slice(0, 10), unavailable: "usage", runningSandboxes: 0, reservedTodayCents: 0, revision: 20 }
  let reads = 0
  const cloud = await fakeCloud({ finLimits: () => ++reads === 1 ? pending.promise : status })
  let pushes = 0
  const mac = await signedIn(cloud, { onFinLimitsChanged: () => { pushes += 1 } })
  const first = mac.accounts.cloudFinLimits()
  await waitFor(() => reads === 1, "initial Fin read")
  const before = pushes
  for (let revision = 1; revision <= 20; revision += 1) {
    mac.accounts.heardFinLimits(revision)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  mac.accounts.heardFinLimits()
  const next = mac.accounts.cloudFinLimits()
  pending.resolve({ ...status, revision: 0 })
  assert.equal(await first, null)
  assert.deepEqual(await next, status)
  assert.equal(reads, 2)
  assert.equal(pushes, before + 1)
  assert.deepEqual(mac.accounts.heldCloudFinLimits(), status)
})

test("a Free device needs a matching waiting receipt and never repeats a send on a new sign-in", async () => {
  const cloud = await fakeCloud()
  cloud.account.entitlements = []
  const mac = await signedIn(cloud)
  const session = randomUUID()
  const id = randomUUID()
  const input = { conversation: randomUUID(), text: "Review" }
  const message = { id, session, ...input, from: await mac.accounts.deviceId(), at: new Date().toISOString() }
  const send = () => mac.accounts.waitMessage(session, id, input)
  cloud.waits.push(async () => ({ status: 200, messages: [message] }))
  assert.deepEqual(await send(), [message])
  for (const messages of [[], [{ ...message, from: randomUUID() }], [{ ...message, session: randomUUID() }], [{ ...message, conversation: randomUUID() }], [{ ...message, text: "Changed" }], undefined]) {
    cloud.waits.push(async () => ({ status: 200, messages }))
    await assert.rejects(send(), error => error instanceof OwnerUnavailableError && error.unconfirmed)
  }
  for (const messages of [undefined, [message], [{ ...message, id: randomUUID(), session: randomUUID() }]]) {
    cloud.waits.push(async () => ({ status: 200, messages }))
    await assert.rejects(mac.accounts.claimWaiting(session, id), "a malformed claim reply cannot authorize admission")
  }
  cloud.waits.push(async () => ({ status: 200, messages: [] }))
  assert.deepEqual(await mac.accounts.claimWaiting(session, id), { granted: true })
  cloud.waits.push(async () => ({ status: 503 }), async () => ({ status: 404 }))
  await assert.rejects(send(), error => error instanceof OwnerUnavailableError && error.unconfirmed)
  await assert.rejects(send(), AdmissionRefusedError)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<{ status: number }>()
  cloud.waits.push(() => { entered.resolve(); return release.promise })
  const pending = send()
  await entered.promise
  await mac.accounts.signOut()
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1)!)
  await mac.until(connected, "re-enrolled")
  const before = cloud.calls.length
  release.resolve({ status: 401 })
  await assert.rejects(pending, error => error instanceof OwnerUnavailableError && error.unconfirmed)
  assert.equal(cloud.calls.slice(before).some(call => call.includes("/waiting/")), false)
})

test("preferences use the enrolled device without a cloud plan and a 401 never retries on its successor", async () => {
  const devices: string[] = []
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<number>()
  const reading = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<number>()
  const cloud = await fakeCloud({ preferences: async (device) => {
    devices.push(device)
    if (devices.length === 1) return 401
    if (devices.length === 3) {
      entered.resolve()
      return release.promise
    }
    if (devices.length === 4) {
      reading.resolve()
      return answer.promise
    }
    return 200
  } })
  cloud.account.entitlements = []
  const ends: (PreferencesAccount | undefined)[] = []
  const mac = await signedIn(cloud, { onPreferencesAccount: (end) => ends.push(end) })
  const before = ends.at(-1)!
  const edits = { theme: { value: "light", at: 3, op: "here" } }
  assert.equal((await before.write(edits))?.revision, 0)
  assert.equal(devices.length, 2, "one ordinary token retry")
  assert.equal(devices[0], devices[1])
  const pending = before.write(edits)
  await entered.promise
  await mac.accounts.signOut()
  assert.equal(ends.at(-1), undefined)
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1)!)
  await mac.until(connected, "re-enrolled")
  const after = ends.at(-1)!
  assert.equal(after.account, before.account, "the same account, a different enrollment")
  release.resolve(401)
  await assert.rejects(pending, /account changed/)
  await assert.rejects(before.write(edits), /account changed/)
  assert.equal(devices.length, 3, "neither a retry nor a queued write reached the new sign-in")
  const delayed = after.read()
  await reading.promise
  assert.notEqual(devices[3], devices[0])
  await mac.accounts.signOut()
  cloud.account.id = "u2"
  await mac.accounts.signIn()
  await cloud.approve(mac.opened.at(-1)!)
  await mac.until(connected, "another account")
  answer.resolve(200)
  assert.equal(await delayed, undefined)
  assert.equal((await ends.at(-1)!.read())?.account, "u2")
  assert.deepEqual(cloud.calls.filter((call) => call.endsWith(" /v1/preferences")), [
    "PATCH /v1/preferences", "PATCH /v1/preferences", "PATCH /v1/preferences",
    "GET /v1/preferences", "GET /v1/preferences",
  ])
})

test("a late cloud Fin refresh after sign-out cannot restore the old account's limits", async () => {
  const pending = Promise.withResolvers<CloudFinStatus | null>()
  const cloud = await fakeCloud({ finLimits: () => pending.promise })
  const mac = await signedIn(cloud)
  const reading = mac.accounts.cloudFinLimits()
  await waitFor(() => cloud.calls.some((call) => call === "GET /v1/cloud/fins"), "the old account's request started")
  mac.accounts.heardFinLimits(1)
  const followUp = mac.accounts.cloudFinLimits()
  await mac.accounts.signOut()
  pending.resolve({ at: Date.now(), day: new Date().toISOString().slice(0, 10), unavailable: "policy", runningSandboxes: 0, reservedTodayCents: 0 })
  assert.equal(await reading, null)
  assert.equal(await followUp, null)
  assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, 1)
  assert.equal(mac.accounts.heldCloudFinLimits(), undefined)
})


test("cloud Fin held readings survive several jittered refresh intervals and pending replacements", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  let arrived = Promise.withResolvers<void>()
  let answer: CloudFinStatus | Promise<CloudFinStatus> = { at: now, day: new Date(now).toISOString().slice(0, 10), planSandboxes: 3, sandboxCentsPerHour: 20, runningSandboxes: 1, dailySpendCents: 100, spentTodayCents: 4, reservedTodayCents: 21 }
  const cloud = await fakeCloud({ finLimits: () => { arrived.resolve(); return answer } })
  let pushed = 0
  const mac = await signedIn(cloud, { onFinLimitsChanged: () => { pushed += 1 } })
  let held = await mac.accounts.cloudFinLimits()
  assert.ok(held)
  let requests = 1
  for (const { interval, lag } of [{ interval: 33_000, lag: 0 }, { interval: 27_000, lag: 4_000 }, { interval: 27_000, lag: 0 }, { interval: 33_000, lag: 1_000 }, { interval: 27_000, lag: 0 }]) {
    now += interval
    assert.deepEqual(mac.accounts.heldCloudFinLimits(), held, "expiry never removes the held reading")
    const reply = Promise.withResolvers<CloudFinStatus>()
    arrived = Promise.withResolvers<void>()
    answer = reply.promise
    const refresh = mac.accounts.cloudFinLimits(30_000)
    const duplicate = mac.accounts.cloudFinLimits(30_000)
    const next: CloudFinStatus = { ...held, at: now, spentTodayCents: requests + 4 }
    try {
      assert.equal(await Promise.race([arrived.promise.then(() => "requested"), refresh.then(() => "returned")]), "requested", "the job refreshes ahead of expiry, without a success throttle")
      requests += 1
      now += lag
      assert.deepEqual(mac.accounts.heldCloudFinLimits(), held, "pending replacement keeps the prior reading, including past expiry")
      const before = pushed
      reply.resolve(next)
      assert.deepEqual(await refresh, next)
      assert.deepEqual(await duplicate, next)
      assert.equal(pushed, before + 1, "one completed flight pushes one replacement")
      held = next
      assert.deepEqual(mac.accounts.heldCloudFinLimits(), held)
      assert.deepEqual(await mac.accounts.cloudFinLimits(), held, "ordinary refresh calls still reuse a fresh reading")
      assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, requests)
    } finally {
      reply.resolve(next)
      await Promise.allSettled([refresh, duplicate])
    }
  }
})


test("a failed cloud Fin refresh keeps the last reading and throttles failures; mutations only invalidate freshness", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const held: CloudFinStatus = { at: now, day: new Date(now).toISOString().slice(0, 10), planSandboxes: 3, sandboxCentsPerHour: 20, runningSandboxes: 3, dailySpendCents: 100, spentTodayCents: 4, reservedTodayCents: 21 }
  let malformed = false
  // SAFETY: this deliberately malformed fixture is only serialized as server JSON to exercise the client parser; it is never read as a trusted status here.
  const cloud = await fakeCloud({ finLimits: () => malformed ? {} as CloudFinStatus : held })
  const mac = await signedIn(cloud)
  await mac.accounts.cloudFinLimits()
  now += 30_001
  malformed = true
  await assert.rejects(mac.accounts.cloudFinLimits())
  assert.deepEqual(mac.accounts.heldCloudFinLimits(), held)
  assert.deepEqual(await mac.accounts.cloudFinLimits(30_000), held, "failure throttle returns the held status")
  assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, 2)
  now += 30_001
  malformed = false
  await mac.accounts.cloudFinLimits()
  const ask = { op: "start:session:next", thread: "t-" + "a".repeat(16), inputSha256: "a".repeat(64) }
  for (const change of [() => mac.accounts.reserveCloudFin(ask), () => mac.accounts.cancelCloudFin(ask)]) {
    await change()
    assert.deepEqual(mac.accounts.heldCloudFinLimits(), held, "an invalidation marks stale without making a gap")
    const before = cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length
    await mac.accounts.cloudFinLimits()
    assert.equal(cloud.calls.filter((call) => call === "GET /v1/cloud/fins").length, before + 1)
  }
})

test("a device posts its Fin's notice and keeps a Fin's record on its own sign-in, only once its link agreed the account holds notices, and a cloud with neither path says so", async () => {
  const apex = { thread: randomUUID(), session: randomUUID() }
  const child = randomUUID()
  const report = (key: string) => ({ id: `report:${child}:${key}`, child, status: "done", summary: `Step ${key}.` })
  const notice = (key: string) => ({ id: noticeIdOf(child, report(key).id), parent: apex, child, report: report(key) })
  const cloud = await fakeCloud()
  const unlinked = await signedIn(cloud)
  assert.equal(unlinked.accounts.holdsTreeNotices(), false, "before any runtime link agreed a version, nothing says the account holds notices")
  await unlinked.accounts.close()
  const before: CloudRuntime = {
    serve: (link, { runtimeId, credential, threads }) =>
      serveRuntime(link, { runtimeId, build: "test", credential, threads, versions: { min: 1, max: TREE_NOTICES_LINK_VERSION - 1 }, handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true }) }),
  }
  let older = 0
  const old = await signedIn(cloud, { runtime: before, onRuntimeLinked: () => { older += 1 } })
  await waitFor(() => older === 1, "the older link enrolled")
  assert.equal(old.accounts.holdsTreeNotices(), false, "nor a link that agreed the version before")
  await old.accounts.close()
  let linked = 0
  const mac = await signedIn(cloud, { runtime: laptop, onRuntimeLinked: () => { linked += 1 } })
  await waitFor(() => linked === 1, "the link enrolled")
  assert.equal(mac.accounts.holdsTreeNotices(), true)
  const device = (await mac.accounts.deviceId())!
  const edge: TreeEdge = { op: `start:${apex.session}:k1`, apex, child, place: { kind: "device", device } }
  // This device owns no such Session as the account lists them, and the account has no record of the Fin: both refused, as answers.
  assert.deepEqual(await mac.accounts.treeEdge({ ask: "keep", edge }), { ok: false, reason: "forbidden" })
  assert.deepEqual(await mac.accounts.postTreeNotice(notice("one")), { answer: { admitted: false, reason: "forbidden" } })
  cloud.gateway.treeEdge(edge)
  assert.deepEqual(await mac.accounts.postTreeNotice(notice("one")), { answer: { admitted: true, seq: 1 } }, "on record as this device's, it's admitted, by the token's device")
  assert.deepEqual(cloud.gateway.heldNotices(apex.session).map((held) => held.from.place), [{ kind: "device", device }])
  assert.deepEqual(await mac.accounts.postTreeNotice(notice("one")), { answer: { admitted: true, seq: 1 } }, "again, the number it had")
  for (let more = 0; more < 18; more += 1) await mac.accounts.postTreeNotice(notice("one"))
  assert.deepEqual(await mac.accounts.postTreeNotice(notice("two")), { answer: { admitted: false, reason: "rate" }, retryAfterMs: 2_000 }, "a rate refusal says how long to wait")
  assert.equal(cloud.calls.filter((call) => call === `POST ${TREE_NOTICES_PATH}`).length, 22)
  await mac.accounts.close()
  // A cloud from before either path: unserved, which is no failure.
  const pathless = await fakeCloud({ tree: false })
  const there = await signedIn(pathless)
  assert.equal(await there.accounts.treeEvidence({ edge: { ...edge, place: { kind: "cloud", thread: "t-aaaaaaaaaaaaaaaa" } }, session: randomUUID() }), null)
  assert.equal(await there.accounts.treeEdge({ ask: "end", op: edge.op }), "unserved")
  assert.equal(await there.accounts.postTreeNotice(notice("one")), "unserved")
})

test("selected display watches require negotiation on each account socket and catch up after reconnect", async () => {
  const cloud = await fakeCloud()
  const mac = await signedIn(cloud)
  try {
    const changed: number[] = []
    let shown = 2
    const stop = mac.accounts.displays.add({ binding: { session: randomUUID(), tag: "a".repeat(64) },
      after: () => shown, changed: through => changed.push(through) })
    await waitFor(() => cloud.subscribes.length === 1, "account subscribed")
    assert.deepEqual(cloud.offers, ["1"])
    assert.equal(cloud.displays.length, 0, "no watch sent to a legacy account")
    const ready = () => cloud.sockets()[0]!.send(encodeGatewayClientFrame({ type: "copy-ready", version: 1 }))
    ready()
    ready()
    await waitFor(() => cloud.displays.length === 1, "watch sent once")
    const watch = cloud.displays[0]!.watch
    const send = (through: number) => cloud.sockets()[0]!.send(encodeGatewayClientFrame({ type: "copy-changed", watch, through }))
    send(4)
    await waitFor(() => changed.length === 1, "new version")
    shown = 3
    cloud.dropAll()
    await waitFor(() => cloud.subscribes.length === 2, "account relinked")
    assert.equal(cloud.displays.length, 1)
    ready()
    await waitFor(() => cloud.displays.length === 2, "watch restored")
    assert.deepEqual(cloud.displays.map(each => each.after), [2, 3])
    stop()
    await waitFor(() => cloud.displays.length === 3, "watch released")
    assert.deepEqual(cloud.displays[2], { type: "copy-unwatch", watch })
    send(5)
    const stops = Array.from({ length: 6 }, (_, i) => mac.accounts.displays.add({
      binding: { session: randomUUID(), tag: String(i).repeat(64) }, after: () => i, changed: () => {},
    }))
    stops[4]!()
    stops[0]!()
    await waitFor(() => cloud.displays.length >= 9, "a waiting display takes the free slot")
    assert.deepEqual(cloud.displays.slice(3).map(each => each.after), [0, 1, 2, 3, undefined, 5])
    await mac.accounts.signOut()
    assert.deepEqual(changed, [4])
  } finally { await mac.accounts.close() }
})
