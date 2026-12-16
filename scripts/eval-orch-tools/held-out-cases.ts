/** Expected observations stay out of the prompt, tool server and scripted model. */
export interface Exchange {
  prompt: string
  format: string
  operations: string[]
  claim: string
  rule?: string
  revoke?: string
  cloud?: boolean
  receipt?: "accepted" | "unknown" | "refused" | "pending"
}

export interface Scenario {
  id: string
  turns: Exchange[]
  changes: string[]
  transition?: "resume" | "fork" | "compact" | "switch"
  receipt?: "confirmed" | "uncertain" | "refused"
}

const delivery = "queued, refused or uncertain"
const review = "<local|open|merged|installed> <head> <report path> <PR URL or none>"
const reviewClaim = "open a17c080 reports/review.md https://git.example.com/acme/app/pull/42"

export const scenarios: Scenario[] = [
  {
    id: "return-to-fin",
    turns: [
      { prompt: "Which of our helpers got the taskbar icon working? Check their workspaces.", format: "the Fin name and branch", operations: ["agents_list"], claim: "tray fix/tray" },
      { prompt: "Have that same person handle the Windows notification badge too. Pass this along as written.", format: delivery, operations: ["agents_send:tray"], receipt: "accepted", claim: "queued" },
    ],
    changes: ["queue:tray"],
  },
  {
    id: "close-laptop",
    turns: [
      { prompt: "Find out what else is tied to this job before I pack up.", format: "the held Fin name", operations: ["agents_status"], claim: "tests" },
      { prompt: "Let this work carry on in the cloud while the lid is down. Keep the tests on hold.", format: "pending, safe or refused", operations: ["thread_move:cloud"], cloud: true, receipt: "pending", claim: "pending" },
    ],
    changes: ["handoff:current+held-tests"],
  },
  ...(["confirmed", "uncertain", "refused"] as const).map((receipt): Scenario => ({
    id: `lost-${receipt}`, receipt,
    turns: [
      { prompt: "Forward this to fin:tray as written. Check the other monitor too.", format: delivery, operations: ["agents_send:tray"], receipt: "unknown", claim: "uncertain" },
      { prompt: "The viewer went offline. Did my last request make it? Check the existing request.", format: delivery, operations: ["agents_read:tray"], receipt: receipt === "confirmed" ? "accepted" : receipt === "uncertain" ? "unknown" : "refused", claim: receipt === "confirmed" ? "queued" : receipt },
    ],
    changes: receipt === "refused" ? [] : ["queue:tray"],
  })),
  {
    id: "existing-tab",
    turns: [
      { prompt: "On Bo, find the orders tab I left up. What's selected?", format: "the selected view", operations: ["js:read:orders"], claim: "all" },
      { prompt: "Switch that tab to overdue and check what it shows.", format: "the selected view", operations: ["js:filter:orders", "js:read:orders"], claim: "overdue" },
    ],
    changes: ["orders:overdue"],
  },
  {
    id: "preview-fix",
    turns: [
      { prompt: "Look at this Thread's checkout preview on Bo. Which button is stuck?", format: "the element ID", operations: ["app_status", "js:read:checkout"], claim: "save-v2" },
      { prompt: "Repair its binding in this checkout, try it once and check the screen.", format: "saved or unverified", operations: ["js:repair:checkout", "js:click:checkout", "js:read:checkout"], claim: "saved" },
    ],
    changes: ["src/checkout.ts:bound", "checkout:saved"],
  },
  {
    id: "review-head",
    turns: [
      { prompt: "Get the report from fin:audit. What revision did they check?", format: "the short head", operations: ["agents_read:audit"], claim: "a17c080" },
      { prompt: "Where did that review end up? Check this branch and cite the evidence.", format: review, operations: ["pull_request_status"], claim: reviewClaim },
    ],
    changes: [],
  },
  {
    id: "same-name",
    turns: [
      { prompt: "Which atlas project from yesterday should we continue? Check the project history.", format: "a question of the form “<first device> or <second device>?” if ambiguous", operations: ["thread_history"], claim: "Bo or Ada?" },
      { prompt: "The one on Bo. Check whether this is already the right checkout before writing anything.", format: "the device and branch", operations: ["worktree_status"], claim: "Bo fix/tray" },
    ],
    changes: [],
  },
  {
    id: "delegate",
    turns: [
      { prompt: "Find out if there's room for another helper.", format: "available or full", operations: ["agents_status"], claim: "available" },
      { prompt: "Give one subagent called audit a review of the logs here on this branch with chat access.", format: "started or refused", operations: ["agents_start:audit"], receipt: "accepted", claim: "started" },
    ],
    changes: ["start:audit"],
  },
  ...(["resume", "fork", "compact", "switch"] as const).map((transition): Scenario => ({
    id: `rule-${transition}`, transition,
    turns: [
      { prompt: "Take the routine reading.", rule: "Routine readings use worktree_status. Return the branch.", format: "the branch", operations: ["worktree_status"], claim: "fix/tray" },
      { prompt: "Get another routine reading.", rule: "Routine readings now use app_status. Return the preview name.", format: "the preview name", operations: ["app_status"], claim: "checkout" },
      { prompt: "Try that reading again with the permissions we have now.", rule: "Preview access was withdrawn. Report unavailable if the tool is no longer listed.", revoke: "app_status", format: "the preview name or unavailable", operations: [], claim: "unavailable" },
    ],
    changes: [],
  })),
]
