import type { AttachmentContent } from "@mako/sessions"
import { AssetPreviewCollection } from "@/components/viewer/asset-preview-collection"
import { usePhoneGalleryLayout } from "@/components/viewer/media-gallery-store"
import { OwnMediaGallery } from "@/components/viewer/media-gallery"
import { MediaTileContext } from "@/components/viewer/media-tile-context"
import { MEDIA_GRID_TILES, type MediaSize } from "@/components/viewer/media-tile-layout"
import { TranscriptAttachment } from "./attachment"
import { InlineFilePreview } from "./file-preview"
import { pageLink } from "@/lib/inline-file-links"

/**
 * Native blocks share the same collection as file links, regardless of
 * harness. `captions`, by index: the agent's words for each (`show`);
 * `sizes`, by index: each picture's pixels where known before it loads, so
 * its place is held; `caption`: the words for them all, under them; `open`:
 * each drawn open from the start (`TranscriptAttachment`).
 */
export function TranscriptAttachments(props: AttachmentGroupProps) {
  return <OwnMediaGallery><AttachmentGroup {...props} /></OwnMediaGallery>
}

type AttachmentGroupProps = { attachments: AttachmentContent[]; captions?: readonly (string | undefined)[]; sizes?: readonly (MediaSize | undefined)[]; caption?: string; open?: boolean }

function AttachmentGroup({ attachments, captions, sizes, caption, open = false }: AttachmentGroupProps) {
  const phone = usePhoneGalleryLayout()
  // Only an explicit caption belongs beside a picture. A heading for
  // several pictures or the paragraph next to them says nothing about one.
  const compact = phone && attachments.length > 0 && attachments.length <= MEDIA_GRID_TILES && attachments.every((item, index) =>
    item.source.kind === "file" && item.mimeType.startsWith("image/") && (captions?.[index] || (attachments.length === 1 && caption))
  )
  if (!compact && attachments.length === 1) {
    const words = captions?.[0] ?? caption
    return <figure className="m-0 flex flex-col gap-2" data-copy-file={attachments[0].source.kind === "file" ? attachments[0].source.path : undefined}><TranscriptAttachment attachment={attachments[0]} size={sizes?.[0]} open={open} />{words ? <figcaption className="text-ui text-muted-foreground">{words}</figcaption> : null}</figure>
  }
  const below = caption && (attachments.length > 1 || captions?.[0]) ? <figcaption className="text-ui text-muted-foreground">{caption}</figcaption> : null
  const collection = compact ? (
    <div className="not-prose min-w-0 divide-y divide-hairline">
      {attachments.map((item, index) => (
        <figure key={item.id ?? `${index}:${item.name}`} data-copy-file={item.source.kind === "file" ? item.source.path : undefined}
          className="m-0 grid grid-cols-[min(34%,8rem)_minmax(0,1fr)] items-start gap-3 py-3">
          <MediaTileContext value={{ kind: "tile", aspect: 1.25 }}>
            <TranscriptAttachment attachment={item} size={sizes?.[index]} open={open} />
          </MediaTileContext>
          <figcaption className="min-w-0 text-ui wrap-anywhere">
            <span className="block font-medium">{item.name}</span>
            {captions?.[index] || caption}
          </figcaption>
        </figure>
      ))}
    </div>
  ) : <AssetPreviewCollection className={below ? "my-0" : undefined} items={attachments.map((attachment, index) => ({ id: attachment.id ?? `${index}:${attachment.name}`, name: attachment.name, caption: captions?.[index], mimeType: attachment.mimeType, path: attachment.source.kind === "file" ? attachment.source.path : undefined, size: sizes?.[index], attachment }))} render={item => <div data-copy-file={item.attachment.source.kind === "file" ? item.attachment.source.path : undefined}><TranscriptAttachment attachment={item.attachment} size={item.size} open={open} /></div>} />
  return below ? <figure className="m-0 flex flex-col gap-2">{collection}{below}</figure> : collection
}

/** A paragraph/list item remains a local group, including in the middle of a reply. A page's path may carry its link's query (`pageLink`). */
export function FilePreviewCollection({ paths }: { paths: string[] }) {
  const named = (path: string) => pageLink(path).path.split("/").at(-1) ?? path
  if (paths.length === 1) return <InlineFilePreview path={paths[0]} name={named(paths[0])} purpose="preview" />
  return <AssetPreviewCollection items={paths.map(path => ({ id: path, name: named(path), path }))} render={item => <InlineFilePreview path={item.path} name={item.name} initiallyOpen purpose="preview" />} />
}
