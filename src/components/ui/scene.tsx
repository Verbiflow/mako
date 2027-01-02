import { lazy, Suspense } from "react"
import { MAKO_THEME, type ArtStyle } from "@mako/host/contracts/appearance"
import { placeNamed, type PLACES } from "@mako/host/contracts/places"
import { OceanScene } from "./ocean-scene"
import { useLight } from "./use-light"

const Water = lazy(() => import("./place-scene").then(({ PlaceScene }) => ({ default: PlaceScene })))
const Nature = lazy(() => import("./natural-scene").then(({ NaturalScene }) => ({ default: NaturalScene })))

// Shore height and the base of the fin in the uncropped painting. Each time of day shares the viewpoint.
type Anchor = readonly [number, number, number]
const anchors = {
  chicago: { cinematic: [.798, .691, .868], painted: [.801, .683, .870], woodblock: [.803, .693, .871] },
  "san-francisco": { cinematic: [.795, .643, .881], painted: [.781, .655, .877], woodblock: [.799, .631, .902] },
  "san-jose": { cinematic: [.686, .657, .843], painted: [.742, .643, .860], woodblock: [.786, .641, .888] },
  "fort-wayne": { cinematic: [.725, .630, .850], painted: [.755, .622, .864], woodblock: [.755, .632, .868] },
  indianapolis: { cinematic: [.686, .632, .844], painted: [.704, .616, .837], woodblock: [.706, .615, .864] },
  muharraq: { cinematic: [.639, .655, .860], painted: [.689, .627, .859], woodblock: [.699, .647, .868] },
  jeddah: { cinematic: [.665, .638, .874], painted: [.679, .653, .853], woodblock: [.709, .648, .867] },
  brooklyn: { cinematic: [.695, .666, .884], painted: [.691, .640, .875], woodblock: [.708, .645, .876] },
  "staten-island": { cinematic: [.691, .645, .867], painted: [.652, .623, .856], woodblock: [.682, .643, .864] },
  manhattan: { cinematic: [.733, .667, .852], painted: [.722, .659, .852], woodblock: [.704, .667, .846] },
} satisfies Record<(typeof PLACES)[number]["id"], Record<ArtStyle, Anchor>>

interface SceneProps {
  name: string
  style: ArtStyle
  motion?: boolean
  small?: boolean
}

/** Settings only fetches small prints for the tiles. The selected painting is shared with the desk. */
export function Scene({ name, style, motion = false, small = false }: SceneProps) {
  const light = useLight()
  if (name === MAKO_THEME && style === "cinematic") {
    return small ? <span className="background-tile size-full" /> : <OceanScene animated={motion} />
  }
  const place = placeNamed(name)
  if (!place) {
    return <Suspense><Nature name={name} style={style} light={light} motion={motion} /></Suspense>
  }
  const mode = light ? "light" : "dark"
  const src = `${import.meta.env.BASE_URL}artwork/places/${place.id}/${style}-${mode}${small ? "-small" : ""}.webp`
  const print = <img className="absolute inset-0 size-full object-cover object-bottom" src={src} alt="" decoding="async" />
  if (small) return print
  const [waterline, finX, finY] = anchors[place.id][style]
  return (
    <Suspense fallback={print}>
      <Water src={src} motion={motion} waterline={waterline} finX={finX} finY={finY} />
    </Suspense>
  )
}
