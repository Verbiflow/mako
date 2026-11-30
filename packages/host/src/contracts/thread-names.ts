/**
 * The one rule for what a Thread is called, on every device: its own name, whoever gave it (the person, Mako as it
 * started the Thread, Mako's generated title, or for a Fin the name its Apex started it under, which the Thread store
 * reads as its name); else its first Session's own title (its harness's name for it, or
 * the start of the person's first message there, as the catalog and the journal read it); else its agent's name and
 * "session". Never blank, and never a word one screen makes up and another doesn't ("Untitled session", "New thread").
 *
 * The owner says it: each row of the account's list carries its Thread's name worked out here (`threadTitle`,
 * `withThreadNames`), so a phone, a browser and another Mac show the words this Mac's rail does. A list from a host
 * before it, whose rows carry only a name the person or Mako gave, is named by the same rule where it's read.
 */

/** A Session as the rule reads it: its own title, its harness, and where it stands among its Thread's Sessions. */
export interface NamedSession {
  title?: string | undefined
  harness: string
  /** Its place among its Thread's Sessions as the owner's store keeps them, 0 the first (`ReportedSession.order`). */
  order?: number | undefined
  /** When it started, ms: what ranks Sessions no store placed. */
  createdAt: number
}

/** The Session a Thread is named after: the first its owner's store placed in it, else the one that started first. */
export function leadSession<T extends Pick<NamedSession, "order" | "createdAt">>(sessions: readonly T[]): T | undefined {
  let lead: T | undefined
  for (const session of sessions) {
    if (!lead) lead = session
    else if ((session.order ?? Infinity) < (lead.order ?? Infinity)) lead = session
    else if ((session.order ?? Infinity) === (lead.order ?? Infinity) && session.createdAt < lead.createdAt) lead = session
  }
  return lead
}

/** What a Thread nobody named, whose first Session has no title either, is called: "Claude Code session". */
export function unnamedThreadTitle(harnessLabel: string): string {
  return `${harnessLabel.trim() || "Agent"} session`
}

/** The most of a name a row carries, as the account's list holds it. */
export const THREAD_NAME_CHARS = 200

const cut = (text: string) => (text.length > THREAD_NAME_CHARS ? `${text.slice(0, THREAD_NAME_CHARS - 1)}…` : text)

/**
 * A Thread's name: `stored` (its own, whoever gave it), else `lead`'s own title, else its agent's name and "session".
 * `label` names a harness as the person reads it.
 */
export function threadName(stored: string | undefined, lead: Pick<NamedSession, "title" | "harness"> | undefined, label: (harness: string) => string): string {
  const own = stored?.replace(/\s+/g, " ").trim()
  if (own) return cut(own)
  const titled = lead?.title?.replace(/\s+/g, " ").trim()
  if (titled) return cut(titled)
  return unnamedThreadTitle(lead ? label(lead.harness) : "Agent")
}
