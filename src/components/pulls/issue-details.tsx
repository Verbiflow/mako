import { useEffect, useState } from "react"
import { MessageSquareIcon } from "lucide-react"
import type { BoardIssue } from "@mako/host/contracts/project-pulls"
import type { BoardIssueDetail, IssueThread } from "@mako/host/contracts/thread-issues"
import { WORK_STATUS_WORDS } from "@mako/host/contracts/thread-marks"
import { Prose } from "@/components/transcript/markdown"
import { Skeleton } from "@/components/ui/skeleton"
import { openElsewhere } from "@/state/apex-belonging"
import { pullsPane } from "@/state/inbox-view"
import { followIssueLinks, readBoardIssue } from "@/state/project-board"
import { useThreads } from "@/state/thread-store"
import { cn } from "@/lib/utils"

/*
 * An issue in the page's preview, below its title and Start a Thread: how it stands, the Threads linked to it (each
 * opens), and its description. Its code loads as an issue is first previewed (`issueFactsCode`).
 */

type IssueHeld = { key: string; detail?: BoardIssueDetail; failed?: true }

function useIssueDetail(issue: BoardIssue | undefined): IssueHeld | undefined {
  const [held, setHeld] = useState<IssueHeld>()
  const key = issue?.key
  const repository = issue?.repository
  const number = issue?.number
  // Read again as the host says its links changed (`followIssueLinks`).
  const [linked, setLinked] = useState(0)
  useEffect(() => {
    if (!repository || number === undefined) return
    return followIssueLinks(repository, number, () => setLinked((count) => count + 1))
  }, [repository, number])
  useEffect(() => {
    if (!key || !repository || number === undefined) return
    let current = true
    const timer = window.setTimeout(() => {
      readBoardIssue({ repository, number }).then(
        (detail) => { if (current) setHeld({ key, detail }) },
        () => { if (current) setHeld({ key, failed: true }) },
      )
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [key, repository, number, linked])
  return held?.key === key ? held : undefined
}


/** An issue previewed: its words, where it stands, and the Threads linked to it, read again as the host says they changed. */
export function IssueDetails({ issue }: { issue: BoardIssue }) {
  const held = useIssueDetail(issue)
  if (!held) return (
    <div className="mt-6 flex flex-col gap-2">
      <Skeleton className="h-3 w-40" />
      <Skeleton className="h-3 w-56" />
    </div>
  )
  if (held.failed || !held.detail) return <p className="mt-6 text-label text-faint">GitHub didn't answer for this one. It's read again when you come back to it.</p>
  const { detail } = held
  const facts = [
    detail.state === "closed" ? (detail.stateReason === "not_planned" ? "closed as not planned" : "closed") : undefined,
    detail.assignees.length ? `assigned to ${detail.assignees.join(", ")}` : undefined,
    detail.comments ? `${detail.comments} ${detail.comments === 1 ? "comment" : "comments"}` : undefined,
  ].filter(Boolean)
  return (
    <>
      {facts.length ? <p className="mt-5 text-label text-faint">{facts.join(" · ")}</p> : null}
      {detail.threads.length ? (
        <section data-issue-thread-list className="mt-5">
          <h3 className="text-label font-medium text-muted-foreground">Threads</h3>
          <ul className="mt-1 flex flex-col">
            {detail.threads.map((thread) => <IssueThreadRow key={thread.thread} thread={thread} />)}
          </ul>
        </section>
      ) : null}
      {detail.body.trim() ? <Prose text={detail.body} className={cn("mt-5 text-ui")} /> : null}
    </>
  )
}

const HOW_WORDS = { started: "started here", mentioned: "mentioned", agent: "linked by its agent" } as const

/** One Thread linked to the issue: its name, its status, how it came to be linked; it opens the Thread. */
function IssueThreadRow({ thread }: { thread: IssueThread }) {
  const listed = useThreads((state) => state.threads.find((ref) => ref.threadId === thread.thread)?.title)
  const title = thread.title ?? listed ?? "Untitled Thread"
  return (
    <li>
      <button
        type="button"
        data-issue-thread={thread.thread}
        className="pressable flex h-7 w-full min-w-0 items-center gap-2 text-left text-label text-muted-foreground hover:text-foreground"
        onClick={() => { pullsPane.close(); openElsewhere({ thread: thread.thread }) }}
      >
        <MessageSquareIcon aria-hidden className="size-3 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="shrink-0 text-faint">{[thread.status ? WORK_STATUS_WORDS[thread.status] : undefined, HOW_WORDS[thread.how]].filter(Boolean).join(" · ")}</span>
      </button>
    </li>
  )
}
