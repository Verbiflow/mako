import { errorMessage } from "@mako/host/contracts/error-message"
import type { AgentRefused, AgentsDirected } from "@mako/host/contracts/agents"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { z } from "zod"
import { acpStore } from "@/state/acp-state"
import { steerTo } from "@/state/acp-queue"
import { createHook, createStore } from "@/state/store"
import { whileBusy } from "./busy"
import { readDraft, writeDraft } from "./drafts"
import { BACKOFF_MS, change, filesThere, heldFile, interrupted, messagePlace, placeFiles, releaseFiles, sendFiles, type FilesTo } from "./held-files"
import { HELD_MESSAGES } from "./gateway"
import { sendMessage } from "./outbox"
import { sendWithReviewNotes } from "./review-notes"

/**
 * Messages the person sent whose files are still on their way (`held-files.ts`). Send works at once: the message leaves
 * the field and stands over the composer until every file is on its computer, then goes as any message does. Kept by
 * this browser, so a reload, a locked phone or a computer that's off only makes it later: it goes the next time Mako is
 * open here with the computer in reach. The account never holds the message's files, so nothing sends it for the phone.
 *
 * Its request ID is the one it had when it was sent. The host settles a repeated ID with its first answer, so a try
 * whose answer was lost is simply made again.
 */

const HowSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message") }),
  z.object({ kind: z.literal("steer") }),
  /** Straight to one of an Apex's Fins. */
  z.object({ kind: z.literal("direct"), fin: z.string(), name: z.string() }),
  /** Onto another harness: the message is the switch, which only the open Thread can make. */
  z.object({ kind: z.literal("harness"), harness: z.string() }),
])
const HeldMessageSchema = z.object({
  id: z.string(),
  conversation: z.string(),
  owner: z.discriminatedUnion("kind", [z.object({ kind: z.literal("mac"), deviceId: z.string() }), z.object({ kind: z.literal("cloud"), threadId: z.string() })]),
  /** The computer its files go to, as the person knows it. */
  name: z.string(),
  text: z.string(),
  files: z.array(z.string()),
  how: HowSchema,
})
export type HeldMessage = z.infer<typeof HeldMessageSchema>

interface HeldMessages {
  messages: readonly HeldMessage[]
  /** Why one didn't go, by ID, until the person tries it again or takes it back. */
  refused: ReadonlyMap<string, string>
}
const heldStore = createStore<HeldMessages>({ messages: [], refused: new Map() })
export const useHeldMessages = createHook(heldStore)

/** What sending a message needs of the signed-in client. */
export interface MessageLink {
  account: string
  /** One call to the conversation's owner, straight, whether or not the conversation was ever opened here. */
  call(conversation: string, channel: string, args: readonly unknown[]): Promise<unknown>
  /** The message on another harness, once its Thread is the open one. */
  toHarness(message: HeldMessage, harness: string, text: string, attachments: PromptAttachment[]): Promise<boolean>
  /** Once the account's list is live: before that, no call knows its owner. */
  listed(signal: AbortSignal): Promise<void>
}
let link: MessageLink | undefined
const runs = new Map<string, AbortController>()

function write(messages: readonly HeldMessage[]): void {
  heldStore.set({ messages })
  if (!link) return
  try {
    if (messages.length) localStorage.setItem(HELD_MESSAGES + link.account, JSON.stringify(messages))
    else localStorage.removeItem(HELD_MESSAGES + link.account)
  } catch {
    // Storage full or refused: kept for this page only.
  }
}

function refuse(id: string, why: string | undefined): void {
  const refused = new Map(heldStore.get().refused)
  if (why === undefined) refused.delete(id)
  else refused.set(id, why)
  heldStore.set({ refused })
}

/** The messages kept for an account, before they're carried on with. */
export function keptMessages(account: string): HeldMessage[] {
  try {
    return z.array(HeldMessageSchema).safeParse(JSON.parse(localStorage.getItem(HELD_MESSAGES + account) ?? "[]")).data ?? []
  } catch {
    return []
  }
}

/** Carries on with the messages a page before this one left, once their files are attached again (`restoreFiles`). */
export function connectMessages(next: MessageLink, files: Promise<void>): () => void {
  link = next
  const kept = keptMessages(next.account)
  heldStore.set((state) => ({ messages: [...kept, ...state.messages.filter((message) => !kept.some((each) => each.id === message.id))] }))
  void files.then(() => {
    if (link === next) for (const message of kept) start(message.id)
  })
  return () => {
    if (link !== next) return
    for (const stop of runs.values()) stop.abort()
    runs.clear()
    link = undefined
  }
}

/** Takes a message from the field, to go once its files are there. */
export function holdMessage(message: HeldMessage): void {
  write([...heldStore.get().messages, message])
  placeFiles(message.files, messagePlace(message.id))
  start(message.id)
}

const held = (id: string) => heldStore.get().messages.find((message) => message.id === id)

function start(id: string): void {
  const message = held(id)
  if (!message || runs.has(id)) return
  refuse(id, undefined)
  const stop = new AbortController()
  runs.set(id, stop)
  void run(message, stop.signal)
    .catch((error: Error) => {
      if (!stop.signal.aborted) refuse(id, errorMessage({ error }))
    })
    .finally(() => {
      if (runs.get(id) === stop) runs.delete(id)
    })
}

async function run(message: HeldMessage, signal: AbortSignal): Promise<void> {
  // A browser that wouldn't keep a file has only its message left after a reload.
  if (message.files.some((id) => !heldFile(id))) throw new Error("This browser didn't keep its files. Take the message back and attach them again.")
  const to: FilesTo = { owner: message.owner, name: message.name }
  sendFiles(message.files, to)
  const attachments = await filesThere(message.files, signal)
  // Every file taken out of a message without words leaves nothing to send.
  if (!attachments.length && !message.text) return settle(message.id)
  if (message.how.kind === "harness") await opened(message.conversation, signal)
  for (let tries = 0; ; tries++) {
    try {
      await link?.listed(signal)
      signal.throwIfAborted()
      if (!(await whileBusy(deliver(message, attachments)))) throw new Error("It didn't go. Try again.")
      return settle(message.id)
    } catch (error) {
      if (signal.aborted) return
      if (!interrupted(error)) throw error
      await change(BACKOFF_MS[Math.min(tries, BACKOFF_MS.length - 1)]!, signal)
      signal.throwIfAborted()
    }
  }
}

/** Until the conversation is the open one. */
function opened(conversation: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const look = () => {
      if (!signal.aborted && acpStore.get().activeKey !== conversation) return
      off()
      signal.removeEventListener("abort", look)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    const off = acpStore.subscribe(look)
    signal.addEventListener("abort", look)
    look()
  })
}

/** Sends one message whose files are there; false, or an error in words, when its computer won't take it. */
async function deliver(message: HeldMessage, attachments: PromptAttachment[]): Promise<boolean> {
  const { conversation, id, how } = message
  const to = link
  if (!to) return false
  if (how.kind === "direct") {
    // SAFETY: the owner answers `mako:agents-direct` with what its bridge method declares.
    const answer = (await to.call(conversation, "mako:agents-direct", [conversation, { to: how.fin, request: id, text: message.text, ...(attachments.length && { attachments }) }])) as AgentsDirected | AgentRefused
    if ("refused" in answer) throw new Error(answer.why)
    return true
  }
  return sendWithReviewNotes(conversation, id, message.text, async (text) => {
    if (how.kind === "harness") return to.toHarness(message, how.harness, text, attachments)
    const live = acpStore.get().conversations[conversation]
    // Open here and live, it goes as one typed now would, drawn in the transcript as it goes. Never opened here, or
    // still read from its copy while its computer comes back, it's given to its computer straight.
    if (live?.kind === "live" && live.hydrated && !live.copy) {
      if (how.kind === "steer") return steerTo(conversation, text, attachments, id)
      return sendMessage({ conversation, ...(message.owner.kind === "cloud" && { cloudThread: message.owner.threadId }) }, id, text, attachments)
    }
    await to.call(conversation, "mako:live-prompt", [conversation, id, text, attachments])
    return true
  })
}

/** Lets a message go: it went, or it held nothing any more. */
function settle(id: string): void {
  const message = held(id)
  if (!message) return
  write(heldStore.get().messages.filter((each) => each.id !== id))
  releaseFiles(message.files)
}

export const heldRefusal = (id: string) => heldStore.get().refused.get(id)

/** Tries a message that didn't go again; its files keep their places. */
export function retryHeld(id: string): void {
  start(id)
}

/** Takes one file out of a held message, which goes without it. */
export function dropHeldFile(id: string, file: string): void {
  write(heldStore.get().messages.map((message) => (message.id === id ? { ...message, files: message.files.filter((each) => each !== file) } : message)))
  releaseFiles([file])
}

/** Takes a message back into its draft, words and files, as it was before Send. */
export function takeBack(id: string, draft: string): void {
  const message = held(id)
  if (!message) return
  runs.get(id)?.abort()
  runs.delete(id)
  refuse(id, undefined)
  write(heldStore.get().messages.filter((each) => each.id !== id))
  placeFiles(message.files, draft)
  if (!message.text) return
  const field = fields.get(draft)
  if (field) field(message.text)
  else writeDraft(draft, [readDraft(draft)?.text ?? "", message.text].filter((each) => each.trim()).join("\n\n"))
}

/** The composers open now, by draft: words taken back go into the field itself, after what's being written. */
const fields = new Map<string, (words: string) => void>()
export function takesBack(draft: string, field: (words: string) => void): () => void {
  fields.set(draft, field)
  return () => {
    if (fields.get(draft) === field) fields.delete(draft)
  }
}
