import { mediaTypeForPath } from "@/lib/media-types"
import { z } from "zod"
import { TranscriptAttachments } from "./attachment-collection"
import { embeddedCheck, keptEmbed, markdownMedia } from "@/lib/transcript-media"
import { mediaKind } from "@mako/sessions/turn-media"
import { useMediaAnswers } from "@/state/turn-media"
import { useTranscriptSource } from "./source-context"
import { markdownFileTarget } from "@/lib/file-citations"
import type { AttachmentContent } from "@mako/sessions"
import { FilePreviewCollection } from "./attachment-collection"
import { inlineFileSpellings, type InlineFileSpelling } from "@/lib/inline-file-links"
import { useContext, useEffect, useRef, type ComponentProps, type ReactNode } from "react"
import { useVisible } from "./use-visible"
import type { ExtraProps } from "react-markdown"
import { useResolvedPreviews } from "./use-resolved-previews"
import { AnswerMediaContext, ProseStreamingContext } from "./prose-layout-context"

/**
 * Previews of the files a paragraph links, only for files the host found,
 * at their paths now. A paragraph that's only a link gives way to its
 * preview, and comes back when there's none to show.
 */
function InlinePreviews({ spellings, lone, className, children }: { spellings: InlineFileSpelling[]; lone: boolean; className?: string; children: ReactNode }) {
  const paths = useResolvedPreviews(spellings)
  const remote = Boolean(useTranscriptSource().owner?.remote)
  // Another device's files aren't read where they are for a preview: what an answer links comes from its host's copy.
  const linked = remote ? spellings.filter((each) => !each.bare && ABSOLUTE.test(each.spelling) && mediaKind(each.spelling)) : []
  return (
    <div className={className}>
      {lone && paths?.length ? null : <p>{children}</p>}
      {paths?.length ? <FilePreviewCollection paths={paths} /> : null}
      {linked.length ? <KeptLinkedMedia paths={linked.map((each) => each.spelling)} /> : null}
    </div>
  )
}

const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/

/**
 * The pictures, PDFs and recordings an answer in another device's Thread links, each drawn from the copy its host kept
 * of it as the answer saw it (`embeddedCheck`): the host keeps only what its own records link, a smaller picture of it
 * comes first, and a file it keeps none of stays a link.
 */
function KeptLinkedMedia({ paths }: { paths: readonly string[] }) {
  const keeps = useContext(AnswerMediaContext)
  // Its host is asked about nothing until the answer is near the screen: an earlier page scrolled past asks nothing.
  const { ref, visible } = useVisible()
  const attachments = paths.map((path) => markdownMedia(path))
  const answers = useMediaAnswers(useTranscriptSource(), attachments.map((attachment) => embeddedCheck(attachment, keeps)), visible)
  const kept = attachments.flatMap((attachment, at) => (answers[at]?.kind === "kept" ? [keptEmbed(attachment, answers[at])] : []))
  return (
    <>
      <span ref={ref} aria-hidden="true" />
      {kept.length ? <TranscriptAttachments attachments={kept} /> : null}
    </>
  )
}

/** Uses the renderer's parsed tree; styled runs, links, and media stay native. */
export function Paragraph({
  node,
  children,
  ...props
}: ComponentProps<"p"> & ExtraProps) {
  const ref = useRef<HTMLParagraphElement>(null)
  const streaming = useContext(ProseStreamingContext)
  const child = node?.children.length === 1 ? node.children[0] : undefined
  const text = child?.type === "text" ? child.value : undefined
  useEffect(() => {
    const element = ref.current
    if (
      !element ||
      streaming ||
      !text ||
      text.length < 512 ||
      text.length > 8192
    )
      return
    let disposed = false
    let observer: ResizeObserver | undefined
    let frame: number | null = null
    void Promise.all([import("@/lib/paragraph-geometry"), document.fonts.ready])
      .then(([geometry]) => {
        if (disposed) return
        let placedWidth = 0
        let placeholder = { width: 0, height: 0 }
        // Chromium starts tracking a remembered size when `auto` is first set;
        // setting it during observer delivery reports a ResizeObserver loop.
        const place = () => {
          frame = null
          element.style.containIntrinsicInlineSize = `auto ${placeholder.width}px`
          element.style.containIntrinsicBlockSize = `auto ${placeholder.height}px`
          element.setAttribute("data-estimated-paragraph", "")
        }
        observer = new ResizeObserver(([entry]) => {
          if (!entry) return
          const { width } = entry.contentRect
          let { height } = entry.contentRect
          if (width <= 0) return
          // Native layout is exact while rendered. A skipped paragraph reports
          // its placeholder, so only a new width needs an estimate; the inline
          // axis keeps shrink-wrapped prompts from narrowing offscreen.
          if (!element.checkVisibility({ contentVisibilityAuto: true })) {
            if (width === placedWidth) return
            const style = getComputedStyle(element)
            height = Math.ceil(
              geometry.paragraphHeight({
                text,
                width,
                font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
                lineHeight: Number.parseFloat(style.lineHeight),
                letterSpacing: Number.parseFloat(style.letterSpacing) || 0,
              })
            )
          }
          placedWidth = width
          placeholder = { width, height }
          frame ??= requestAnimationFrame(place)
        })
        observer.observe(element)
      })
      .catch(() => {
        // Loading an optional estimator cannot interrupt a readable answer.
      })
    return () => {
      disposed = true
      observer?.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
      element.style.removeProperty("contain-intrinsic-inline-size")
      element.style.removeProperty("contain-intrinsic-block-size")
      element.removeAttribute("data-estimated-paragraph")
    }
  }, [streaming, text])
  if (node?.properties.dataAssetGroup) {
    const attachments: AttachmentContent[] = []
    const seen = new Set<string>()
    for (const entry of node.children) {
      if (entry.type !== "element") continue
      const properties = z.object({ src: z.string().optional(), href: z.string().optional(), alt: z.string().optional() }).safeParse(entry.properties)
      if (!properties.success) continue
      const href = entry.tagName === "img" ? properties.data.src : properties.data.href
      if (!href || seen.has(href)) continue
      seen.add(href)
      if (entry.tagName === "img") attachments.push(markdownMedia(href, properties.data.alt))
      else {
        const target = markdownFileTarget(href)
        if (target) attachments.push({ type: "attachment", id: target.path, name: target.path.split("/").at(-1) ?? target.path, mimeType: mediaTypeForPath(target.path) ?? "application/octet-stream", source: { kind: "file", path: target.path } })
      }
    }
    return <TranscriptAttachments attachments={attachments} />
  }
  const targets = inlineFileSpellings(node)
  if (targets.length)
    return (
      <InlinePreviews spellings={targets} lone={child?.type === "element" && child.tagName === "a"} className={props.className}>
        {children}
      </InlinePreviews>
    )
  if (
    node?.children.some(
      (entry) => entry.type === "element" && entry.tagName === "img"
    )
  )
    return <div className={props.className}>{children}</div>
  return (
    <p {...props} ref={ref}>
      {children}
    </p>
  )
}
