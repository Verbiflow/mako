import type { ComponentType } from "react"
import { settingAnchor } from "@/lib/setting-anchor"

/** One part of a Settings page made of several: its heading, and what it draws. */
export interface SettingsPart {
  readonly title: string
  readonly Component: ComponentType
}

/**
 * A page of several parts, one after another in the reading column, each under its own heading and anchored by it, so
 * a link or a search to the part lands at its top. A part whose name is the page's own draws no heading of its own.
 */
export function SettingsParts({ page, parts }: { page: string; parts: readonly SettingsPart[] }) {
  return (
    <div className="flex flex-col gap-10">
      {parts.map(({ title, Component }) => (
        <section key={title} id={settingAnchor(title)} className="flex scroll-mt-9 flex-col gap-3" data-settings-part={settingAnchor(title)}>
          {title === page ? null : <h3 className="text-title font-medium">{title}</h3>}
          <Component />
        </section>
      ))}
    </div>
  )
}
