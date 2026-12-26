import { answerTime, CLOSE_CODES, mostWithin, sendPing, subprotocols, type AnswerTime } from "@mako/protocol"
import type { SocketArrivals } from "./socket-arrivals.js"

/**
 * One live connection from this Mac to the Mako cloud, kept open for as long as it's wanted: opened with the
 * current connection token, kept alive, and opened again by itself after anything that closes it. What's on it
 * (renewing its token, serving the host as a runtime) is the protocol's, through `attach`; the link only keeps it
 * there, and says how it's doing in the one way a person sees it.
 *
 * - A dropped connection comes back with backoff and jitter, so a cloud restart isn't met by every Mac at once; a
 *   connection that answered and stayed up a while starts the backoff over.
 * - An expired token is fetched fresh and the link reconnects at once; a removed device stops it.
 * - Idle links retain their silence bound. An account with ownership work waiting is probed at once, with a short deadline.
 * - Every probe's deadline is its slack past its connection's round trip as its pings have shown it (`AnswerTime`), so a
 *   healthy connection seconds from the cloud answers in time and is kept, as one tens of milliseconds away always was.
 * - Any frame after a probe's ping answers it, and so do bytes that reached its connection after the ping but aren't
 *   delivered yet (`#arrivalsSince`): this process's own holds don't make a connection that answered look silent. Bytes
 *   answer only until probes have found them waiting for a minute of this process's running, so undelivered ones keep
 *   no link past that.
 * - Going away on purpose (`quiet`, as the Mac goes to sleep or shuts down), it closes at once and waits for `wake`.
 * - It reports "offline" only once it has been down for `offlineAfterMs`. A reconnect that's over in seconds, after
 *   a deploy or a network change, is never shown.
 */

export type CloudLinkState = "connecting" | "connected" | "offline"

/** How the protocol on the link says the cloud ended it: the token ran out, the device was removed, or neither. */
export type CloudLinkEnding = "expired" | "removed" | "lost"

/** What runs on an open connection, stopped when the connection ends. */
export type CloudLinkAttachment = { close(): void }

export type CloudLinkOptions = {
  /** For the logs: which link this is. */
  name: string
  url: URL
  /** The token to open with; rejects, and the link stops, once this device is no longer signed in. */
  token(): Promise<string>
  /** The cloud refused this token: the next one is fetched fresh. */
  refused(token: string): void
  /** The connection is open. What runs on it, and how to stop it when the connection ends. */
  attach(socket: WebSocket, end: (ending: CloudLinkEnding) => void): CloudLinkAttachment
  /** This device was removed from its account. */
  removed(): void
  onState(state: CloudLinkState): void
  /** Whether this device is still signed in: once it isn't, a token that can't be had isn't worth retrying. */
  signedIn(): boolean
  log?: (message: string, fields?: Record<string, string | number | boolean>) => void
  /** A connection down this long is reported offline; anything shorter isn't shown. */
  offlineAfterMs?: number
  /**
   * What reaches each connection below its messages, for the host's links to share (`SocketArrivals`). Without it, a
   * probe is answered by messages alone.
   */
  arrivals?: Pick<SocketArrivals, "bytesArrived" | "watched">
  /** Current account ownership work, not an idle subscription. `checkWaiting` notices changes at once. */
  waiting?: () => boolean
}

/** Each connection pings this often, so a dead one is found; the cloud's edge answers without waking anything. */
export const PING_MS = 25_000
const SILENT_MS = 60_000
/** A link answered at least once a ping, quieter than this when woken, missed its heartbeat while asleep. */
const WOKEN_QUIET_MS = PING_MS + 5_000
/**
 * After the machine this runs on was paused, how long past its own round trip its connection has to answer a ping
 * before it's replaced. A connection that survived the pause answers well within this.
 */
const RESUME_PROBE_MS = 1_500
/**
 * Up this long and actually heard from, a connection counts as healthy: the next drop starts the backoff over, so a link that worked and then
 * dropped (a network change) is back in a quarter second, while one the cloud keeps closing as it opens backs off.
 */
const STABLE_MS = 5_000
const WAITING_PING_MS = 5_000
/** How long past its own round trip a connection has to answer the probe ownership work waiting sends. */
const WAITING_ANSWER_MS = 3_000
/**
 * The most of the time between two probes that found a link's bytes waiting undelivered that counts toward its minute
 * (`#arrivalsSince`). While ownership work waits, a running process sends its next probe at the first `WAITING_PING_MS`
 * tick after the last one's deadline, its round trip past `WAITING_ANSWER_MS`, so its findings come up to that longest
 * deadline rounded up to the next tick apart: 15 s on the slowest path. A longer gap is time it didn't run, a pause of
 * the machine or a hold of its loop, which leaves the bytes waiting though this process couldn't deliver them.
 */
const UNDELIVERED_STEP_MS = (Math.floor(mostWithin(WAITING_ANSWER_MS) / WAITING_PING_MS) + 1) * WAITING_PING_MS
/**
 * After a drop, connect again this soon, then back off while it keeps failing. The first is a quarter second: what the
 * other devices watch of this Mac's conversations is back within a second of a network change, and a cloud restart is
 * still met by Macs spread over a tenth of a second by the jitter.
 */
const BACKOFF_MS = [250, 1_000, 2_000, 5_000, 10_000, 30_000] as const
/** A link closed for a sleep (`quiet`) opens again after this should the Mac not go after all; a wake opens it at once. */
export const QUIET_HOLD_MS = 30_000
const OFFLINE_AFTER_MS = 15_000

/** What reached a probed connection that no frame answered (`#arrivalsSince`). */
type Arrivals = "arrived" | "none" | "unseen" | "undelivered"

/**
 * `undelivered`: how long bytes its connection read have waited undelivered as far as its probes have found them
 * (`#arrivalsSince`): when one last found them waiting (`at`) and the time counted so far (`ms`), until the next
 * frame is delivered.
 */
type Open = { socket: WebSocket; token: string; opened: boolean; openedAt: number; lastHeard: number; undelivered?: { at: number; ms: number }; detach: CloudLinkAttachment | undefined; received: number; answer: AnswerTime; waiting?: NodeJS.Timeout; watched?: NodeJS.Timeout; probe?: NodeJS.Timeout }

/**
 * A wake's probe of its connection (`reconnect`): who waits to hear how the link came back (`done`, which tells the
 * reaches that `joined` it too), and the connection opened beside it (`spare`), which is taken up only once the probed
 * one is known gone, so it never replaces one that survived.
 */
type Waking = { open: Open; asked: number; done: (how: WokenLink) => void; joined: Array<(how: WokenLink) => void>; spare?: Open }

/** How a wake's link came back (`reconnect`): its connection answered, a new one opened, or neither. */
export type WokenLink = "kept" | "replaced" | "down"

export class CloudLink {
  readonly #options: CloudLinkOptions
  #running = false
  #open: Open | undefined
  #quiet = false
  #attempt = 0
  /** At once only the first time in a row: a cloud that keeps refusing fresh tokens gets the backoff. */
  #expiredInARow = 0
  #state: CloudLinkState = "connecting"
  #everConnected = false
  #timers = new Set<NodeJS.Timeout>()
  #offlineTimer: NodeJS.Timeout | undefined
  #reconnectTimer: NodeJS.Timeout | undefined
  #waitingTimer: NodeJS.Timeout | undefined
  /** Those waiting on `reach`: told whether the next connection opened. */
  readonly #reaching: Array<(opened: boolean) => void> = []
  /** The connection a wake's probe asks (`reconnect`), who waits to hear how the link came back, and its spare. */
  #waking: Waking | undefined

  constructor(options: CloudLinkOptions) {
    this.#options = options
  }

  get state(): CloudLinkState {
    return this.#state
  }

  /** Whether the connection is open and was heard from within a ping: what the cloud sends on it arrives now. */
  get heard(): boolean {
    const open = this.#open
    return open?.opened === true && Date.now() - open.lastHeard < WOKEN_QUIET_MS
  }

  /**
   * Something waits on the cloud hearing this Mac now: a link that's down or between backoff steps connects now, or
   * the try under way is waited on, and this answers whether it opened. One heard answers at once; a stopped link, or
   * one whose try failed, answers false. An open link gone quiet, as after a pause, is asked before it's replaced: its
   * answer may have reached the connection and wait undelivered behind this process's loop, and replacing it would lose
   * what the cloud sent on it. It's asked as a wake asks it (`reconnect`, a ping with a spare dialed beside it), or a
   * wake already asking it is waited on (`#asked`). A probe already out (`wake("network")`, a desktop's resume) isn't:
   * the link is asked again beside it, and whichever deadline finds it unanswered replaces it.
   */
  reach(): Promise<boolean> {
    if (!this.#running) return Promise.resolve(false)
    if (this.heard) return Promise.resolve(true)
    const open = this.#open
    if (open?.opened && open.socket.readyState === WebSocket.OPEN) return this.#asked(open).then((how) => how !== "down")
    const reached = new Promise<boolean>((resolve) => this.#reaching.push(resolve))
    if (!this.#open || this.#open.opened) {
      this.#attempt = 0
      this.#reconnect(0)
    }
    return reached
  }

  /** Ownership work started or ended: only while it waits, probe now and keep checking at the short cadence. */
  checkWaiting(): void {
    this.#clearWaiting()
    const open = this.#open
    if (!this.#running || !this.#options.waiting?.()) {
      if (open) this.#clearProbe(open, "waiting")
      return
    }
    // Connecting uses the existing backoff; opening this successor calls us again.
    if (!open?.opened) return
    if (open.socket.readyState !== WebSocket.OPEN) return this.#closed(open, 1006, "unanswered")
    if (!open.waiting && !open.probe) {
      // Only a frame after this ping counts, even if both arrived in the same millisecond.
      const received = open.received
      const arrived = this.#arrived(open)
      const answerMs = open.answer.within(WAITING_ANSWER_MS)
      const deadline = this.#afterIO(answerMs, () => {
        if (open !== this.#open || open.waiting !== deadline) return
        open.waiting = undefined
        if (open.received !== received || !this.#options.waiting?.()) return
        const arrivals = this.#arrivalsSince(open, arrived)
        if (arrivals === "arrived") return this.#options.log?.(`cloud ${this.#options.name}: answered while ownership waits, before this host read it; kept`, { answerMs })
        this.#options.log?.(`cloud ${this.#options.name}: unanswered while ownership waits; reconnecting`, { answerMs, arrivals })
        this.#closed(open, 1006, "unanswered")
      })
      open.waiting = deadline
      try { this.#ping(open) } catch { this.#closed(open, 1006, "unanswered"); return }
    }
    this.#waitingTimer = this.#after(WAITING_PING_MS, () => this.checkWaiting())
  }

  start(): void {
    if (this.#running) return
    this.#running = true
    this.#connect()
  }

  stop(): void {
    this.#running = false
    this.#wokeDone("down")
    this.#clearTimers()
    this.#drop(1000)
    this.#reached(false)
  }

  /**
   * A reach can trust a recent frame, and asks a link gone quiet before it's replaced, as `reach` does (`#asked`).
   * After a network change even that frame may predate a silent loss.
   */
  wake(reason: "reach" | "network" | "path" = "reach"): void {
    // A route going away as the device sleeps must not undo an intentional departure.
    if (!this.#running || (reason === "path" && this.#quiet)) return
    const open = this.#open
    if (open?.opened && open.socket.readyState === WebSocket.OPEN) {
      if (reason !== "reach") {
        this.#clearProbe(open, "watched")
        // The network changed under it: its next answer measures its round trip afresh.
        open.answer.restart()
        return this.#probe(open, RESUME_PROBE_MS)
      }
      if (open.probe || this.heard) return
      void this.#asked(open)
      return
    }
    this.#attempt = 0
    this.#reconnect(0)
  }

  /**
   * The machine this runs on was paused: its connection may have survived (the cloud holds a quiet one open through
   * a short pause) or be gone with a network the resume didn't keep, however recently it was heard. It's asked with a
   * ping: answered within `RESUME_PROBE_MS`, it's kept, and whatever the cloud is sending on it arrives. Replacing a
   * connection that survived lost the operation the cloud had just sent on it (2026-10-19: a send after a 30 s pause
   * failed on three harnesses of six); one that doesn't answer is replaced as before. One the far end reset, which the
   * ping finds in a round trip, is replaced at once rather than after the backoff's first step: a woken prompt waits on
   * it. Answers how the link came back, once it has: what waits for the link (the wake's chores) goes on then.
   *
   * Its successor is opened beside the probe, not after it: opening a connection to the cloud is most of a woken
   * prompt's wait (on staging, 2026-12-04, 440 to 600 ms after the old one's reset, about 200 ms of it the edge's own
   * for any upgrade), and the probe's answer took 40 to 140 ms more before it began. The spare only opens: nothing runs
   * on it until the probed connection is known gone, so a connection that survived is never replaced, and a spare not
   * needed closes unused, which the cloud takes as nothing.
   */
  reconnect(): Promise<WokenLink> {
    if (!this.#running) return Promise.resolve("down")
    // The wake this one asks over hears no more of the link; the reaches that joined it hear how this one finds it.
    const joined = this.#waking?.joined.splice(0) ?? []
    this.#wokeDone("down")
    const open = this.#open
    if (!open?.opened || open.socket.readyState !== WebSocket.OPEN) {
      this.#attempt = 0
      this.#reconnect(0)
      const next = this.#nextOpen()
      for (const tell of joined) void next.then(tell)
      return next
    }
    const asked = Date.now()
    this.#clearProbe(open, "waiting")
    return new Promise<WokenLink>((resolve) => {
      const waking: Waking = {
        open, asked, joined,
        done: (how) => {
          resolve(how)
          for (const tell of waking.joined.splice(0)) tell(how)
        },
      }
      this.#waking = waking
      const probeMs = open.answer.within(RESUME_PROBE_MS)
      // What was measured before the pause may describe a path it no longer takes: its answer measures it afresh.
      open.answer.restart()
      const arrived = this.#arrived(open)
      this.#ping(open)
      this.#openSpare(waking)
      this.#afterIO(probeMs, () => {
        if (this.#waking !== waking) return
        const arrivals = this.#arrivalsSince(open, arrived)
        if (arrivals === "arrived") return this.#survived(waking, { sinceAskedMs: Date.now() - asked, answer: "unread" })
        this.#waking = undefined
        this.#options.log?.(`cloud ${this.#options.name}: its connection didn't survive the pause; replacing it`, { probeMs, arrivals })
        this.#replaceWoken(waking)
      })
    })
  }

  /** A wake's successor, opened while its probe waits: it stays unattached until `#replaceWoken` takes it up. */
  #openSpare(waking: Waking): void {
    this.#options.token().then(
      (token) => {
        if (!this.#running || this.#waking !== waking) return
        waking.spare = this.#dial(token)
      },
      // The replacement asks for a token again if it needs one, and says what came of it.
      () => undefined
    )
  }

  /**
   * The probed connection is gone: the wake's spare becomes the link's connection (attached now if it's open, as it
   * opens if not), or, with none, a connection opens now. Who waits on the wake hears of whichever opens.
   */
  #replaceWoken(waking: Waking): void {
    this.#attempt = 0
    if (this.#open) this.#drop(1000)
    const spare = waking.spare
    waking.spare = undefined
    void this.#nextOpen().then(waking.done)
    if (!spare || !this.#running || spare.socket.readyState === WebSocket.CLOSING || spare.socket.readyState === WebSocket.CLOSED) {
      this.#reconnect(0)
      // The wake's own try isn't a failure the backoff counts. Right after a resume the machine's network may not be up
      // for a moment (staging, 2026-12-05: a woken link's first try failed 33 ms in, and its next waited the backoff's
      // second step, a whole second), so one that fails tries again at the first step.
      this.#attempt = 0
      return
    }
    clearTimeout(this.#reconnectTimer)
    this.#open = spare
    this.#options.log?.(`cloud ${this.#options.name}: its connection after the pause was opened beside the probe`, { opened: spare.opened, sinceAskedMs: Date.now() - waking.asked })
    if (spare.opened) this.#opened(spare)
  }

  /** A wake's spare that won't be needed: the connection it was opened beside answered, or the wake ended otherwise. */
  #closeSpare(waking: Waking | undefined): void {
    const spare = waking?.spare
    if (!waking || !spare) return
    waking.spare = undefined
    if (spare.socket.readyState === WebSocket.OPEN || spare.socket.readyState === WebSocket.CONNECTING) spare.socket.close(1000)
  }

  /** The next connection's opening, as a wake's link coming back: `replaced`, or `down` when its try failed. */
  #nextOpen(): Promise<WokenLink> {
    return new Promise((resolve) => this.#reaching.push((opened) => resolve(opened ? "replaced" : "down")))
  }

  /**
   * A wake's probe settled some other way (the link stopped, or a newer wake asked): who waited hears `how`, and so do
   * the reaches that joined it, unless a newer wake took them over first (`reconnect`).
   */
  #wokeDone(how: WokenLink): void {
    const waking = this.#waking
    this.#waking = undefined
    this.#closeSpare(waking)
    waking?.done(how)
  }

  /**
   * How the link comes back from asking `open`, gone quiet, for a reach (`reach`, or `wake` as one): a wake's probe
   * asking it already is waited on, or one asks it now (`reconnect`).
   */
  #asked(open: Open): Promise<WokenLink> {
    const waking = this.#waking
    if (waking?.open !== open) return this.reconnect()
    return new Promise((resolve) => waking.joined.push(resolve))
  }

  /**
   * Something someone waits for is going out on the link (a watched conversation's updates): a connection nothing has
   * come from for `silentMs` is pinged, and replaced unless it answers within `answerMs`, so a stalled link is found in
   * seconds rather than at the next missed heartbeat. One probe at a time. A connection heard from more recently is
   * asked once it has been silent that long, unless it's heard from first: what went out last, as a turn ends, may
   * have gone into a link that stalled after its last heartbeat, with nothing going out after it to ask.
   */
  probeIfSilent(silentMs: number, answerMs: number): void {
    const open = this.#open
    if (!this.#running || !open?.opened || open.watched || open.probe || open.socket.readyState !== WebSocket.OPEN) return
    const silent = Date.now() - open.lastHeard
    if (silent < silentMs) {
      open.watched = this.#after(silentMs - silent, () => {
        open.watched = undefined
        if (open === this.#open) this.probeIfSilent(silentMs, answerMs)
      })
      return
    }
    this.#probe(open, answerMs, silentMs)
  }

  /**
   * Its open connection's round trip as it stands for the path now (`AnswerTime.current`): none while a wake or a
   * reconnect waits for an answer that measures the path afresh, or for one measured before `since`
   * (`performance.now()`).
   */
  roundTrip(since?: number): number | undefined {
    return this.#open?.opened ? this.#open.answer.current(since) : undefined
  }

  /** A wake and any watched sends share one ping and the original deadline. */
  #probe(open: Open, slackMs: number, silentMs?: number): void {
    if (open.probe || this.#waking) return
    const asked = Date.now()
    const answerMs = open.answer.within(slackMs)
    const arrived = this.#arrived(open)
    const deadline = this.#afterIO(answerMs, () => {
      if (open !== this.#open || open.probe !== deadline) return
      const fields = { answerMs, elapsedMs: Date.now() - asked, ...silentMs !== undefined && { silentMs } }
      const arrivals = this.#arrivalsSince(open, arrived)
      if (arrivals === "arrived") {
        open.probe = undefined
        this.#options.log?.(`cloud ${this.#options.name}: answered before this host read it; kept`, fields)
        return
      }
      const reason = silentMs === undefined ? "unanswered after a wake" : "silent while sending what's watched, and unanswered"
      this.#options.log?.(`cloud ${this.#options.name}: ${reason}; replacing it`, { ...fields, arrivals })
      this.#attempt = 0
      this.#reconnect(0)
    })
    open.probe = deadline
    try { this.#ping(open) } catch { this.#closed(open, 1006, "unanswered") }
  }

  /** A wake's probed connection answered: it's kept, and the spare opened beside it closes unused. */
  #survived(waking: Waking, fields: Record<string, string | number>): void {
    this.#waking = undefined
    this.#closeSpare(waking)
    this.#options.log?.(`cloud ${this.#options.name}: its connection survived the pause; kept`, fields)
    waking.done("kept")
  }

  /**
   * What reached `open`'s connection since it had `before` (`#arrived`), for a probe that no frame answered. Bytes
   * that `arrived` answer it, as any frame after a ping does, though this process hasn't delivered them yet: a frame can
   * wait long after its bytes came in, behind a hold of this process's loop or its threadpool (the cloud's frames are
   * inflated there). Read after an I/O turn (`#afterIO`), so what came in during a hold has been read off the
   * connection. They answer only until probes have found bytes waiting undelivered for `SILENT_MS`, the bound the
   * heartbeat holds an idle link to: bytes that are never delivered (`undelivered`, a threadpool stuck for good) keep
   * no link longer, on any probe's path, ownership waiting's included, whose own probes stand in for the heartbeat's.
   * That minute is one this process ran through: from the first probe that found them, each gap to the next counts up
   * to `UNDELIVERED_STEP_MS`, so a pause of the machine, or a hold of this process's loop, between two findings
   * counts for no more than the longest gap the probes themselves leave. Neither the time since the last delivery nor the wall clock since
   * the first finding is it: either runs through a pause, though nothing went undelivered while this process ran, and
   * a link that answered across a pause of more than a minute is kept. `unseen` where they can't be seen, and `none`
   * where nothing came.
   */
  #arrivalsSince(open: Open, before: number | undefined): Arrivals {
    const now = this.#arrived(open)
    if (before === undefined || now === undefined) return "unseen"
    if (now <= before) return "none"
    // No frame answered since `before`, so what came since waits undelivered.
    const at = Date.now()
    const found = open.undelivered
    const ms = found ? found.ms + Math.min(at - found.at, UNDELIVERED_STEP_MS) : 0
    open.undelivered = { at, ms }
    return ms < SILENT_MS ? "arrived" : "undelivered"
  }

  /** The bytes that have reached `open`'s connection so far, where they can be seen. */
  #arrived(open: Open): number | undefined {
    return this.#options.arrivals?.bytesArrived(open.socket)
  }

  /** A ping on `open`, counted so its answer measures the connection's round trip. */
  #ping(open: Open): void {
    sendPing(open.socket)
  }

  /**
   * This Mac is going away on purpose, to sleep or shutting down: the connection closes now, cleanly, so the cloud
   * takes it as gone at once rather than after missed heartbeats, and it isn't opened again until `wake`. The hold's
   * own timer opens it again for a sleep that never came. A Mac's timers run on through its sleep, so the timer also
   * fires at its first wake past the hold, a DarkWake included, as the wake watch's own wake would. Nothing is
   * shown: the person isn't looking, and a wake reconnects before anything would be.
   */
  quiet(): void {
    if (!this.#running || !this.#open) return
    this.#options.log?.(`cloud ${this.#options.name}: closed while this Mac goes away`)
    this.#quiet = true
    this.#drop(1000)
    this.#attempt = 0
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = this.#after(QUIET_HOLD_MS, () => this.#connect())
  }

  #connect(): void {
    if (!this.#running || this.#open) return
    this.#quiet = false
    this.#options.token().then(
      (token) => {
        if (!this.#running || this.#open) return
        this.#open = this.#dial(token)
      },
      (error) => {
        if (!this.#options.signedIn()) return
        this.#options.log?.(`cloud ${this.#options.name}: no token to connect with`, { error: error instanceof Error ? error.message : "unknown" })
        this.#down()
        this.#reached(false)
        this.#reconnect()
      }
    )
  }

  /**
   * A connection, opened with `token`: the link's own once `#open` is it, or a wake's spare until it's taken up. A spare
   * that opens first only notes it; one that closes before it's taken up is forgotten.
   */
  #dial(token: string): Open {
    const url = new URL(this.#options.url)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const socket = new WebSocket(url, subprotocols(token))
    const open: Open = { socket, token, opened: false, openedAt: 0, lastHeard: Date.now(), detach: undefined, received: 0, answer: answerTime(socket) }
    open.answer.dialed()
    socket.addEventListener("open", () => {
      open.answer.opened()
      if (open === this.#open) return this.#opened(open)
      if (this.#waking?.spare !== open) return
      open.opened = true
      open.openedAt = Date.now()
    })
    socket.addEventListener("message", () => {
      if (open !== this.#open) return
      open.lastHeard = Date.now()
      open.undelivered = undefined
      open.received += 1
      // A send after this frame needs its own check, even in the same millisecond.
      this.#clearProbe(open, "watched")
      this.#clearProbe(open, "probe")
      const waking = this.#waking
      if (waking?.open !== open) return
      this.#survived(waking, { answeredMs: open.lastHeard - waking.asked })
    })
    socket.addEventListener("close", (event) => {
      if (open === this.#open) return this.#closed(open, event.code)
      const waking = this.#waking
      if (waking?.spare === open) waking.spare = undefined
    })
    return open
  }

  #opened(open: Open): void {
    if (open !== this.#open) return
    open.opened = true
    open.openedAt = Date.now()
    open.lastHeard = Date.now()
    this.#up()
    this.#keepAlive(open)
    open.detach = this.#options.attach(open.socket, (ending) => this.#ended(open, ending))
    this.#reached(true)
    // Its open's channel message, which joins it to its connection (`SocketArrivals`), comes just after the event this
    // runs in. What's said of it, and the probe ownership work waiting sends at once, wait for that: a probe asked
    // before it would be judged by messages alone. So whoever waited on `reach` hears the link opened first (on the
    // account's link, the one link that's both reached and waited on).
    queueMicrotask(() => {
      if (open !== this.#open) return
      // Once per connection: what was negotiated, whether what reaches it can be seen, and how many connections the
      // host watches to see it (one per open connection, closed ones gone).
      const watched = this.#options.arrivals?.watched
      this.#options.log?.(`cloud ${this.#options.name}: connected`, { extensions: open.socket.extensions || "none", arrivals: this.#arrived(open) === undefined ? "unseen" : "seen", ...watched !== undefined && { watched } })
      this.checkWaiting()
    })
  }

  /** What the protocol on the link learned before the close arrived, which a proxy can hold back. */
  #ended(open: Open, ending: CloudLinkEnding): void {
    if (open !== this.#open) return
    this.#closed(open, ending === "removed" ? CLOSE_CODES.credentialRevoked : ending === "expired" ? CLOSE_CODES.credentialExpired : 1006)
  }

  #closed(open: Open, code: number, why?: "unanswered"): void {
    if (open !== this.#open) return
    const waking = this.#waking?.open === open ? this.#waking : undefined
    this.#waking = undefined
    this.#clearProbe(open, "waiting")
    this.#clearProbe(open, "watched")
    this.#clearProbe(open, "probe")
    this.#clearWaiting()
    this.#open = undefined
    open.detach?.close()
    if (open.socket.readyState === WebSocket.OPEN || open.socket.readyState === WebSocket.CONNECTING) open.socket.close(1000)
    if (!open.opened) this.#reached(false)
    // A spare opened for a link that has stopped, or with the token the cloud just refused, is no use to what follows.
    if (!this.#running || code === CLOSE_CODES.credentialRevoked || code === CLOSE_CODES.credentialExpired) this.#closeSpare(waking)
    if (!this.#running) return waking?.done("down")
    if (why !== "unanswered" && open.received > 0 && open.opened && Date.now() - open.openedAt >= STABLE_MS) this.#attempt = 0
    if (code === CLOSE_CODES.credentialRevoked) {
      this.#options.log?.(`cloud ${this.#options.name}: this device was removed`)
      this.#running = false
      this.#clearTimers()
      this.#options.removed()
      return waking?.done("down")
    }
    // Refused before it opened, the token is the likeliest reason (the cloud answers 401 at the upgrade): the next
    // try fetches a fresh one, and a removed device finds out from that refresh.
    if (code === CLOSE_CODES.credentialExpired || !open.opened) this.#options.refused(open.token)
    if (code === CLOSE_CODES.credentialExpired && this.#expiredInARow++ === 0) {
      this.#reconnect(0)
      if (waking) void this.#nextOpen().then(waking.done)
      return
    }
    if (code !== CLOSE_CODES.credentialExpired) this.#expiredInARow = 0
    this.#options.log?.(`cloud ${this.#options.name}: connection closed`, { code, opened: open.opened, attempt: this.#attempt, ...(waking && { wakeProbeMs: Date.now() - waking.asked }) })
    this.#down()
    if (!waking) return this.#reconnect()
    // Reset under a wake's probe: the pause ended it, and a woken prompt waits on its successor, opened already.
    this.#replaceWoken(waking)
  }

  #reconnect(delay: number = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)] ?? 30_000): void {
    this.#attempt += 1
    if (this.#open) this.#drop(1000)
    clearTimeout(this.#reconnectTimer)
    // Jitter, so a cloud restart isn't met by every Mac at once.
    this.#reconnectTimer = this.#after(delay === 0 ? 0 : delay * (0.8 + Math.random() * 0.4), () => this.#connect())
  }

  #keepAlive(open: Open): void {
    const tick = () => {
      if (open !== this.#open) return
      // Recover a missed wait notification; an existing fast probe keeps its own cadence and deadline.
      if (this.#options.waiting?.()) {
        if (!this.#waitingTimer) this.checkWaiting()
      } else if (!this.#waking && !open.probe) {
        if (Date.now() - open.lastHeard > SILENT_MS) {
          this.#options.log?.(`cloud ${this.#options.name}: nothing heard for a minute; reconnecting`)
          this.#closed(open, 1006, "unanswered")
          return
        }
        if (open.socket.readyState === WebSocket.OPEN) this.#ping(open)
      }
      this.#afterIO(PING_MS, tick)
    }
    this.#afterIO(PING_MS, tick)
  }

  #clearWaiting(): void {
    if (this.#waitingTimer) {
      clearTimeout(this.#waitingTimer)
      this.#timers.delete(this.#waitingTimer)
      this.#waitingTimer = undefined
    }
  }

  #clearProbe(open: Open, kind: "waiting" | "watched" | "probe"): void {
    const timer = open[kind]
    if (!timer) return
    clearTimeout(timer)
    this.#timers.delete(timer)
    open[kind] = undefined
  }

  /** Up: shown at once, and whatever was about to say offline doesn't. */
  #up(): void {
    clearTimeout(this.#offlineTimer)
    this.#offlineTimer = undefined
    this.#everConnected = true
    this.#set("connected")
  }

  /** Down: shown only if it stays down. Before the first connection it's still connecting. */
  #down(): void {
    if (this.#offlineTimer || this.#state === "offline") return
    this.#offlineTimer = this.#after(this.#options.offlineAfterMs ?? OFFLINE_AFTER_MS, () => {
      this.#offlineTimer = undefined
      if (!this.#open?.opened) this.#set("offline")
    })
    if (!this.#everConnected) this.#set("connecting")
  }

  #reached(opened: boolean): void {
    for (const tell of this.#reaching.splice(0)) tell(opened)
  }

  #set(state: CloudLinkState): void {
    if (this.#state === state) return
    this.#state = state
    this.#options.onState(state)
  }

  #drop(code: number): void {
    const open = this.#open
    this.#clearWaiting()
    this.#open = undefined
    if (open) {
      this.#clearProbe(open, "waiting")
      this.#clearProbe(open, "watched")
      this.#clearProbe(open, "probe")
    }
    // Dropped under a wake's probe (a reach replaced it first): the wake hears of the connection after it.
    const waking = this.#waking
    if (waking && waking.open === open) {
      this.#waking = undefined
      this.#closeSpare(waking)
      void this.#nextOpen().then(waking.done)
    }
    open?.detach?.close()
    if (open && (open.socket.readyState === WebSocket.OPEN || open.socket.readyState === WebSocket.CONNECTING)) open.socket.close(code)
  }

  /** After a busy turn, a timer can run ahead of queued socket events. Recheck the same probe after I/O. */
  #afterIO(ms: number, run: () => void): NodeJS.Timeout {
    return this.#after(ms, () => setImmediate(run))
  }

  #after(ms: number, run: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.#timers.delete(timer)
      run()
    }, ms)
    timer.unref?.()
    this.#timers.add(timer)
    return timer
  }

  #clearTimers(): void {
    for (const timer of this.#timers) clearTimeout(timer)
    this.#timers.clear()
    this.#offlineTimer = undefined
    this.#reconnectTimer = undefined
    this.#waitingTimer = undefined
  }
}

