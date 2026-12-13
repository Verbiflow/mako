import { useBackground } from "@/state/appearance"

/** One still scene runs behind the title bar and both rails. */
export function WindowBackdrop() {
  const { background, glass } = useBackground((state) => state)
  return glass ? <div className="window-backdrop" data-background={background} aria-hidden="true" /> : null
}
