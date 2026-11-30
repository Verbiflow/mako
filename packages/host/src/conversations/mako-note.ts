import { hostWarn } from "../base/host-log.js"
import type { RoutedThread } from "../contracts/native-routing.js"
import type { InstructionBlock } from "../contracts/mako-layer.js"
import { primerBlocks, serverBlock, serverTailBlock, UNCHECKED_CALLS } from "../contracts/primer.js"
import type { ThreadEnvironment } from "../contracts/thread-environments.js"
import { CLOUD_MACHINE_INSTRUCTIONS, threadEnvironmentInstructions } from "../workspaces/index.js"
import type { ControlInstructions } from "./control-cadence.js"

/** Where Mako's note reads what it says for a conversation. */
export interface MakoNoteSources {
  cloudMachine: boolean
  /** The values the conversation's process started with. */
  launchedWith(conversationId: string): ThreadEnvironment | undefined
  /** The Local Control line of the binding's control session. */
  controlLine(bindingId: string): string | undefined
  /** Whether the conversation's harness takes Mako's blocks in a slot of its own (`makoInstructions`); undefined before it has one. */
  ownSlot(conversationId: string): boolean | undefined
  /** Whether the conversation's harness never shows the model the `mako` server's instructions (`LayerCapabilities.serverInstructions`). */
  serverUnread?(conversationId: string): boolean
  /** How many characters of the `mako` server's instructions the conversation's harness shows, where it cuts them (Grok). */
  serverCut?(conversationId: string): number | undefined
  /** Whether Mako can't answer the conversation's harness's calls as they're made (`LayerCapabilities.interception`). */
  unchecked?(conversationId: string): boolean
  notices(conversationId: string, signal: AbortSignal): string[] | Promise<string[]>
}

/** Notice bookkeeping must not fail a prompt or hold it on stalled storage. */
async function promptNotices(sources: MakoNoteSources, conversationId: string): Promise<string[]> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error("Notice preparation timed out"))
      }, 2_000)
    })
    return await Promise.race([Promise.resolve().then(() => sources.notices(conversationId, controller.signal)), timeout])
  } catch {
    hostWarn("mako-note", "couldn't prepare notices in time; sending the prompt without them", { conversation: conversationId })
    return []
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/**
 * The lines of Mako's note ahead of a prompt (`Dependencies.controlInstructions`).
 * A harness without a slot of its own hears the primer's blocks here, each a
 * standing line under its block's id, so they go on the note's cadence
 * (`standingLines`): whole to a process that hasn't heard them, then as they change.
 * One that never shows the model the `mako` server's instructions hears them
 * here too, as the `server` block.
 */
export function makoNote(sources: MakoNoteSources) {
  return async (bindingId: string, conversationId: string, thread: Pick<RoutedThread, "role">): Promise<ControlInstructions> => {
    const notices = await promptNotices(sources, conversationId)
    const launched = sources.launchedWith(conversationId)
    const blocks = sources.ownSlot(conversationId) === false
      ? [...primerBlocks({ role: thread.role, noRecipe: launched?.recipe?.kind === "none", computer: true }), ...serverLines(sources, conversationId), ...sources.unchecked?.(conversationId) ? [{ id: "unchecked" as const, text: UNCHECKED_CALLS }] : []]
      : []
    return {
      standing: {
        machine: sources.cloudMachine ? CLOUD_MACHINE_INSTRUCTIONS : undefined,
        control: sources.controlLine(bindingId),
        environment: launched && threadEnvironmentInstructions(launched, sources.cloudMachine ? "cloud" : "local"),
        ...Object.fromEntries(blocks.map((block) => [block.id, block.text])),
      },
      notices,
    }
  }
}

/** The `mako` server's instructions the harness won't show the model itself: all of them, the lines past its cut, or none. */
function serverLines(sources: MakoNoteSources, conversationId: string): InstructionBlock[] {
  if (sources.serverUnread?.(conversationId)) return [serverBlock()]
  const cut = sources.serverCut?.(conversationId)
  const tail = cut === undefined ? undefined : serverTailBlock(cut)
  return tail ? [tail] : []
}
