import { useCallback, useEffect, useState } from "react"
import type { CommitAuthor, GitHubAuthorship } from "@mako/host/contracts/github-authorship"
import { MAKO_GITHUB_APP } from "@mako/host/contracts/github-person"
import { getMako } from "@/lib/bridge"

/**
 * Who cloud Threads' commits and pull requests are authored as, as Settings reads and changes it: the account's, the
 * same on the desktop (through its host) and in a browser (through the gateway). `read` is null from a cloud that doesn't
 * keep it yet.
 */
export interface GitHubAuthorships {
  read(): Promise<GitHubAuthorship | null>
  save(as: CommitAuthor): Promise<GitHubAuthorship>
}

/** The desktop's: through this Mac's host, signed in to the account. */
export const desktopGitHubAuthorships: GitHubAuthorships = {
  read: () => getMako().githubAuthorship(),
  save: (as) => getMako().githubAuthorshipSave(as),
}

/** Words under each choice, as every device says them; `hasToken` is undefined until the token's state is known. */
export function authorshipWords(as: CommitAuthor, hasToken: boolean | undefined): string {
  if (as === "mako") return "Commits name Mako's bot, with you as co-author."
  return hasToken ? "Commits name you, and pull requests open with your GitHub token." : "Commits name you."
}

/** What a saved token does under `As Mako`, on the row that keeps it. */
export const TOKEN_KEPT_WORDS = "Your token is kept, but not used while commits and pull requests are as Mako."

/** The line under `As you` while no token is saved, pointing at "Open pull requests as me". */
export const FALLBACK_WORDS = `Pull requests are opened by ${MAKO_GITHUB_APP} until you add a token in Open pull requests as me.`

/** Where the cloud doesn't keep the setting yet: a release's gap, nothing the person did or can fix. */
export const AUTHORSHIP_UNAVAILABLE = "This choice isn't on Mako Cloud yet. It will appear here after Mako Cloud's next update, and there's nothing you need to do."
/** Every other failure to read it. */
export const AUTHORSHIP_UNREAD = "Mako couldn't read this from Mako Cloud. Check your connection, then try again."
/** A save with no answer: it may have landed, so this promises only what was read back after it. */
export const AUTHORSHIP_UNCONFIRMED = "Mako couldn't confirm that choice, so this shows what Mako Cloud has now. Check your connection, then choose again if you need to."

export type GitHubAuthorshipPhase =
  | { kind: "loading" }
  | { kind: "ready"; authorship: GitHubAuthorship }
  | { kind: "unavailable" }
  | { kind: "failed" }

/** Whether there's a choice to show: while it's read, or read. */
export const authorshipChoosable = (phase: GitHubAuthorshipPhase) => phase.kind === "ready" || phase.kind === "loading"

/** The line under "Commits and pull requests": who they name once read, else why there's no choice; undefined while read. */
export function authorshipLine(phase: GitHubAuthorshipPhase, hasToken: boolean | undefined): string | undefined {
  if (phase.kind === "ready") return authorshipWords(phase.authorship.as, hasToken)
  if (phase.kind === "unavailable") return AUTHORSHIP_UNAVAILABLE
  if (phase.kind === "failed") return AUTHORSHIP_UNREAD
  return undefined
}

/** Whether `FALLBACK_WORDS` and its Add token show: As you, no token saved, and its form not already open. */
export function fallbackOffered(phase: GitHubAuthorshipPhase, hasToken: boolean | undefined, asking: boolean): boolean {
  return phase.kind === "ready" && phase.authorship.as === "you" && hasToken === false && !asking
}

/** What "Open pull requests as me" says under it on the desktop's and a laptop browser's Settings. */
export function pullRequestsAsMeWords(as: CommitAuthor | undefined, hasToken: boolean): string {
  if (as === "mako") return hasToken ? TOKEN_KEPT_WORDS : "Used once commits and pull requests are as you."
  return hasToken ? "Cloud Threads push, open and merge with your GitHub token, so GitHub shows you as the author." : "Use your own GitHub token, so GitHub shows you as the author instead of the app."
}

/** The same row's detail on a phone's Settings. */
export function touchPullRequestsWords(as: CommitAuthor | undefined, hasToken: boolean): string {
  if (!hasToken) return "From cloud Threads"
  return as === "mako" ? TOKEN_KEPT_WORDS : "GitHub shows you as the author"
}

/** One step of a choice: the phase it shows, and what it says of the save. */
export type AuthorshipStep = { phase: GitHubAuthorshipPhase; error?: string }

/**
 * Choosing `as` over `current`, each step as it's shown: the choice at once, then what the save answers. A save with no
 * answer may still have landed, so it's read back rather than undone, saying it's unconfirmed; if the read fails too,
 * nothing is said of who commits name, and no unconfirmed word either.
 */
export async function chooseAuthorship(authorships: GitHubAuthorships, current: GitHubAuthorship, as: CommitAuthor, step: (next: AuthorshipStep) => void): Promise<void> {
  if (current.as === as) return
  step({ phase: { kind: "ready", authorship: { ...current, as } } })
  try {
    step({ phase: { kind: "ready", authorship: await authorships.save(as) } })
  } catch {
    step({ phase: { kind: "loading" }, error: AUTHORSHIP_UNCONFIRMED })
    try {
      const now = await authorships.read()
      step({ phase: now ? { kind: "ready", authorship: now } : { kind: "unavailable" }, error: AUTHORSHIP_UNCONFIRMED })
    } catch {
      step({ phase: { kind: "failed" } })
    }
  }
}

/** What a read of the setting shows: null from a cloud that doesn't keep it yet, any failure as unread. */
export function readAuthorship(authorships: GitHubAuthorships): Promise<GitHubAuthorshipPhase> {
  return authorships.read().then((authorship): GitHubAuthorshipPhase => (authorship ? { kind: "ready", authorship } : { kind: "unavailable" }), (): GitHubAuthorshipPhase => ({ kind: "failed" }))
}

/**
 * The setting as the account has it, and choosing it (`chooseAuthorship`): a choice shows at once, and a save with no
 * answer is read back rather than undone.
 */
export function useGitHubAuthorship(authorships: GitHubAuthorships) {
  const [phase, setPhase] = useState<GitHubAuthorshipPhase>({ kind: "loading" })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const settle = useCallback((live: () => boolean = () => true) => {
    void readAuthorship(authorships).then((next) => live() && setPhase(next))
  }, [authorships])
  useEffect(() => {
    let live = true
    settle(() => live)
    return () => {
      live = false
    }
  }, [settle])
  const read = useCallback(() => {
    setPhase({ kind: "loading" })
    settle()
  }, [settle])
  const choose = useCallback(async (as: CommitAuthor): Promise<void> => {
    if (phase.kind !== "ready" || phase.authorship.as === as) return
    setSaving(true)
    setError(undefined)
    try {
      await chooseAuthorship(authorships, phase.authorship, as, (next) => {
        setPhase(next.phase)
        setError(next.error)
      })
    } finally {
      setSaving(false)
    }
  }, [authorships, phase])
  return { phase, saving, error, choose, read }
}
