import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { PlaceScene } from "@/components/ui/place-scene"
import { setWindowCovered } from "@/lib/visible-animation"

/** Run from a focused, disposable Vite mock desk. Exercise real shader compilation and disposal. */
export async function testPlaceScene() {
  if (!location.search.includes("mock") || !document.hasFocus()) throw new Error("Use a focused mock desk")
  const host = document.createElement("div")
  host.style.cssText = "position:fixed;inset:0;width:300px;height:400px;z-index:9999"
  document.body.append(host)
  const root = createRoot(host)
  function paint(src: string, motion: boolean) {
    flushSync(() => root.render(<PlaceScene src={src} motion={motion} waterline={0.8} finX={0.7} finY={0.87} />))
  }
  async function layer() {
    await host.querySelector("img")?.decode()
    for (let i = 0; i < 60; i++) {
      const canvas = host.querySelector("canvas")
      if (canvas) {
        const gl = canvas.getContext("webgl2")
        if (!gl || gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error("Invalid water context")
        if (canvas.width * canvas.height > 320_000 || Math.abs(canvas.getBoundingClientRect().height - 80) > 1) throw new Error("Wrong cover scale")
        return gl
      }
      await new Promise(requestAnimationFrame)
    }
    throw new Error("Expected a water layer")
  }
  function still(previous?: WebGL2RenderingContext) {
    if (!host.querySelector("img") || host.querySelector("canvas")) throw new Error("Expected just the still")
    if (previous && !previous.isContextLost() && previous.getExtension("WEBGL_lose_context")) throw new Error("Leaked water context")
  }
  function painting(color: string) {
    const canvas = document.createElement("canvas")
    canvas.width = 600
    canvas.height = 400
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Cannot paint fixture")
    context.fillStyle = color
    context.fillRect(0, 0, 600, 400)
    return canvas.toDataURL()
  }
  const first = painting("blue")
  const second = painting("orange")
  try {
    paint(first, false)
    still()
    paint(first, true)
    const initial = await layer()
    await checkInputPause(host, initial)
    paint(second, true)
    still(initial)
    const swapped = await layer()
    setWindowCovered(true)
    still(swapped)
    setWindowCovered(false)
    const resumed = await layer()
    paint(second, false)
    still(resumed)
    paint(first, true)
    const final = await layer()
    flushSync(() => root.render(null))
    if (host.childElementCount || (!final.isContextLost() && final.getExtension("WEBGL_lose_context"))) throw new Error("Unmount leaked water")
  } finally {
    root.unmount()
    host.remove()
    setWindowCovered(null)
  }
}

async function checkInputPause(host: HTMLElement, gl: WebGL2RenderingContext) {
  const draw = gl.drawArrays.bind(gl)
  let frames = 0
  gl.drawArrays = (mode, first, count) => {
    frames++
    draw(mode, first, count)
  }
  // Non-bubbling, synthetic events exercise the window's capture listeners.
  for (const type of ["keydown", "beforeinput", "input", "wheel", "scroll"]) {
    host.dispatchEvent(new Event(type))
    const frozen = frames
    await new Promise((resolve) => window.setTimeout(resolve, 100))
    if (frames !== frozen) throw new Error("Water kept moving after " + type)
    host.dispatchEvent(new PointerEvent("pointermove"))
    await new Promise((resolve) => window.setTimeout(resolve, 100))
    if (frames === frozen || gl.isContextLost()) throw new Error("Water failed to reuse its context after " + type)
  }
}
