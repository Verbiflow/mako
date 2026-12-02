import type { CSSProperties } from "react"
import { ApexMark } from "@/components/ui/apex-mark"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { generatedIconFor, projectIdentity } from "@/lib/project-icons"
import { cn } from "@/lib/utils"
import { useProjectIcon } from "@/state/repo-avatars"

/** The project an Apex works for: named as the rail names it, and its folder where this window knows it. */
export interface ApexProject {
  name: string
  folder: string | undefined
}

/**
 * An Apex's face on the rail: a round tile (a square is a project's alone) in its project's hue, the one that
 * project's own icon wears (or would, where it wears a picture), the Apex's mark (a lead fin and its pod) on it. Every
 * Apex of one project wears the same hue on every device; an Apex of no project, a chat's, is neutral.
 */
export function ApexAvatar({ project, size = 16, className }: { project: ApexProject | undefined; size?: number; className?: string }) {
  const icon = useProjectIcon(project?.name ?? "", project?.folder)
  const hue = project ? (icon.kind === "generated" ? icon.icon.hue : generatedIconFor(projectIdentity(project.name)).hue) : undefined
  // SAFETY: a custom property passes through React's style as named; CSSProperties lists only the standard ones.
  const style = { ...(hue !== undefined && { "--avatar-hue": hue }), width: size, height: size } as CSSProperties
  return (
    <span aria-hidden data-apex-avatar={hue ?? "neutral"} style={style} className={cn("rail-avatar flex shrink-0 items-center justify-center rounded-full", className)}>
      <ApexMark className={size >= 30 ? "size-[18px]" : size >= 20 ? "size-3.5" : "size-2.5"} />
    </span>
  )
}

/**
 * Where an Apex works, on its row's second line: its project's own small square icon and its name, ahead of where its
 * Fins stand. A chat's Apex has none, and a row that already sits under its project doesn't repeat it.
 */
export function ApexProjectLabel({ project, className }: { project: ApexProject; className?: string }) {
  return (
    <span data-apex-project={project.name} className={cn("flex min-w-0 shrink items-center gap-1", className)}>
      <ProjectAvatar name={project.name} folder={project.folder} className="size-3" />
      <span className="truncate">{project.name}</span>
    </span>
  )
}
