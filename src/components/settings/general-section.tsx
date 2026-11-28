import type { ReactNode } from "react"
import { AppearanceSection } from "./appearance-section"
import { EditorSection } from "./editor-section"
import { PrivacySection } from "./privacy-section"

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-ui font-medium">{title}</h3>
      {children}
    </section>
  )
}

/** Settings › General: how Mako looks, which editor opens files, and what this install tells Mako. */
export function GeneralSection() {
  return (
    <div className="flex flex-col gap-8">
      <Part title="Appearance">
        <AppearanceSection />
      </Part>
      <Part title="Editor">
        <EditorSection />
      </Part>
      <Part title="Privacy">
        <PrivacySection />
      </Part>
    </div>
  )
}
