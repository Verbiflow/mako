import { ChevronRightIcon, type LucideIcon } from "lucide-react"

export function ProjectControl({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 font-medium hover:bg-fill-hover pointer-coarse:min-h-11">
    <Icon aria-hidden className="size-4 text-muted-foreground" />
    {label}
    <ChevronRightIcon aria-hidden className="ml-auto size-3.5 text-muted-foreground group-open/control:rotate-90" />
  </summary>
}
