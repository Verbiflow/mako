/** The log and retry file need a stable reason without paths or Git output. */
export const worktreeHolds = {
  dependency: "Another Thread needs this checkout as its project. Keep it until that Thread no longer depends on it.",
  "ignored-entry": "The checkpoint would omit ignored files. The checkout stays local.",
  verification: "The repository changed or couldn't be checked. Its checkout stays local.",
  "checkout-guard": "The Thread resumed or its checkout is open. Its files were kept.",
}

export class WorktreeHold extends Error {
  readonly reason: keyof typeof worktreeHolds

  constructor(reason: keyof typeof worktreeHolds) {
    super(worktreeHolds[reason])
    this.reason = reason
  }
}
