import { WINDOW } from "@/state/screen-origin"
import { useContext, useEffect } from "react"
import { z } from "zod"
import { accountListStore } from "./account-list"
import { busyWhen } from "./busy"
import { WebClientContext, type WebClient } from "./client"
import { connectFiles, forgetHeldFiles, reloadLosesFiles, restoreFiles, type FileLink, type FilesTo } from "./held-files"
import { UploadAnswerSchema } from "./file-upload"
import { HELD_MESSAGES } from "./gateway"
import { connectMessages, keptMessages } from "./held-messages"
import { outboxHolds } from "./outbox"
import { RETURNED_EVENT } from "./resume"
import { ownerCall, type Owner } from "./start"

/*
 * The signed-in client's side of sending files: which calls carry a piece, what says a computer is off or back, and
 * what a page finds again after a reload. Read with the first screen that has a composer, or at start when a page
 * before this one left a message on its way.
 */

/** An `AgentRefused`: what else a message to a Fin answers, nothing here reads. */
const RefusedSchema = z.object({ refused: z.string(), why: z.string() })

const started = new WeakMap<WebClient, true>()

/** `link`: a fixture's own, for a page with no gateway. */
export function startFiles(client: WebClient, link: FileLink = filesLink(client)): void {
  if (started.has(client)) return
  started.set(client, true)
  const { account } = client
  const endFiles = connectFiles(link)
  const kept = new Set(keptMessages(account.id).map((message) => message.id))
  const endMessages = connectMessages({
    account: account.id,
    prompt: async (conversation, id, text, attachments) => void (await (await client.conversations()).call(conversation, "mako:live-prompt", [conversation, id, text, attachments])),
    direct: async (conversation, message) => RefusedSchema.safeParse(await (await client.conversations()).call(conversation, "mako:agents-direct", [conversation, message])).data?.why,
    // A held message going once its files are there: the window finishing an older send, not the person acting now.
    toHarness: async (message, harness, text, attachments) =>
      (await import("./harness-switch")).continueOnHarness(WINDOW, { conversation: message.conversation, ...(message.owner.kind === "cloud" && { cloudThread: message.owner.threadId }) }, harness, text, attachments),
    listed: (signal) => new Promise((resolve, reject) => {
      const look = () => {
        if (!signal.aborted && accountListStore.get().phase !== "live") return
        off()
        signal.removeEventListener("abort", look)
        if (signal.aborted) reject(signal.reason)
        else resolve()
      }
      const off = accountListStore.subscribe(look)
      signal.addEventListener("abort", look)
      look()
    }),
  }, restoreFiles(outboxHolds, (message) => kept.has(message)))
  busyWhen(reloadLosesFiles)
  client.gateway.onSignedOut(() => {
    endMessages()
    endFiles()
  })
}

function filesLink({ account, gateway, deviceId }: WebClient): FileLink {
  return {
    account: account.id,
    send: async (owner, command) => UploadAnswerSchema.parse(await ownerCall({ session: gateway.uploads }, deviceId, owner, "mako:prompt-upload", [command])),
    off: (owner) => owner.kind === "mac" && accountListStore.get().quiet.has(owner.deviceId),
    changed(listener) {
      let quiet = accountListStore.get().quiet
      const off = accountListStore.subscribe(() => {
        const now = accountListStore.get().quiet
        // Each change of the list makes the map again: only a device gone off or come back matters here.
        if (now.size === quiet.size && [...now.keys()].every((device) => quiet.has(device))) return
        quiet = now
        listener()
      })
      window.addEventListener(RETURNED_EVENT, listener)
      window.addEventListener("online", listener)
      return () => {
        off()
        window.removeEventListener(RETURNED_EVENT, listener)
        window.removeEventListener("online", listener)
      }
    },
    idle: () => gateway.restUploads(),
  }
}

/** Signed out: the files and messages this browser kept go with it. */
export async function forgetSentFiles(account: string): Promise<void> {
  localStorage.removeItem(HELD_MESSAGES + account)
  await forgetHeldFiles(account)
}

/** Makes files sendable from the screen that uses it. Without a signed-in client (a fixture) they're only attached. */
export function useSendsFiles(): void {
  const client = useContext(WebClientContext)
  useEffect(() => {
    if (client) startFiles(client)
  }, [client])
}

/** Where a conversation's files go: its computer, or its cloud machine, by its row in the account's list. */
export function filesTo(owner: Owner | undefined): FilesTo | undefined {
  if (!owner) return undefined
  return { owner, name: owner.kind === "cloud" ? "the cloud machine" : (accountListStore.get().devices.get(owner.deviceId)?.name ?? "that computer") }
}
