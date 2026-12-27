import { hostWarn } from "../base/host-log.js"
import type { CloudHarnesses } from "../contracts/cloud-harnesses.js"
import { compareVersions } from "../contracts/runtime-version.js"
import type { InstalledRuntime } from "./kept-resume.js"

/**
 * A harness whose build here isn't the one the cloud's machines run. Mako pins one build of each harness per release,
 * on the Mac and in the cloud's image alike (`docs/pinned-harness-builds.md`), and the image follows Mako's main, so
 * this is a Mac on another Mako than the image's. It decides nothing: a session one side's build can't read goes on
 * there from Mako's transcript. It's only what the log names, so a Thread that went on from the transcript is
 * explained by name.
 */
type HarnessSkew = { harness: string; here: string; cloud: string }

/** Each of `harnesses` whose version here (as a restore reads it) isn't the cloud's; one whose version here is unknown says nothing. */
export function harnessSkew(cloud: CloudHarnesses, harnesses: Iterable<string>, installed: (harness: string) => InstalledRuntime): HarnessSkew[] {
  const skew: HarnessSkew[] = []
  for (const harness of new Set(harnesses)) {
    const there = cloud.harnesses[harness]
    const here = installed(harness).version
    if (there && here && compareVersions(here, there) !== 0) skew.push({ harness, here, cloud: there })
  }
  return skew
}

/** How a skew is written in the log: "opencode 2.4.5 here, 2.4.4 in the cloud". */
export function skewText(skew: readonly HarnessSkew[]): string {
  return skew.map((each) => `${each.harness} ${each.here} here, ${each.cloud} in the cloud`).join("; ")
}

/** How long the cloud's word on its image is taken again: a new image is used within it. */
const IMAGE_FRESH_MS = 5 * 60_000

type ImageAccount = { cloudHarnesses?(): Promise<CloudHarnesses | null> }

/** The image the cloud makes machines from, as the signed-in account last heard it (`IMAGE_FRESH_MS`); a failed ask isn't kept. */
export class CloudImage {
  readonly #account: () => ImageAccount | undefined
  readonly #now: () => number
  #heard: { from: ImageAccount; at: number; image: Promise<CloudHarnesses | null> } | undefined

  constructor(account: () => ImageAccount | undefined, now = Date.now) {
    this.#account = account
    this.#now = now
  }

  async read(): Promise<CloudHarnesses | null> {
    const from = this.#account()
    if (!from?.cloudHarnesses) return null
    if (this.#heard?.from === from && this.#now() - this.#heard.at < IMAGE_FRESH_MS) return this.#heard.image
    const heard = { from, at: this.#now(), image: from.cloudHarnesses() }
    this.#heard = heard
    heard.image.catch(() => { if (this.#heard === heard) this.#heard = undefined })
    return heard.image
  }
}

type HarnessSkewLogOptions = {
  /** The cloud's image (`CloudImage`); null while signed out, or when the cloud doesn't say. */
  image(): Promise<CloudHarnesses | null>
  /** The harness here as a restore weighs it (`RuntimeUpdates.restoreRuntime`). */
  installed(harness: string): InstalledRuntime
  /** Says a skew not said before for this image. */
  skewed(skew: readonly HarnessSkew[], cloud: CloudHarnesses): void
}

/**
 * Names, in the log, each harness a Thread moves to the cloud on whose build here isn't the image's, once per image and
 * version here. Asked as a move begins and never waited on: nothing in a move depends on the answer.
 */
export class HarnessSkewLog {
  readonly #options: HarnessSkewLogOptions
  /** Each skew said already, by image, harness and the version here. */
  readonly #said = new Set<string>()

  constructor(options: HarnessSkewLogOptions) {
    this.#options = options
  }

  /** Reads what the cloud runs and says what differs from `harnesses` here; returns at once. */
  note(harnesses: Iterable<string>): void {
    const moving = [...harnesses]
    void this.said(moving).catch((error: Error) => hostWarn("moves", "the cloud's harness versions couldn't be read", { error: error.message }))
  }

  /** What `note` does, for a test to wait on: the skew said now, none when the cloud doesn't say or nothing is new. */
  async said(harnesses: Iterable<string>): Promise<HarnessSkew[]> {
    const cloud = await this.#options.image()
    if (!cloud) return []
    const fresh = harnessSkew(cloud, harnesses, this.#options.installed).filter((each) => {
      const key = `${cloud.image}\0${each.harness}\0${each.here}`
      if (this.#said.has(key)) return false
      this.#said.add(key)
      return true
    })
    if (fresh.length) this.#options.skewed(fresh, cloud)
    return fresh
  }
}
