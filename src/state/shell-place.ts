import { CLOUD_FOLDER_WHERE } from "@mako/host/contracts/listed-conversations"
import type { AcpConversation } from "@/state/acp-state"

/**
 * Where a conversation's shells run, as its Terminal panel opens them: its folder on this Mac, or on its cloud
 * machine (named by the conversation, as `TerminalCreateOptions.conversation`). Undefined where this window opens no
 * shell for it: a Thread on another of the person's devices (no device opens a shell on a Mac through the account), or
 * one read from its copy while its device is off.
 */
export function shellPlace(conversation: AcpConversation | undefined): { cwd: string; conversation?: string } | undefined {
  if (!conversation?.cwd || conversation.copy) return undefined
  if (conversation.elsewhere === undefined) return { cwd: conversation.cwd }
  return conversation.elsewhere === CLOUD_FOLDER_WHERE ? { cwd: conversation.cwd, conversation: conversation.key } : undefined
}
