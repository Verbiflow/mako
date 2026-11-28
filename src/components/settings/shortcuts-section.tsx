import { AppshotsSection } from "./appshots-section"
import { KeyboardSection } from "./keyboard-section"

/**
 * Settings › Shortcuts: the Appshot shortcut, which works from any app, then every key Mako answers in its own
 * window. Appshots and Keyboard shortcuts were two pages.
 */
export function ShortcutsSection() {
  return (
    <div className="flex flex-col gap-10">
      <section id="appshot" className="flex scroll-mt-9 flex-col gap-3" aria-label="Appshot">
        <h3 className="text-ui font-medium">Appshot</h3>
        <AppshotsSection />
      </section>
      <section className="flex flex-col gap-3" aria-label="In Mako">
        <h3 className="text-ui font-medium">In Mako</h3>
        <KeyboardSection />
      </section>
    </div>
  )
}
