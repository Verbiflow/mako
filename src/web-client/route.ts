import { createContext, useCallback, useEffect, useState } from "react"
import { z } from "zod"
import { heardPop } from "./back"

/**
 * Where the person is in the web app: the list, a Thread (and which of its Sessions), Settings (or its Usage, a screen
 * of its own under a finger and the Usage section at a desk), the Inbox, or a new Thread over one.
 */
export type WebRoute = ScreenRoute | { kind: "new"; over?: ScreenRoute }
export type ScreenRoute = { kind: "list" } | { kind: "thread"; thread: string; session?: string; fins?: string[] } | { kind: "settings"; section?: "usage" } | { kind: "inbox" } | { kind: "project"; anchor: string } | { kind: "setup"; project: string }

/** What a new Thread's sheet was opened over, kept in the history entry: a reload opens it over the list. */
const OverSchema = z.object({ over: z.discriminatedUnion("kind", [z.object({ kind: z.literal("list") }), z.object({ kind: z.literal("thread"), thread: z.string(), session: z.string().optional(), fins: z.array(z.string()).optional() }), z.object({ kind: z.literal("settings"), section: z.literal("usage").optional() }), z.object({ kind: z.literal("inbox") }), z.object({ kind: z.literal("project"), anchor: z.string() }), z.object({ kind: z.literal("setup"), project: z.string() })]) })
/** How many of the app's own steps lie behind a history entry: Back goes back only while there's one. */
const DepthSchema = z.object({ depth: z.number().int().nonnegative() })

/** Only a visit ID goes in history. The transcript keeps its reading position in this page's memory. */
export const PhoneVisitContext = createContext<string | null>(null)
const VisitSchema = z.object({ visit: z.string() })

function visitNow(): string {
  return VisitSchema.safeParse(history.state).data?.visit ?? "initial"
}

/** The app's own steps behind the entry the page is on: 0 when it was opened here (a link, a notification, a reload). */
function depthNow(): number {
  return DepthSchema.safeParse("history" in globalThis ? history.state : undefined).data?.depth ?? 0
}

/** The route a path names under `base` (`/` at the root of the app's own host); anything else is the list. */
export function parseRoute(pathname: string, search: string, base: string): WebRoute {
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : ""
  const [first, second] = rest.split("/").filter(Boolean).map(decodeURIComponent)
  if (first === "t" && second) {
    const params = new URLSearchParams(search)
    const session = params.get("s")
    const fins = params.getAll("fin")
    return { kind: "thread", thread: second, ...(session && { session }), ...(fins.length && { fins }) }
  }
  if (first === "new") {
    const over = OverSchema.safeParse("history" in globalThis ? history.state : undefined).data?.over
    return over ? { kind: "new", over } : { kind: "new" }
  }
  if (first === "settings") return second === "usage" ? { kind: "settings", section: "usage" } : { kind: "settings" }
  if (first === "inbox") return { kind: "inbox" }
  if (first === "project" && second) return { kind: "project", anchor: second }
  if (first === "setup" && second) return { kind: "setup", project: second }
  return { kind: "list" }
}

export function routeHref(route: WebRoute, base: string): string {
  switch (route.kind) {
    case "list":
      return base
    case "thread": {
      const query = new URLSearchParams()
      if (route.session) query.set("s", route.session)
      for (const fin of route.fins ?? []) query.append("fin", fin)
      return `${base}t/${encodeURIComponent(route.thread)}${query.size ? "?" + query.toString() : ""}`
    }
    case "new":
      return `${base}new`
    case "settings":
      return route.section ? `${base}settings/${route.section}` : `${base}settings`
    case "inbox":
      return `${base}inbox`
    case "project":
      return `${base}project/${encodeURIComponent(route.anchor)}`
    case "setup":
      return `${base}setup/${encodeURIComponent(route.project)}`
  }
}

/** The route, kept in the address so Back, a reload and a notification's link all land where they should. */
export function useRoute(base: string): [WebRoute, (route: WebRoute, how?: { replace?: boolean }) => void, () => void, string] {
  const [visit, setVisit] = useState(visitNow)
  const [route, setRoute] = useState(() => parseRoute(location.pathname, location.search, base))
  useEffect(() => {
    const popped = (event: PopStateEvent) => {
      heardPop(event)
      setVisit(visitNow())
      setRoute(parseRoute(location.pathname, location.search, base))
    }
    window.addEventListener("popstate", popped)
    return () => window.removeEventListener("popstate", popped)
  }, [base])
  const navigate = useCallback(
    (next: WebRoute, how: { replace?: boolean } = {}) => {
      const href = routeHref(next, base)
      const depth = how.replace ? depthNow() : depthNow() + 1
      // A sheet and a Session change stay in this visit. Pushing even the same link starts a fresh one.
      const entry = how.replace || next.kind === "new" ? visitNow() : crypto.randomUUID()
      const state = { depth, visit: entry, ...(next.kind === "new" && next.over && { over: next.over }) }
      if (how.replace) history.replaceState(state, "", href)
      else history.pushState(state, "", href)
      setVisit(entry)
      setRoute(next)
    },
    [base]
  )
  // Back within the app: the entry before, while the app put one there; else the list, in place, never out of the app
  // (a Thread opened from a notification or a link has nothing of the app's behind it).
  const back = useCallback(() => (depthNow() > 0 ? history.back() : navigate({ kind: "list" }, { replace: true })), [navigate])
  return [route, navigate, back, visit]
}

/**
 * Goes to a route from a piece the app's own navigation doesn't reach (an Apex's line naming another Thread): pushed
 * as the app pushes one, and heard by `useRoute` as a step through the history is.
 */
export function goTo(next: WebRoute, base: string): void {
  history.pushState({ depth: depthNow() + 1, visit: crypto.randomUUID() }, "", routeHref(next, base))
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }))
}

/**
 * Which of the web app's three forms this browser gets, by its input as much as its size:
 * - `desk`: a laptop's or a desktop's browser, a fine pointer that hovers and a window of 768px or more. It is the
 *   desktop app: its rail, its transcript and composer, its palette and keys.
 * - `tablet`: an iPad either way up, or a wide touch screen with room for a rail: two panes, a finger's targets, nothing on hover.
 * - `phone`: one screen at a time, New in thumb's reach at the bottom.
 */
export type WebForm = "desk" | "tablet" | "phone"

const WIDE_QUERY = "(min-width: 768px)"
const DESK_QUERY = "(min-width: 768px) and (pointer: fine) and (hover: hover)"
const TOUCH_QUERY = "(pointer: coarse)"

function formNow(): WebForm {
  if (matchMedia(DESK_QUERY).matches) return "desk"
  if (!matchMedia(WIDE_QUERY).matches) return "phone"
  // A landscape phone can be wide enough for the rail. Switching shells would
  // unmount the Thread and any open gallery. Use the screen's short side so
  // a tablet's keyboard shrinking the viewport can't turn it into a phone.
  const shortSide = Math.min(screen.width, screen.height)
  return matchMedia(TOUCH_QUERY).matches && shortSide > 0 && shortSide < 600 ? "phone" : "tablet"
}

export function useForm(): WebForm {
  const [form, setForm] = useState(formNow)
  useEffect(() => {
    const queries = [matchMedia(DESK_QUERY), matchMedia(WIDE_QUERY), matchMedia(TOUCH_QUERY)]
    const changed = () => setForm(formNow())
    window.addEventListener("resize", changed)
    for (const query of queries) query.addEventListener("change", changed)
    return () => {
      window.removeEventListener("resize", changed)
      for (const query of queries) query.removeEventListener("change", changed)
    }
  }, [])
  return form
}

/** Whether the list and what's open are side by side: the desk's and a tablet's two panes. */
export function useWide(): boolean {
  return useForm() !== "phone"
}
