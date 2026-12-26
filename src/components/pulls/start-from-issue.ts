import { ISSUE_BODY_CHARS } from "@mako/host/contracts/thread-issues"
import type { BoardIssue } from "@mako/host/contracts/project-pulls"
import { issueDetail } from "@/lib/pull-request-mentions"
import { addContext } from "@/state/composer-context"
import { readBoardIssue } from "@/state/project-board"
import { claimOpen } from "@/state/screen-origin"
import { actions, draftStillOpen } from "@/state/session"

/** How long the new Thread's composer has to appear and take the issue's chip. */
const CHIP_WAIT_MS = 3_000

/**
 * Start a Thread from an issue: a new Thread in `folder` (the project whose repository it is), its composer holding
 * the issue's chip with its description, for the person to add what they want done and send. Sent, that first
 * message links the Thread to the issue as the one it started from, and the Thread is Done when the issue closes.
 * GitHub can take seconds to answer: the Thread opens as the press, and not at all once the person opened another.
 */
export async function startThreadFromIssue(issue: BoardIssue, folder: string): Promise<void> {
  const by = claimOpen()
  // The description goes with the chip, for the agent; GitHub not answering leaves the chip its title and link.
  const body = await readBoardIssue({ repository: issue.repository, number: issue.number }).then((detail) => detail.body, () => undefined)
  const { number, title, state, url, labels, author } = issue
  const detail = issueDetail({ number, title, state, url, labels, ...(author && { author }) }, issue.repository, body && body.length > ISSUE_BODY_CHARS ? `${body.slice(0, ISSUE_BODY_CHARS)}\n\n(The rest is on GitHub.)` : body)
  // The new Thread leaves Pull requests, as it leaves the Inbox.
  if (!(await actions.newConversationIn(by, folder))) return
  const current = draftStillOpen(folder)
  // The new Thread's composer mounts a frame or two later: offer the chip from the next frame until it's taken.
  const until = Date.now() + CHIP_WAIT_MS
  const offer = () => {
    if (!current()) return
    if (addContext({ detail, label: `#${issue.number} ${issue.title}` })) return
    if (Date.now() < until) requestAnimationFrame(offer)
  }
  requestAnimationFrame(() => requestAnimationFrame(offer))
}

/** The project folder a board row's repository belongs to: the first of `projects` that lists it. */
export function folderOfRepository(projects: readonly { folder: string; repositories: readonly string[] }[], repositoryKey: string): string | undefined {
  return projects.find((project) => project.repositories.includes(repositoryKey))?.folder
}
