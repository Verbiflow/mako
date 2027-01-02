import { InstructionTiming } from "./send-timing.js"
import { ToolDelivery } from "../harnesses/index.js"
import { hostWarn } from "../base/host-log.js"
import type { RoutedThread } from "../contracts/native-routing.js"
import type { InstructionBlock, LayerCapabilities } from "../contracts/mako-layer.js"
import { carriedBlocks, primerBlocks } from "../contracts/primer.js"
import type { ThreadEnvironment } from "../contracts/thread-environments.js"
import { CLOUD_MACHINE_INSTRUCTIONS, threadEnvironmentInstructions } from "../workspaces/index.js"
import type { ControlInstructions } from "./control-cadence.js"

/** Where Mako's note reads what it says for a conversation. */
interface MakoNoteSources {
  cloudMachine: boolean
  delivery?(bindingId: string): ToolDelivery | undefined
  /** The values the conversation's process started with. */
  launchedWith(conversationId: string): ThreadEnvironment | undefined
  /** The Local Control line of the binding's control session. */
  controlLine(bindingId: string): string | undefined
  /** The conversation chooses the driver. Its current binding says whether this launch took the blocks. */
  ownSlot(conversationId: string, bindingId: string): boolean | undefined
  /** How the conversation's harness takes the Mako layer (`ProviderLiveDriver.layer`): what of its reach Mako's words carry (`carriedBlocks`). */
  layer?(conversationId: string): LayerCapabilities | undefined
  /** The project's instruction files the conversation's harness doesn't load itself, as Mako's `project-files` block (`instructionReach`). */
  projectFiles?(conversationId: string, bindingId: string): Promise<InstructionBlock | undefined>
  /** The skills the conversation reaches that its harness doesn't load itself, as Mako's `skills` block (`skillsBlock`). */
  skills?(conversationId: string): Promise<InstructionBlock | undefined>
  projectNotice?(conversation: string): Promise<ControlInstructions["projectNotice"]> | undefined
  notices(conversationId: string, signal: AbortSignal): string[] | Promise<string[]>
}

/** Notice bookkeeping must not fail a prompt or hold it on stalled storage. */
async function promptNotices(sources: MakoNoteSources, conversationId: string, timing: InstructionTiming): Promise<Pick<ControlInstructions, "notices" | "projectNotice">> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timing.timeout()
        controller.abort()
        reject(new Error("Notice preparation timed out"))
      }, 2_000)
    })
    // An offline peer must not discard unrelated notices whose receipts already advanced.
    const [notices, projectNotice] = await Promise.all([
      timing.watch("notices", () => Promise.race([sources.notices(conversationId, controller.signal), timeout])),
      timing.watch("projectMail", () => Promise.race([sources.projectNotice?.(conversationId), timeout])).catch(() => undefined),
    ])
    return { notices, ...projectNotice && { projectNotice } }
  } catch {
    hostWarn("mako-note", "couldn't prepare notices in time; sending the prompt without them", { conversation: conversationId })
    return { notices: [] }
  } finally {
    timing.finish("noticeGroup")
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
 * here too, as the `server` block, and the project's instruction files it
 * doesn't load itself as the `project-files` block. Every harness hears the
 * skills it doesn't load itself as the `skills` block, a standing line on the
 * same cadence, so a skill made mid-session is said at the next message.
 */
export function makoNote(sources: MakoNoteSources) {
  return async (bindingId: string, conversationId: string, thread: Pick<RoutedThread, "role">, timing = new InstructionTiming()): Promise<ControlInstructions> => {
    const notices = await promptNotices(sources, conversationId, timing)
    const launched = sources.launchedWith(conversationId)
    const delivery = sources.delivery && (sources.delivery(bindingId) ?? new ToolDelivery(undefined))
    const carried = delivery?.reach ?? sources.layer?.(conversationId)
    const ownSlot = sources.ownSlot(conversationId, bindingId)
    // A turn-level developer channel verifies its own transcript and controls its own cadence. A launch append or
    // file can be older than the current rules, even when the provider accepted new configuration on resume.
    const slot = ownSlot && carried?.instructions.kind === "native" ? carried.instructions : undefined
    const perTurn = slot?.via === "developer-context"
    const include = slot !== undefined || ownSlot === false
    let projectFiles: InstructionBlock | undefined
    let skills: InstructionBlock | undefined
    try {
      [projectFiles, skills] = await Promise.all([
        include && sources.projectFiles ? timing.watch("projectFiles", () => sources.projectFiles!(conversationId, bindingId)) : undefined,
        sources.skills ? timing.watch("skills", () => sources.skills!(conversationId)) : undefined,
      ])
    } finally {
      timing.finish("instructionSources")
    }
    const mako = !delivery || delivery.thread === "offered"
    const computer = !delivery || delivery.computer === "offered"
    const control = computer ? sources.controlLine(bindingId) : undefined
    const blocks = [
      ...include && mako ? [
        ...primerBlocks({ role: thread.role, noRecipe: launched?.recipe?.kind === "none" && !launched.recipe.unapproved, computer }),
        ...carried ? carriedBlocks(carried, computer) : [],
      ] : [],
      ...projectFiles ? [projectFiles] : [],
    ]
    return {
      opening: slot && !perTurn ? delivery?.takeOpening() : undefined,
      ...perTurn && { turnInstructions: blocks },
      standing: {
        machine: sources.cloudMachine ? CLOUD_MACHINE_INSTRUCTIONS : undefined,
        delivery: delivery?.note(),
        control: control ?? (!mako && computer ? "For browser and device work use the js tool on mako-computer." : undefined),
        environment: launched && threadEnvironmentInstructions(launched, sources.cloudMachine ? "cloud" : "local"),
        ...!perTurn && Object.fromEntries(blocks.map((block) => [block.id, block.text])),
        skills: mako ? skills?.text : undefined,
      },
      ...notices,
    }
  }
}
