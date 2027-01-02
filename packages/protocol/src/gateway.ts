import type { Actor, Operation, Reply } from "./envelope.js"
import type { EventFrame, Subscribe } from "./events.js"
import type { MediaWatch, MediaWatchRequest } from "./media.js"
import type { LiveForm } from "./live-form.js"
import type { StreamPlaces } from "./direct-routes.js"
import type { GatewayFrame, RuntimeFrame } from "./runtime-frames.js"

export class LinkClosedError extends Error {
  constructor(message = "The link to the gateway closed") {
    super(message)
    this.name = "LinkClosedError"
  }
}

/**
 * A subscription ended because its stream moved to another route (`directRoutedSession`: the device's direct route came
 * up, went down or changed), not because anything failed: its follower subscribes again at once, and counts no failure.
 */
export class RouteMovedError extends LinkClosedError {
  constructor() {
    super("The stream moved to another route")
    this.name = "RouteMovedError"
  }
}

/** One side of a connection: frames it sends, and the frames the other side sent, in order. Each crosses as wire text (`wire.ts`). */
export interface Link<Incoming, Outgoing> {
  send(frame: Outgoing): void
  /** Sends text as it is, to prove the other side refuses what isn't a frame. */
  sendUnchecked(text: string): void
  /**
   * The next frame from the other side. Rejects with `LinkClosedError` once the link has closed
   * and every frame sent before is read, or if `timeoutMs` passes first.
   */
  next(timeoutMs?: number): Promise<Incoming>
  /** Every frame, in order, until the link closes. */
  frames(): AsyncIterable<Incoming>
  close(): void
  readonly closed: boolean
}

export type RuntimeLink = Link<GatewayFrame, RuntimeFrame> & {
  /** A binary media message (`encodeMediaMessage`), on a link of `MEDIA_VERSION` or later. */
  sendMedia(message: Uint8Array<ArrayBuffer>): void
  /**
   * Takes the gateway's binary media messages from now on: an SSH client's bytes (`ssh.ts`, link version 15 on), which
   * the gateway sends only once the runtime said `ssh-opened`, and a phone's WebSocket messages to a port (`ports.ts`,
   * version 44 on), only once the runtime sent its head. Without a listener, one closes the link as text-only.
   */
  receiveMedia?(listener: (message: Uint8Array) => void): void
}

export interface Subscription {
  next(timeoutMs?: number): Promise<EventFrame>
  close(): void
}

/** Fresh for each passive route lookup. Only the sending socket records the round trip. */
export type DiscoveryTiming = { gatewayMs?: number }

export interface ClientSession {
  /** The reply says what happened, including that the gateway refused an operation it couldn't read.
   * Aborting stops waiting locally. It says nothing about whether the operation ran. */
  call(operation: Operation, signal?: AbortSignal, timing?: DiscoveryTiming): Promise<Reply>
  /**
   * `places`: a follower's place on each route of a conversation's stream (`StreamCursor.places`), which a session that
   * reaches a device directly resumes the route it takes from, where `after` is the other route's number.
   */
  subscribe(request: Subscribe, places?: StreamPlaces): Subscription
  /** Watches a live stream of the Thread's runtime (`media.ts`). A stream of the same name already watched is closed first. */
  watch(request: MediaWatchRequest): MediaWatch
}

/**
 * How a client connects: the live form it reads (`live-form.ts`, said on its connection's URL), form 1 when unsaid;
 * whether it reads `ephemeral` frames (`EPHEMERAL_PARAM`); and whether it reads the owner's numbers (`NUMBERED_PARAM`).
 */
export type ClientConnection = { live?: LiveForm; ephemeral?: boolean; numbered?: boolean }

/**
 * What the conformance suite drives. The fake gateway implements it in memory; the real gateway
 * implements it over its own transport, with `assign` on an operator-only route.
 */
export interface GatewayUnderTest {
  connectRuntime(): Promise<RuntimeLink>
  connectClient(actor: Actor, connection?: ClientConnection): Promise<ClientSession>
  /** Gives a Thread to a runtime under a new generation, fencing whoever had it. Returns the generation. */
  assign(threadId: string, runtimeId: string): Promise<number>
  close(): Promise<void>
}

type Waiter<T> = { resolve(item: T): void; reject(error: Error): void }

/** `Inbox.next` waited as long as it was told to and nothing came; the inbox is still open. */
export class NothingArrivedError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`nothing arrived within ${timeoutMs} ms`)
    this.name = "NothingArrivedError"
  }
}

/** Frames waiting to be read, in arrival order. Closing it lets what's queued be read, then ends. */
export class Inbox<T> {
  private readonly items: T[] = []
  private readonly waiters: Waiter<T>[] = []
  private ended = false

  get closed(): boolean {
    return this.ended
  }

  push(item: T): void {
    if (this.ended) return
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(item)
    else this.items.push(item)
  }

  close(): void {
    this.ended = true
    for (const waiter of this.waiters.splice(0))
      waiter.reject(new LinkClosedError())
  }

  next(timeoutMs?: number): Promise<T> {
    const item = this.items.shift()
    if (item !== undefined) return Promise.resolve(item)
    if (this.ended) return Promise.reject(new LinkClosedError())
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const waiter: Waiter<T> = {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      }
      if (timeoutMs !== undefined)
        timer = setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1)
          reject(new NothingArrivedError(timeoutMs))
        }, timeoutMs)
      this.waiters.push(waiter)
    })
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      try {
        yield await this.next()
      } catch (error) {
        if (error instanceof LinkClosedError) return
        throw error
      }
    }
  }
}
