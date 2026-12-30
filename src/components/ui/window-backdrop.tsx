import { MAKO_THEME } from "@mako/host/contracts/appearance"
import { useBackground } from "@/state/appearance"
import { OceanScene } from "./ocean-scene"
import { Scene } from "./scene"

/** A single painting spans a split desk. Settings has its own preview, so the desk can rest while covered. */
export function WindowBackdrop({ paused = false }: { paused?: boolean }) {
  const { background, glass, scene, style, motion } = useBackground((state) => state)
  if (!scene || !style) return glass ? <div className="window-backdrop" data-background={background} aria-hidden="true" /> : null
  return (
    <div className="window-backdrop" data-material={glass ? "glass" : "solid"} data-scene={scene} aria-hidden="true">
      {scene === MAKO_THEME && style === "cinematic" ? <OceanScene tone="ink" animated={!paused && motion} /> : <Scene name={scene} style={style} motion={!paused && motion} />}
    </div>
  )
}
