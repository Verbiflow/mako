import { useBackground } from "@/state/appearance"
import { Scene } from "./scene"

/** A single painting spans a split desk. Settings has its own preview, so the desk can rest while covered. */
export function WindowBackdrop({ paused = false }: { paused?: boolean }) {
  const { glass, scene, style, motion } = useBackground((state) => state)
  return (
    <div className="window-backdrop" data-material={glass ? "glass" : "solid"} data-scene={scene} aria-hidden="true">
      <Scene name={scene} style={style} motion={!paused && motion} />
    </div>
  )
}
