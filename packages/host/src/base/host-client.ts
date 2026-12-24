import { AsyncLocalStorage } from "node:async_hooks"

/** A call through the socket, with the Session proof it carried (`callers.ts`). */
export interface SocketCall {
  sessionProof?: string
}

const clients = new AsyncLocalStorage<{ id: string; history: boolean; correlationId?: string; socket?: SocketCall }>()

export function hostClient(): string {
  return clients.getStore()?.id ?? "app"
}

/** What every call through the gateway is named by (`gatewayClientId`): another device, a browser, a machine. */
export const GATEWAY_CLIENT = "gateway:"

/** What `gatewayClientId` names a machine runtime's call through the gateway, and what follows `gateway:` in it. */
export const MACHINE_CLIENT = "gateway:runtime:"

/** The person's own devices, as `gatewayClientId` names them: a desktop's Mako, or a browser or phone signed in. */
const PERSON_CLIENT = /^gateway:(?:desktop|web):./

/** A shared page's viewer (`share-…` where a device has its UUID): whoever has the link, never the person. */
const SHARE_READER = /^gateway:web:share-/
export const shareReader = (client = hostClient()): boolean => SHARE_READER.test(client)

/**
 * Whether this call is one of the person's own devices, as the gateway stamped it, and so may send this host the
 * bytes of a file it attaches, or read what its Thread made. Never a machine, a shared page's viewer, an API key's script
 * or a caller on this computer.
 */
export function personalDevice(client = hostClient()): boolean {
  return PERSON_CLIENT.test(client) && !shareReader(client)
}

/**
 * Whether this call comes through the gateway from none of the person's devices: a shared page's viewer, a machine.
 * It reads no file of this computer, so what it is shown carries its pictures' bytes.
 */
export function readsNoFile(client = hostClient()): boolean {
  return client.startsWith(GATEWAY_CLIENT) && !personalDevice(client)
}

/**
 * Whether this call is a machine runtime's, as the gateway stamped it: that is a Thread's work there, never the person,
 * whatever its payload says. Who calls is decided only from that provenance.
 */
export function machineCall(client = hostClient()): boolean {
  return client.startsWith(MACHINE_CLIENT)
}

/**
 * The Thread the account itself acts on in this call: the gateway stamps its own calls as the runtime
 * `gateway:<thread>`, which reaches a host as `gateway:runtime:gateway:<thread>`. Undefined for every other caller: a
 * person's device, a machine, a borrower under any other name, and this host's own windows and doors.
 */
export function accountCall(client = hostClient()): string | undefined {
  const own = `${MACHINE_CLIENT}${GATEWAY_CLIENT}`
  return client.startsWith(own) && client.length > own.length ? client.slice(own.length) : undefined
}

/** A person-only call's refusal for a machine: its words, the same at every door that refuses it. */
export const NOT_THE_PERSON = "A machine calls as its Thread's agent, never as the person."

export function hostHistoryPaging(): boolean { return clients.getStore()?.history ?? false }

/** The call this code runs for, as its caller and every hop between logged it; absent outside a call. */
export function hostCorrelation(): string | undefined { return clients.getStore()?.correlationId }

/** A socket call's own, undefined for the host's own code and the gateway's. */
export function hostSocketCall(): SocketCall | undefined { return clients.getStore()?.socket }

export function withHostClient<Result>(id: string, run: () => Result, history = false, correlationId?: string, socket?: SocketCall): Result {
  return clients.run({ id, history, correlationId, ...(socket && { socket }) }, run)
}

/**
 * Runs `run` under a correlation ID, the call's own if it has one: every line it logs, and every call it sends to
 * another device (`placeLink`), carries the same ID, so one request is followed end to end on both devices.
 */
export function withCorrelation<Result>(correlationId: string, run: () => Result): Result {
  const held = clients.getStore()
  return clients.run({ id: held?.id ?? "app", history: held?.history ?? false, correlationId, ...(held?.socket && { socket: held.socket }) }, run)
}
