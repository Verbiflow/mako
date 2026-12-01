import type { CSSProperties } from "react"
import { cn } from "@/lib/utils"
import type { ProjectIcon } from "@/lib/project-icons"
import { useProjectIcon } from "@/state/repo-avatars"

/**
 * A project's icon (`project-icons.ts`) as a square tile: a 16 px square in the rail (Mako's corners are square), for
 * a project and nothing else, so a square in the list is always a project and a fin always a Thread. A picture fills
 * it; a generated icon is its mark in its hue deepened on a muted tile of the hue, quiet in both themes.
 */
export function ProjectIconTile({ icon, className, label }: { icon: ProjectIcon; className?: string; label?: string }) {
  const image = icon.kind === "image"
  // SAFETY: a custom property passes through React's style as named; CSSProperties lists only the standard ones.
  const style = image ? undefined : ({ "--avatar-hue": icon.icon.hue } as CSSProperties)
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-project-avatar={image ? icon.source : "generated"}
      data-project-icon={image ? undefined : icon.icon.id}
      style={style}
      className={cn("rail-avatar flex size-4 shrink-0 items-center justify-center overflow-hidden", className)}
    >
      {image ? (
        <img src={icon.src} alt="" draggable={false} className="size-full object-cover" />
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden className="size-full">
          {icon.icon.layers.map(([tone, d], index) =>
            tone === "line" || tone === "soft-line" ? (
              <path key={index} d={d} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="square" opacity={tone === "soft-line" ? 0.5 : 1} />
            ) : (
              <path key={index} d={d} fill="currentColor" fillRule="evenodd" opacity={tone === "soft" ? 0.5 : 1} />
            )
          )}
        </svg>
      )}
    </span>
  )
}

/** The icon of the project in `folder`, named `name`: the person's choice, its own picture, or its generated icon. */
export function ProjectAvatar({ name, folder, className }: { name: string; folder: string | undefined; className?: string }) {
  return <ProjectIconTile icon={useProjectIcon(name, folder)} className={className} />
}
