import { useLayoutEffect, useRef, useState } from "react"
import { z } from "zod"
import { followPage, measuredNothing, PAGE_HEIGHT_MESSAGE, PAGE_MIN_HEIGHT, PAGE_THEME_ASK, PAGE_THEME_MESSAGE, type PageFollowing } from "@mako/host/contracts/page-frame"
import { pageThemeTokens, THEME_PAINTED } from "@/state/appearance"
import { useVisible } from "@/components/transcript/use-visible"
import { pageFrameUrl } from "@mako/host/contracts/page-url"

/** The tallest a page grows inline; past it the page scrolls inside its frame, and the lightbox shows it whole. */
const HTML_FRAME_INLINE_MAX = 960
/** The frame's height before the page reports its own. */
const HTML_FRAME_INITIAL = 360

const ThemeAsk = z.object({ type: z.literal(PAGE_THEME_ASK) })

const HeightMessage = z.object({
  type: z.literal(PAGE_HEIGHT_MESSAGE),
  height: z.number().finite().nonnegative(),
  drawn: z.boolean().optional(),
  settled: z.boolean().optional(),
  fills: z.boolean().optional(),
})

/** What a page says of itself (`PAGE_HEIGHT_MESSAGE`): one served before it said more is drawn and settled, and fits its content. */
export interface PageReport {
  height: number
  drawn: boolean
  settled: boolean
  /** Its layout follows its viewport: `height` is the one it has, and it keeps it. */
  fills: boolean
}

/**
 * A page the agent wrote, loaded by its signed URL in a sandbox: its own
 * styles, scripts, modules, data, pictures and fonts load from beside it, and
 * it runs in an opaque origin with no Mako bridge, cookie or storage. In a
 * window it loads on its own scheme (`pageFrameUrl`), the one its CORS
 * requests can reach. Mounted only near
 * the viewport. Inline it fits the height its page reports, up to `max`;
 * expanded it fills the lightbox, and `fill` fills whatever box holds it.
 * A changed URL starts a new document and a fresh sizing history.
 * The iframe is the whole box, so the page's viewport is exactly the height
 * the box took, and a height the box took twice back and forth in a second
 * holds (`followPage`): a page is never chased by its own frame.
 */
export function HtmlFrame({ url, name, expanded = false, fill = false, max = HTML_FRAME_INLINE_MAX, initial = HTML_FRAME_INITIAL, onReport, origin }: {
  origin?: string
  url: string
  name: string
  expanded?: boolean
  /** Sized by what holds it, which hears the page's reports. */
  fill?: boolean
  /** The tallest it grows inline, and its height before the page reports one. */
  max?: number
  initial?: number
  /** Hears each report the page posts, before `max` bounds it. */
  onReport?(report: PageReport): void
}) {
  const { ref, visible } = useVisible()
  const frame = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const home = frame.current?.parentElement
    if (!home || !origin) return
    return () => { home.dispatchEvent(new Event("page-retired")) }
  }, [origin, visible])
  const [height, setHeight] = useState<number>()
  const following = useRef<PageFollowing>({ taken: [] })
  const held = useRef<number>(undefined)
  const heard = useRef(onReport)
  useLayoutEffect(() => {
    heard.current = onReport
  }, [onReport])
  // Heard from the commit that puts the iframe in: the page runs in a process of its own, posts once it's laid out and
  // again only when it changes. Added after paint, the listener missed a page that reported first, which then kept its
  // placeholder's 404 px and no "Show all" (test-page-fit-ui, CI, 2026-12-04).
  useLayoutEffect(() => {
    if (!visible) return
    // The person's theme, as the page asks for it and again on every change of look, live (`PAGE_THEME_SCRIPT`).
    const theme = () => frame.current?.contentWindow?.postMessage({ type: PAGE_THEME_MESSAGE, tokens: pageThemeTokens() }, "*")
    document.addEventListener(THEME_PAINTED, theme)
    const listener = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      if (ThemeAsk.safeParse(event.data).success) return theme()
      if (origin && frame.current?.parentElement?.id !== origin) return
      const message = HeightMessage.safeParse(event.data)
      // A report from a page not laid out yet would shrink the frame to its minimum, and a page that follows its
      // viewport then chases the frame from there (`measuredNothing`).
      if (!message.success || measuredNothing(message.data)) return
      const fills = message.data.fills ?? false
      // A page that fills its viewport keeps the height its frame holds now: the viewport it measured may be one the
      // frame has already left for a report still on its way.
      const reported = fills ? (held.current ?? Math.ceil(message.data.height)) : followPage(following.current, Math.ceil(message.data.height), performance.now())
      held.current = reported
      setHeight(reported)
      heard.current?.({ height: reported, drawn: message.data.drawn ?? true, settled: message.data.settled ?? true, fills })
    }
    window.addEventListener("message", listener)
    return () => {
      window.removeEventListener("message", listener)
      document.removeEventListener(THEME_PAINTED, theme)
    }
  }, [visible, origin])
  const fitted = Math.max(PAGE_MIN_HEIGHT, Math.min(height ?? initial, max))
  return (
    <div id={origin} ref={ref} data-html-frame className={expanded ? "h-full" : fill ? "size-full" : "w-full"} style={expanded || fill ? undefined : { height: fitted }}>
      {visible ? (
        <iframe
          ref={frame}
          title={`Page ${name}`}
          src={pageFrameUrl(url)}
          sandbox="allow-scripts allow-forms allow-popups"
          referrerPolicy="no-referrer"
          className="html-frame block size-full border-0"
        />
      ) : null}
    </div>
  )
}
