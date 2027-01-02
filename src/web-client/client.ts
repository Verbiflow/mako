import { RemoteAppViews } from "./app-views"
import { WebPreferences } from "./account-preferences"
import { createContext, useContext } from "react"
import { AccountList } from "./account-list"
import { reportAttention } from "./attention"
import { conversationsChunk } from "./chunks"
import type { WebConversations } from "./conversations"
import { ARCHIVE_PLANS, HELD_MESSAGES, Gateway, type WebAccount, type WebConnection } from "./gateway"
import { WebPush } from "./push"
import { loadReadState } from "./read-state"
import { loadDismissed } from "./dismissed-asks"
import { LONG_RETURN_ANSWER_MS, RETURNED_EVENT, watchReturns, type Returned, type ReturnKind } from "./resume"
import { setWakeDriver } from "@/lib/wake-device"
import { setShareBridge } from "@/state/thread-shares"
import { setVariablesWriter } from "@/state/project-variables"
import { webVariablesWriter } from "./variables-writer"
import { webWakeDriver } from "./wake-web"
import { forgetPages } from "./kept-pages"

/** What the page that hosts the client gives it: where the gateway is, and this browser's sign-in. */
export interface WebClientOptions {
  /** The gateway's origin: the page's own. */
  origin: string
  /** The path the app is served under, ending in `/`: `/` for an app at the root of its own host. */
  base: string
  /** A connection token for this browser's sign-in; rejects with `SignedOutError` once it ended. */
  connect(): Promise<WebConnection>
  /** Ends this browser's sign-in, everywhere at once. */
  signOut(): Promise<void>
  /** Where a person signs in, coming back to `next`. */
  signInUrl(next: string): string
  /** The build serving the page, for Diagnostics. */
  build?: string
  /**
   * Called once, after the app's first screen has painted with the account's Threads and the screens it reads next (a
   * Thread, New) have arrived: the moment for the page's own work that can wait, such as installing its service worker.
   */
  painted?(): void
}

/** One signed-in browser: its gateway, the account's list it follows, its conversations and its notifications. */
export class WebClient {
  readonly options: WebClientOptions
  readonly gateway: Gateway
  readonly account: WebAccount
  readonly deviceId: string
  readonly list: AccountList
  readonly appViews: RemoteAppViews
  /** The preferences that follow the account: the theme, the Fin settings and the harness order, read from it directly. */
  readonly preferences: WebPreferences
  /** The conversations once read: what a return wakes, and what hiding lets go of. */
  #loaded: WebConversations | undefined
  #ended = false
  readonly push: WebPush
  readonly #stops: Array<() => void> = []

  private constructor(options: WebClientOptions, gateway: Gateway, who: WebConnection) {
    this.options = options
    this.gateway = gateway
    this.account = who.account
    this.deviceId = who.deviceId
    const endWriter = setVariablesWriter(webVariablesWriter(gateway, who.account.id, who.deviceId))
    this.#stops.push(endWriter, gateway.onSignedOut(endWriter))
    this.appViews = new RemoteAppViews(this)
    this.list = new AccountList(gateway, who.account.id, (device, sessions) => this.#loaded?.withdrawDevice(device, sessions))
    this.preferences = new WebPreferences(gateway, who.account.id)
    this.#stops.push(gateway.onSignedOut(() => {
      this.preferences.stop()
      void this.#forgetPreviews()
    }))
    this.list.followPreferences(this.preferences)
    loadReadState(who.account.id)
    loadDismissed(who.account.id)
    this.push = new WebPush(gateway)
  }

  /** Confirm whose list to paint before reading a saved project path, including on a shared browser. */
  static async start(options: WebClientOptions): Promise<WebClient> {
    const gateway = new Gateway({ origin: options.origin, connect: options.connect, identityChanged: () => location.reload() })
    const client = new WebClient(options, gateway, await gateway.connection())
    client.list.start()
    // Wake, wherever a quiet device shows: sent through the gateway to the device on its network (`webWakeDriver`).
    setWakeDriver(webWakeDriver(client))
    client.#stops.push(() => setWakeDriver(undefined))
    // Sharing, from the list or Settings before any conversation is opened: through the conversations' bridge, installed
    // first if it isn't yet.
    setShareBridge(async () => (await client.conversations()).bridge)
    client.#stops.push(() => setShareBridge(undefined))
    client.#stops.push(reportAttention(gateway))
    client.#stops.push(
      watchReturns({
        // Whatever the list heard since it was last kept is kept as the page goes or is put away (a phone's app switcher
        // hides a page without ending it), for the next visit to paint; transcripts off screen are let go, so iOS is
        // less likely to end the page to free memory and bring it back black.
        hidden: () => {
          client.list.save()
          client.list.park()
          client.#loaded?.releaseHidden()
        },
        returned: (kind, away) => client.#returned(kind, away),
      })
    )
    void client.push.renew().catch((error) => console.warn("[mako] this browser's notifications weren't renewed", error))
    // An archive this browser left under way (the page closed mid-way) is settled, so its Thread isn't left fenced. Its
    // code is read only when there's a plan of one to read.
    if (Object.keys(localStorage).some((key) => key.startsWith(ARCHIVE_PLANS)))
      void import("./archive").then(({ settleArchives }) => settleArchives(gateway, client.deviceId)).catch((error) => console.warn("[mako] an archive left under way wasn't settled", error))
    // A message left on its way by a page before this one carries on with its files, whichever screen opens first.
    if (localStorage.getItem(HELD_MESSAGES + client.account.id))
      void import("./files-client").then(({ startFiles }) => startFiles(client)).catch((error) => console.warn("[mako] a message left on its way wasn't carried on with", error))
    return client
  }

  /**
   * The browser's conversations, each answered by its owner through the gateway and drawn by the renderer's live state:
   * read once a Thread is first opened, so the list paints without them. Installed as the renderer's bridge, which its
   * live state and transcript call as they call a Mac's host.
   */
  async conversations(): Promise<WebConversations> {
    const { WebConversations } = await conversationsChunk.read()
    if (this.#ended) throw new Error("This account is no longer open.")
    if (this.#loaded) return this.#loaded
    const conversations = new WebConversations({ gateway: this.gateway, deviceId: this.deviceId, account: this.account.id, row: (conversation) => this.list.byConversation(conversation), appHint: (owner, hint) => this.appViews.heard(owner, hint), appsReconnected: (owner) => this.appViews.reconnected(owner) })
    window.mako = conversations.bridge
    this.#loaded = conversations
    return conversations
  }

  /**
   * Back in front. Every socket is asked whether it's alive, and one that stays silent for three seconds (700 ms after
   * a long absence), or was already quiet past its heartbeat as a frozen page's is, is ended and opened again, while the
   * list's next follow starts now rather than after its backoff. The list, which followed nothing while hidden, is followed again. Away ten seconds
   * or more, what's shown is stale: the list and the open conversation are read again over HTTP at once, which answers
   * even while a dead socket is being replaced.
   */
  #returned(kind: ReturnKind, away: number): void {
    // Long away, a socket the phone left asleep is more likely dead than slow: it has less time to answer.
    this.gateway.wake(kind === "long" ? LONG_RETURN_ANSWER_MS : undefined)
    // The list let its stream go while hidden; shown again it's read and followed again.
    this.list.unpark()
    this.list.wake()
    this.#loaded?.wake()
    if (kind === "long") {
      void this.list.refresh().catch(() => undefined)
      this.#loaded?.resync()
    }
    window.dispatchEvent(new CustomEvent<Returned>(RETURNED_EVENT, { detail: { kind, away } }))
  }

  async #forgetPreviews(): Promise<void> {
    this.#ended = true
    this.list.forget()
    this.#loaded?.stopKeeping()
    await forgetPages(this.account.id).catch(() => undefined)
  }

  /** Ends this browser's sign-in everywhere, and forgets what it kept to paint the next visit. */
  async signOut(): Promise<void> {
    await this.#forgetPreviews()
    await import("./files-client").then(({ forgetSentFiles }) => forgetSentFiles(this.account.id)).catch(() => undefined)
    this.stop()
    await this.options.signOut()
  }

  stop(): void {
    this.#ended = true
    this.#loaded?.stopKeeping()
    this.appViews.close()
    this.preferences.stop()
    for (const stop of this.#stops.splice(0)) stop()
    this.list.stop()
    this.gateway.close()
  }
}

export const WebClientContext = createContext<WebClient | null>(null)

export function useWebClient(): WebClient {
  const client = useContext(WebClientContext)
  if (!client) throw new Error("The web client isn't started")
  return client
}
