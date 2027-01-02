import { PhoneVisitContext, useRoute } from "@/web-client/route"
import { useState } from "react"
import { InboxScreen } from "@/web-client/inbox-screen"
import { ThreadList } from "@/web-client/list"
import { ThreadScreen } from "@/web-client/thread"

/** The phone as `phone-apex-check.tsx` shows it: the list, the Inbox its chip opens, and the Thread a row opens, back returning to the list. */
export function PhoneApexScreen({ opened, inbox = false }: { opened?: string; inbox?: boolean }) {
  const [open, setOpen] = useState<string | undefined>(opened ?? (inbox ? "inbox" : undefined))
  const [route, , back, visit] = useRoute("/")
  const fin = route.kind === "thread" && route.thread === open && route.fins?.length ? route : undefined
  return (
    <div data-form="phone" className="web-app flex h-dvh flex-col bg-surface text-foreground">
      {open === "inbox" ? (
        <InboxScreen onBack={() => setOpen(undefined)} onOpen={(thread) => setOpen(thread.id)} />
      ) : open ? (
        <PhoneVisitContext value={visit}>
          <ThreadScreen threadId={open} sessionId={fin?.session} fins={fin?.fins} onBack={fin ? back : () => setOpen(undefined)} onSession={() => undefined} onOpenThread={setOpen} wide={false} />
        </PhoneVisitContext>
      ) : (
        <ThreadList onOpen={(thread) => setOpen(thread.id)} onNew={() => undefined} onSettings={() => undefined} onInbox={() => setOpen("inbox")} wide={false} />
      )}
    </div>
  )
}
