import { useEffect } from "react"
import { ChevronLeftIcon, CircleStopIcon, XIcon } from "lucide-react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { Action } from "@/components/ui/kit"
import { childStateOf } from "@mako/host/contracts/children"
import { FinMark } from "@/components/stage/child-tabs"
import { StillMark } from "@/components/transcript/message-avatar"
import { PlaceMark } from "@/components/ui/place-mark"
import { runPlace } from "@mako/host/contracts/account-devices"
import { CLOUD_WHERE } from "@/state/cloud-moves"
import { acp, acpStore, activeAcp, useAcp } from "@/state/acp"
import { actionableFins, finActionOwner, useRailAcp } from "@/state/acp-state"
import { followCheckouts, useCheckoutHead } from "@/state/checkout-heads"
import { FIN_WORD, STARTED_IT } from "@mako/host/contracts/agents"
import { backToApex, childConversation, threadChildren, unaddress, useAddressee, useApexView, useThreadChildren, type FinInApex } from "@/state/apex-fins"
import { useOnScreen } from "@/state/thread-sessions"
import { localWords } from "@mako/protocol/computer-words"

/** The Fin open in place on screen, with its entry in its Apex's roster: nothing while anything else is shown. */
function useFinInApex(): { open: FinInApex; agent: NativeAgent | undefined } | null {
  const here = useOnScreen().thread
  const open = useApexView((state) => (state.open && state.open.child === here ? state.open : null))
  const agent = useAcp((state) => (open ? threadChildren(state, open.apex).find((entry) => entry.child?.thread === open.child) : undefined))
  return open ? { open, agent } : null
}

/**
 * Over a Fin opened in its Apex's Thread: back to the Apex, then the Fin's
 * harness, name, where it runs and its branch, and Stop while it works.
 */
export function ChildBreadcrumb() {
  const shown = useFinInApex()
  const child = shown?.open.child
  const owner = useRailAcp(state => finActionOwner(state, shown?.open.apex))
  const cwd = useAcp(state => {
    const live = child ? childConversation(state, child) : undefined
    return live?.elsewhere === undefined ? live?.cwd : undefined
  })
  const elsewhere = useAcp((state) => (child ? childConversation(state, child)?.elsewhere : undefined))
  const elsewhereKind = useAcp((state) => (child ? childConversation(state, child)?.elsewhereKind : undefined))
  useEffect(() => {
    if (cwd) followCheckouts([cwd])
  }, [cwd])
  const head = useCheckoutHead(cwd)
  if (!shown) return null
  const { open, agent } = shown
  const branch = head && head.kind !== "detached" ? head.name : undefined
  const working = owner && agent?.stoppable === true
  const stop = () => {
    if (owner && agent && actionableFins(acpStore.get(), owner)?.includes(agent)) void acp.stopAgent(owner, agent)
  }
  return (
    <nav aria-label="Thread" data-child-breadcrumb className="flex h-9 shrink-0 items-center gap-2 px-3 text-label whitespace-nowrap text-faint">
      <button
        type="button"
        onClick={backToApex}
        title={`Back to ${open.apexTitle}`}
        className="pressable flex h-6 shrink-0 items-center gap-1 pr-1.5 pl-0.5 text-muted-foreground hover:bg-fill-hover hover:text-foreground"
      >
        <ChevronLeftIcon className="size-3.5" />
        {open.apexTitle}
      </button>
      <span aria-hidden className="shrink-0 text-faint/70">/</span>
      {agent ? <FinMark agent={agent} state={childStateOf(agent)} read size={16} /> : null}
      <span className="min-w-0 truncate text-ui font-medium text-foreground">{agent?.title ?? FIN_WORD}</span>
      <span className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden pl-1">
        {elsewhere ? <PlaceMark place={runPlace(elsewhere === CLOUD_WHERE, elsewhereKind)} /> : null}
        <span className="truncate">{elsewhere ? capitalized(elsewhere) : localWords("This Mac")}</span>
        {branch ? <span className="truncate font-mono text-label">· {branch}</span> : null}
      </span>
      {working ? (
        <Action key={agent?.child?.stopId} size="xs" className="ml-auto shrink-0" onClick={stop}>
          <CircleStopIcon />
          Stop
        </Action>
      ) : null}
    </nav>
  )
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Over the composer in an Apex's Thread: who a message goes to. On the Apex,
 * the Apex, which passes it on, or the Fin `@` or a routing line's Reply
 * chose, straight, with no turn of the Apex's; in a Fin open in place, that
 * Fin directly. Either way the Apex is told of it in its next note.
 */
export function ChildComposerNote() {
  const shown = useFinInApex()
  const here = useOnScreen().thread
  const fins = useThreadChildren(shown ? undefined : here)
  const conversation = useAcp((state) => (shown ? undefined : activeAcp(state)?.key))
  const addressee = useAddressee((state) => (conversation ? state.to[conversation] : undefined))
  const apexTitle = useAcp((state) => (conversation ? state.conversations[conversation]?.title : undefined))
  if (shown) return null
  if (!fins.length) return null
  if (addressee && conversation)
    return (
      <div data-child-note="direct" data-addressee={addressee.name} className="flex min-w-0 items-center gap-1.5 px-4 pt-2.5 text-label text-faint">
        <span title={`Straight to ${addressee.title}, with no turn of ${apexTitle ?? STARTED_IT}; it sees what you said`} className="flex h-6 min-w-0 shrink items-center gap-1.5 bg-fill-hover pr-0.5 pl-2 text-ui text-foreground">
          <StillMark harness={addressee.provider} size={16} cut="var(--fill-hover)" />
          <span className="min-w-0 truncate">Note to {addressee.title}</span>
          <button
            type="button"
            aria-label={`Write to ${apexTitle ?? STARTED_IT} instead`}
            title={`Write to ${apexTitle ?? STARTED_IT} instead`}
            onClick={() => unaddress(conversation)}
            className="pressable flex size-5 shrink-0 items-center justify-center text-faint hover:text-foreground"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      </div>
    )
  return null
}
