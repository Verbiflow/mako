import { useBackground } from "@/state/appearance"

/** One still scene under the whole desk. The rails and the reading pane veil it by different amounts. */
export function WindowBackdrop() {
  const { background, glass } = useBackground((state) => state)
  return glass ? <div className="window-backdrop" data-background={background} aria-hidden="true" /> : null
}
