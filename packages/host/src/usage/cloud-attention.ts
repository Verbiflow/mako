import { hostCommand } from "../base/host-command.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import type { MachineCapability } from "../base/machine.js"
import { localWords } from "@mako/protocol/computer-words"
import type { MacBanners, NoticeRoute } from "../contracts/notifications.js"
import { bannersShow } from "./mac-banners.js"

const run = hostCommand

/** How recently the person touched this Mac for it to count as their being at it: past this, its banners go unseen. */
export const ATTENDED_WITHIN_SECONDS = 120
/** How often a Mac in use says so: the account forgets it two minutes after the last word. */
const EVERY_MS = 60_000

/**
 * Whether a host can tell the account its person is at it: a Mac's, whose banners they see there. A host with no screen
 * (a proof's, `MAKO_SCREENLESS=1`) shows no banner, so nobody is ever at it, whoever uses the computer it runs on.
 */
export function attendable(machine: Pick<MachineCapability, "kind">, mac: boolean): boolean {
  return mac && machine.kind === "present"
}

/**
 * Seconds since the person last touched this Mac's keyboard, pointer or trackpad, as its HID system counts them; any app
 * in front counts, since a Mac in use shows Mako's banners wherever the person is working. Undefined if unread.
 */
export async function macIdleSeconds(): Promise<number | undefined> {
  const { stdout } = await run("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"], { timeout: 2_000 })
  const nanoseconds = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout)?.[1]
  return nanoseconds === undefined ? undefined : Number(BigInt(nanoseconds) / 1_000_000_000n)
}

/**
 * Where an ask goes from this Mac now, and why. The person is at it only if they touched it lately and its banners
 * would show: a Mac whose banners are off, or held by a Focus, tells nobody, so the account sends the ask to their
 * phone and browsers at once instead of holding it for a banner nobody sees. Unknown banners (a checkout, a reading
 * that failed) count as showing, as they did before Mako could read them.
 */
export function noticeRoute({ signedIn, idle, banners }: { signedIn: boolean; idle: number | undefined; banners: MacBanners | undefined }): NoticeRoute {
  const read = { ...(idle !== undefined && { idleSeconds: idle }), ...(banners && { banners }) }
  if (!signedIn) return { to: "mac-only", why: "signed-out", ...read }
  if (bannersShow(banners) === false) return { to: "phone", why: banners?.focus === "on" ? "focus" : "banners-off", ...read }
  if (idle !== undefined && idle < ATTENDED_WITHIN_SECONDS) return { to: "mac", why: "touched", ...read }
  return { to: "phone", why: "away", ...read }
}

/**
 * Tells the account while its person is at this Mac, so a notice for a Thread that needs them waits for them to leave
 * it rather than buzzing their phone beside the Mac's own banner. Said once a minute while they're here, and once when
 * they've gone; nothing at all while they're away. Only while signed in to the cloud. The minute is a host job
 * (`HostJobs.every`), so it stops with the host.
 */
export class CloudAttention {
  readonly #idle: () => Promise<number | undefined>
  readonly #banners: () => Promise<MacBanners | undefined>
  readonly #say: (attending: boolean) => Promise<void>
  readonly #signedIn: () => boolean
  readonly #log: (message: string, fields?: Record<string, string | number>) => void
  #cancel: (() => void) | undefined
  #said: boolean | undefined
  #failing = false
  #why: NoticeRoute["why"] | undefined

  /** `banners`: Mako's banner settings on this Mac (`readMacBanners`); none known without it. */
  constructor(options: { idle: () => Promise<number | undefined>; banners?: () => Promise<MacBanners | undefined>; say: (attending: boolean) => Promise<void>; signedIn: () => boolean; log: (message: string, fields?: Record<string, string | number>) => void }) {
    this.#idle = options.idle
    this.#banners = options.banners ?? (async () => undefined)
    this.#say = options.say
    this.#signedIn = options.signedIn
    this.#log = options.log
  }

  /**
   * Looks now, then once a minute on the host's jobs, while `watched` is on: only a window shows this Mac's banner, so
   * with none the person isn't here for one, and the account hears so once and keeps sending their notices elsewhere.
   */
  start(jobs: Pick<HostJobs, "every">, watched?: JobDemand): void {
    if (this.#cancel) return
    const cancel = jobs.every(localWords("tell the account whether the person is at this Mac"), EVERY_MS, () => this.look(), { firstAfterMs: 0, ...(watched && { needs: [watched] }) })
    const stopWatching = watched?.onChange((on) => {
      if (!on) void this.gone()
    })
    this.#cancel = () => {
      cancel()
      stopWatching?.()
    }
  }

  /** No window shows a banner: the person is said away, once. */
  async gone(): Promise<void> {
    if (this.#said !== true || !this.#signedIn()) return
    try {
      await this.#say(false)
      this.#said = false
      this.#log("no window is open; the account sends what waited")
    } catch (error) {
      this.#log("couldn't tell the account whether the person is at this Mac", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  stop(): void {
    this.#cancel?.()
    this.#cancel = undefined
  }

  /** Where an ask goes now and why, read afresh, for Settings to say; nothing is told to the account. */
  async route(): Promise<NoticeRoute> {
    const [idle, banners] = await Promise.all([this.#idle().catch(() => undefined), this.#banners().catch(() => undefined)])
    return noticeRoute({ signedIn: this.#signedIn(), idle, banners })
  }

  /** Looks now: at a start, a wake, and once a minute. */
  async look(): Promise<void> {
    if (!this.#signedIn()) {
      this.#said = undefined
      return
    }
    try {
      const route = await this.route()
      const attending = route.to === "mac"
      if (route.why !== this.#why && (route.why === "banners-off" || route.why === "focus"))
        this.#log(route.why === "focus" ? localWords("a Focus holds Mako's banners on this Mac; the account sends asks to the person's phone") : localWords("Mako's banners are off on this Mac; the account sends asks to the person's phone"), bannerFields(route))
      this.#why = route.why
      // Here: said each minute, as the account forgets it. Gone: said once.
      if (!attending && this.#said !== true) return
      await this.#say(attending)
      if (attending !== this.#said) this.#log(attending ? localWords("the person is at this Mac; the account holds their notices") : localWords("the person left this Mac; the account sends what waited"), route.idleSeconds === undefined ? {} : { idleSeconds: route.idleSeconds })
      this.#said = attending
      this.#failing = false
    } catch (error) {
      if (!this.#failing) this.#log("couldn't tell the account whether the person is at this Mac", { error: error instanceof Error ? error.message : String(error) })
      this.#failing = true
    }
  }
}

function bannerFields(route: NoticeRoute): Record<string, string | number> {
  const banners = route.banners
  return {
    ...(route.idleSeconds !== undefined && { idleSeconds: route.idleSeconds }),
    ...(banners && { authorization: banners.authorization, alert: banners.alert, alertStyle: banners.alertStyle, focus: banners.focus }),
  }
}
