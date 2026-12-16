import { toast } from "sonner"
import { ElementDetailSchema, type ContextInput, type ElementDetail } from "@/lib/context-detail"
import { pinInputs, type FrozenPin } from "@/lib/frozen-pins"
import { getMako, hasBridge } from "@/lib/bridge"
import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { addContext } from "@/state/composer-context"
import { controlPreviewStore } from "@/state/control-preview"
import { createHook, createStore } from "@/state/store"
import {
  ELEMENT_PICK_WAIT_MS,
  type ElementPick,
  type FrozenFrame,
  type FreezeStatus,
  type ElementPickBrowser,
  type ElementPickState,
  type ElementPickTab,
  type ElementPickTarget,
  type ElementPickTargets,
} from "@mako/host/contracts/element-picks"

/**
 * Picking an element in a web page for the composer. Mako doesn't show web
 * pages itself, so the person points in their own browser tab (Chrome through
 * the Mako Browser extension, a Chromium browser on a debugging port, or an
 * Electron app an agent opened): this asks the host for the tabs it can
 * reach, starts a pick in one, waits for it in slices, and turns what was
 * picked into context chips with `addContext`, one per element.
 */

export type { ElementPickBrowser, ElementPickTab, ElementPickTargets } from "@mako/host/contracts/element-picks"

type Targets =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; value: ElementPickTargets }
  | { kind: "error"; message: string }

export interface ActivePick {
  id: string
  /** The tab's title or host, for the line above the composer. */
  place: string
  /** The overlay isn't up yet. */
  starting: boolean
}

export interface FrozenReview {
  frame: FrozenFrame
  place: string
  hasDraft: boolean
  check(): Promise<FreezeStatus>
  deliver(pins: readonly FrozenPin[], reviewed: FreezeStatus, send: boolean): Promise<FreezeStatus>
}

interface ElementPicksState {
  frozen?: FrozenReview
  freezing?: string
  targets: Targets
  /** The palette's chooser is open. */
  choosing: boolean
  /** The control that opened the chooser: it opens there (`pressedAnchor`). */
  anchor?: Element | PressedPlace | null
  active?: ActivePick
}

export const elementPicksStore = createStore<ElementPicksState>({ targets: { kind: "idle" }, choosing: false })
export const useElementPicks = createHook(elementPicksStore)

/** A tab's host for a row, or the URL when it has none. */
export function tabHost(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** Whether a tab shows an address: same port, and the same host or both on this machine. */
function showsAddress(url: string, address: { host: string; port: number }): boolean {
  try {
    const parsed = new URL(url)
    const local = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]"
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)) === address.port &&
      (parsed.hostname === address.host || (local(parsed.hostname) && local(address.host)))
  } catch {
    return false
  }
}

export interface OrderedTabs {
  /** Tabs showing the Thread's own app. */
  app: ElementPickTab[]
  other: ElementPickTab[]
}

/** The chooser's rows: tabs on the Thread's own app first, then the rest in the browser's order. */
export function orderTabs(tabs: readonly ElementPickTab[], app?: { host: string; port: number }): OrderedTabs {
  const own = app ? tabs.filter((tab) => showsAddress(tab.url, app)) : []
  return { app: own, other: tabs.filter((tab) => !own.includes(tab)) }
}

/** The browsers that can't list tabs now, and why, for the chooser's disabled rows. */
export function unreachableBrowsers(targets: ElementPickTargets): ElementPickBrowser[] {
  return targets.browsers.filter((browser) => browser.kind === "browser" && browser.status !== "connected")
}

function decode(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * One chip per element: each keeps its own crop, selector and source, which
 * is what an agent needs to find each one again. The comment is the
 * person's words about the whole pick, so one element carries it on its
 * chip, and several carry it once, as the words after the last chip, rather
 * than repeating it on every one.
 */
export function pickContexts(pick: ElementPick): ContextInput[] {
  const comment = pick.comment.trim()
  const single = pick.elements.length === 1
  return pick.elements.map((element, index) => {
    const fields: ElementDetail = {
      kind: "element",
      url: pick.url,
      title: pick.title,
      tag: element.tag,
      selector: element.selector,
      html: element.html,
      styles: element.styles,
      box: element.box,
    }
    if (element.role) fields.role = element.role
    if (element.name) fields.name = element.name
    if (element.component) fields.component = element.component
    if (element.source) fields.source = element.source
    if (single && comment) fields.comment = comment
    // The host's wire type mirrors this one; parsing holds the two together.
    const detail = ElementDetailSchema.parse(fields)
    const input: ContextInput = { detail, label: element.label }
    if (element.image) {
      const name = element.label.replace(/[^\w .#-]+/g, "-").slice(0, 40) || element.tag
      input.image = new File([decode(element.image.data)], `${name}.png`, { type: "image/png" })
    }
    if (!single && comment && index === pick.elements.length - 1) input.text = comment
    return input
  })
}

export interface PickGuard {
  current(): boolean
  /** Check the host too. Its source may have changed since the last frame reached the desk. */
  verify(): Promise<boolean>
  finish?(): void
}

/** A mounted draft owns the whole selection, including a send that waits for image staging. */
interface PickComposer {
  conversation?: string
  current(): boolean
  text(): string
  draftOnly?(): boolean
  approval?(): string | undefined
  send(guard: PickGuard): void
}

let composer: PickComposer | undefined
let latest: string | undefined
let releaseFrame: (() => void) | undefined

export function bindPickComposer(destination: PickComposer) {
  composer = destination
  return () => {
    if (composer !== destination) return
    composer = undefined
    elementPicks.cancel()
  }
}

type PickTarget = ElementPickTarget | { conversation: string; source: string }

function unchanged(target: PickTarget, destination: PickComposer) {
  if (composer !== destination || !destination.current()) return false
  if (!("conversation" in target)) return true
  const { previews, errors } = controlPreviewStore.get()
  return target.conversation === destination.conversation && !errors[target.conversation] &&
    previews[target.conversation]?.pickSource === target.source
}

function settle(state: Exclude<ElementPickState, { status: "picking" }>, destination: PickComposer, guard: PickGuard, original: string) {
  const { current } = guard
  elementPicksStore.set({ active: undefined })
  if (state.status === "cancelled") {
    // Esc in the page, or Cancel here, needs no word back; anything else does.
    if (state.by === "page") toast(state.reason)
    else if (state.by === "mako" && state.reason !== "Cancelled in Mako.") toast.error(state.reason)
    return
  }
  if (!current()) return
  const inputs = pickContexts(state.pick)
  const missingImage = inputs.some((input) => !input.image)
  const send = state.pick.send && !state.pick.omitted && !missingImage && destination.text() === original
  if (!inputs.length || !inputs.every((input) => current() && addContext(input, destination.conversation))) return
  if (!current()) return
  if (send) {
    const text = destination.text()
    destination.send({ current: () => current() && destination.text() === text, verify: guard.verify })
  }
  // The person finished in the browser; this window is where the chips are.
  void getMako().surfaceWindow().catch(() => undefined)
  const label = inputs.length === 1 ? inputs[0]!.label : `${inputs.length} elements`
  if (missingImage && !state.pick.omitted && inputs.length === 1) {
    toast(`Added ${label} without an image. Review the draft before sending.`)
  } else if (state.pick.omitted || missingImage) {
    const missing = state.pick.omitted ? (missingImage ? "elements and images" : "elements") : "images"
    toast(`Added ${label}. Some ${missing} were left out. Review the draft before sending.`)
  } else toast(`Added ${label}`)
}

async function follow(id: string, first: ElementPickState, destination: PickComposer, guard: PickGuard, original: string) {
  let state = first
  while (state.status === "picking" && latest === id) {
    try {
      state = await getMako().waitElementPick(id, ELEMENT_PICK_WAIT_MS)
    } catch (error) {
      state = { status: "cancelled", by: "mako", reason: error instanceof Error ? error.message : "Mako lost the pick." }
    }
  }
  if (state.status === "picked" && guard.current() && !(await guard.verify()))
    state = { status: "cancelled", by: "page", reason: "Check the preview and pick the elements again." }
  if (latest === id && state.status !== "picking") settle(state, destination, guard, original)
}

function frozenReview(
  frame: FrozenFrame, place: string, original: string, approval: string | undefined, destination: PickComposer, current: () => boolean
): FrozenReview {
  const id = frame.id
  const hasDraft = Boolean(original.trim() || approval || destination.draftOnly?.())
  let sending = false
  const check = async (): Promise<FreezeStatus> => {
    if (!current()) return "gone"
    const result = await getMako().checkElementFrame(id).catch(() => "gone" as const)
    return current() ? result : "gone"
  }
  const finish = () => {
    if (latest !== id) return
    releaseFrame?.()
  }
  return {
    frame, place, check, hasDraft,
    async deliver(pins, reviewed, send) {
      if (sending || reviewed === "gone" || !pins.length || (send && hasDraft)) return "gone"
      const inputs = pinInputs(frame, pins)
      sending = true
      const status = await check()
      if (status !== reviewed || !current()) {
        sending = false
        return current() ? status : "gone"
      }
      const untouched = destination.text() === original && !destination.draftOnly?.() && destination.approval?.() === approval
      // Keep the editor if the composer declined the batch. Once it owns any chips, never post them twice.
      let added = 0
      for (const input of inputs) {
        if (!current() || !addContext(input, destination.conversation)) break
        added++
      }
      if (!added && current()) {
        sending = false
        toast("Return to the original draft and try adding the pins again.")
        return status
      }
      if (latest === id) elementPicksStore.set({ frozen: undefined })
      if (added !== inputs.length) {
        finish()
        toast("Some pins couldn’t be added. Check the draft before sending.")
        return "gone"
      }
      if (!send || !untouched || !current()) {
        finish()
        toast("Feedback added to the draft. Review it before sending.")
        return status
      }
      const text = destination.text()
      destination.send({
        current: () => current() && destination.text() === text && destination.approval?.() === approval,
        async verify() {
          if (await check() === reviewed) return true
          toast("The source changed. Review the frozen feedback in your draft before sending.")
          return false
        },
        finish,
      })
      return status
    },
  }
}

export const elementPicks = {
  async freeze(target: PickTarget, place: string) {
    const destination = composer
    if (!destination || !unchanged(target, destination)) return
    elementPicks.cancel()
    const id = crypto.randomUUID()
    latest = id
    const original = destination.text()
    const approval = destination.approval?.()
    const current = () => latest === id && unchanged(target, destination)
    const expiry = setTimeout(() => {
      if (latest !== id) return
      elementPicks.cancel()
      toast("This review expired. Freeze the page again.")
    }, 600_000)
    releaseFrame = () => {
      clearTimeout(expiry)
      releaseFrame = undefined
      void getMako().cancelElementPick(id).catch(() => undefined)
    }
    elementPicksStore.set({ choosing: false, freezing: place })
    try {
      const frame = await getMako().freezeElementPick("conversation" in target ? { id, ...target } : { id, target })
      if (latest !== id) {
        void getMako().cancelElementPick(id).catch(() => undefined)
        return
      }
      if (!current() || frame.id !== id) {
        elementPicks.cancel()
        return
      }
      elementPicksStore.set({ freezing: undefined, frozen: frozenReview(frame, place, original, approval, destination, current) })
    } catch {
      if (latest !== id) return
      elementPicks.cancel()
      toast.error("Couldn’t freeze this view safely. Try again when the page is still.")
    }
  },

  async loadTargets(): Promise<void> {
    if (!hasBridge()) return
    if (elementPicksStore.get().targets.kind !== "ready") elementPicksStore.set({ targets: { kind: "loading" } })
    try {
      elementPicksStore.set({ targets: { kind: "ready", value: await getMako().elementPickTargets() } })
    } catch (error) {
      elementPicksStore.set({ targets: { kind: "error", message: error instanceof Error ? error.message : "Browser tabs couldn’t be listed." } })
    }
  },

  /** Open or close the palette's chooser. */
  choose(open: boolean): void {
    elementPicksStore.set(open ? { choosing: true, anchor: pressedAnchor() } : { choosing: false })
    if (open) void elementPicks.loadTargets()
  },

  /** Turn on browser use for a browser that is set up but not connected, then list again. */
  async connect(browser: string): Promise<void> {
    try {
      await getMako().connectBrowser(browser)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The browser didn’t connect.")
    }
    await elementPicks.loadTargets()
  },

  /**
   * Start a pick in a tab, or in the tab a conversation's agent is showing.
   * The tab comes forward with the picker in it; the chips arrive when the
   * person adds them there. A pick already running ends first.
   */
  async start(target: PickTarget, place: string): Promise<void> {
    const destination = composer
    if (!destination || !unchanged(target, destination)) return
    elementPicks.cancel()
    const id = crypto.randomUUID()
    latest = id
    const guard: PickGuard = {
      current: () => latest === id && unchanged(target, destination),
      async verify() {
        if (!("conversation" in target)) return true
        try {
          return await getMako().elementPickSource(target.conversation, target.source)
        } catch {
          return false
        }
      },
    }
    const original = destination.text()
    elementPicksStore.set({ active: { id, place, starting: true }, choosing: false })
    let state: ElementPickState
    try {
      state = await getMako().startElementPick("conversation" in target ? { id, ...target } : { id, target })
    } catch (error) {
      if (latest !== id) return
      elementPicksStore.set({ active: undefined })
      toast.error(error instanceof Error ? error.message : "The pick couldn’t start.")
      return
    }
    if (latest !== id) {
      if (state.status === "picking") void getMako().cancelElementPick(id).catch(() => undefined)
      return
    }
    if (state.status === "picking")
      elementPicksStore.set({ active: { id, place: state.title || (state.url ? tabHost(state.url) : place), starting: false } })
    await follow(id, state, destination, guard, original)
  },

  /** End the running pick from Mako; the overlay leaves the page and nothing is added. */
  cancel(): void {
    latest = undefined
    releaseFrame?.()
    elementPicksStore.set({ frozen: undefined, freezing: undefined })
    const active = elementPicksStore.get().active
    if (!active) return
    elementPicksStore.set({ active: undefined })
    void getMako().cancelElementPick(active.id).catch(() => undefined)
  },
}
