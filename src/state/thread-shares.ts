import type { ManagedShare, OutputShareStart, ShareAudience, ShareListing } from "@mako/protocol/shares"
import { toast } from "sonner"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Shared Threads (`@mako/protocol/shares`): a link anyone can open to watch one conversation, read-only and live, with
 * what its turns made, until the person stops it. The account keeps them, so every device shares and stops the same
 * way: the desk through its host, the browser through the gateway, each answering the same bridge calls.
 *
 * `shares`: the account's, as last read (live first, then the lately stopped); undefined until read. `dialog`: the
 * conversation whose Share dialog is open.
 */
interface SharesState {
  shares: readonly ManagedShare[] | undefined
  /** The conversation being shared or the share being stopped, by its conversation, while the account answers. */
  busy: string | null
  failure: { conversation: string; message: string } | null
  /** Why the account's list couldn't be read last, until it's read. */
  listFailure: string | null
  /** `at`: where on the screen it was asked for (the menu row, the button), which the panel opens beside. */
  dialog: { conversation: string; title: string; at: ShareAnchor } | null
}

/** A place on the screen, as a click's target measured it: what the Share panel is anchored to. */
type ShareAnchor = { x: number; y: number; width: number; height: number; side?: "right" | "bottom" }

/** Where a click asked for the Share panel: its target's box, or the window's middle for none. */
export function anchorOf(target: EventTarget | null): ShareAnchor {
  if (target instanceof Element) return boxOf(target, "bottom")
  return { x: innerWidth / 2, y: innerHeight / 3, width: 0, height: 0 }
}

function boxOf(element: Element, side: "right" | "bottom"): ShareAnchor {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height, side }
}

/**
 * Where the Share panel opens for a conversation whose menu asked for it, the menu closing as it does: beside its row in
 * the rail, where one is on screen; else under the open Thread's Share button; else where the menu's row was.
 */
export function anchorFor(conversation: string, target: EventTarget | null): ShareAnchor {
  const row = [...document.querySelectorAll("[data-thread-row][data-conversation-id]")].find((each) => each.getAttribute("data-conversation-id") === conversation && each.getClientRects().length > 0)
  if (row) return boxOf(row, "right")
  const header = document.querySelector("[data-thread-action=share-header]")
  if (header && header.getClientRects().length > 0) return boxOf(header, "bottom")
  return anchorOf(target)
}

export const sharesStore = createStore<SharesState>({ shares: undefined, busy: null, failure: null, listFailure: null, dialog: null })
export const useShares = createHook(sharesStore)

/** The live share of a conversation, if it has one. */
export function liveShareOf(state: Pick<SharesState, "shares">, conversation: string): ShareListing | undefined {
  return state.shares?.find((share): share is ShareListing => "conversation" in share && share.conversation === conversation && !share.stoppedAt)
}

function kept(share: ManagedShare): void {
  const others = (sharesStore.get().shares ?? []).filter((each) => each.token !== share.token)
  // Live ones first, newest first; then the stopped.
  const all = [share, ...others].sort((a, b) => Number(Boolean(a.stoppedAt)) - Number(Boolean(b.stoppedAt)) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  sharesStore.set({ shares: all })
}

/** Copies a share's link: whether it went, which the button that asked says in place. One that didn't names the link. */
export async function copyShareLink(share: Pick<ShareListing, "url">): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(share.url)
    return true
  } catch {
    toast.error("The link wasn't copied", { description: share.url })
    return false
  }
}

/** What sharing calls on: the account's shares, made, changed and stopped, and a conversation's earlier turns kept. */
type ShareBridge = Pick<MakoBridge, "shares" | "shareThread" | "changeShare" | "stopShare" | "keepMade">

let shareBridge: () => Promise<ShareBridge> = async () => getMako()

/**
 * Where sharing's calls go: the renderer's bridge by default, as a Mac's app has it from the start. The web app installs
 * its bridge only once a conversation is first opened, so it sets one that installs it first; a Thread shared from the
 * list, or Settings' shared links, is answered before any conversation is opened. Undefined goes back to the default.
 */
export function setShareBridge(source: (() => Promise<ShareBridge>) | undefined): void {
  shareBridge = source ?? (async () => getMako())
}

export const threadShares = {
  async shareOutput(start: OutputShareStart) {
    const link = await getMako().shareOutput(start)
    kept(link)
    return link
  },

  /**
   * The account's shares, read again. One that fails keeps what was read before (none, the first time), so sharing
   * stays offered, and Settings says why beside Try again.
   */
  async load(): Promise<void> {
    try {
      sharesStore.set({ shares: await (await shareBridge()).shares(), listFailure: null })
    } catch (error) {
      sharesStore.set({ shares: sharesStore.get().shares ?? [], listFailure: error instanceof Error ? error.message : String(error) })
    }
  },

  openDialog(conversation: string, title: string, at: ShareAnchor): void {
    sharesStore.set({ dialog: { conversation, title, at: { x: at.x, y: at.y, width: at.width, height: at.height, ...(at.side && { side: at.side }) } }, failure: null })
    void threadShares.load()
  },

  closeDialog(): void {
    sharesStore.set({ dialog: null, failure: null })
  },

  /**
   * Shares a conversation: its live link, or a new one. Then the host that runs it keeps what its earlier turns made
   * too, best effort: a host from before this, or one that's off, keeps what later turns make, from the account's word.
   */
  async share(conversation: string, audience: ShareAudience = { kind: "link" }): Promise<ShareListing | undefined> {
    sharesStore.set({ busy: conversation, failure: null })
    try {
      const bridge = await shareBridge()
      const share = await bridge.shareThread(conversation, audience)
      kept(share)
      void bridge.keepMade(conversation).catch(() => undefined)
      return share
    } catch (error) {
      sharesStore.set({ failure: { conversation, message: error instanceof Error ? error.message : String(error) } })
      return undefined
    } finally {
      sharesStore.set({ busy: null })
    }
  },

  /** Who may open a share now; its link stays the same. */
  async change(share: Pick<ShareListing, "token" | "conversation">, audience: ShareAudience): Promise<boolean> {
    sharesStore.set({ busy: share.conversation, failure: null })
    try {
      kept(await (await shareBridge()).changeShare(share.token, audience))
      return true
    } catch (error) {
      sharesStore.set({ failure: { conversation: share.conversation, message: error instanceof Error ? error.message : String(error) } })
      return false
    } finally {
      sharesStore.set({ busy: null })
    }
  },

  /** Stops a share: its link, its live view and its artifacts' URLs end at once. */
  async stop(share: ManagedShare): Promise<boolean> {
    const conversation = "output" in share ? share.token : share.conversation
    sharesStore.set({ busy: conversation, failure: null })
    try {
      kept(await (await shareBridge()).stopShare(share.token))
      return true
    } catch (error) {
      sharesStore.set({ failure: { conversation, message: error instanceof Error ? error.message : String(error) } })
      return false
    } finally {
      sharesStore.set({ busy: null })
    }
  },
}
