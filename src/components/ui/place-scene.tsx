import { useLayoutEffect, useRef } from "react"
import { onWindowCovered, windowCovered } from "@/lib/visible-animation"

interface PlaceProps {
  src: string
  motion: boolean
  waterline: number
  finX: number
  finY: number
}

/** The painting stays in place even when the water layer cannot be drawn. */
export function PlaceScene({ src, motion, waterline, finX, finY }: PlaceProps) {
  const art = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const image = art.current
    if (!motion || !image || !(waterline > 0 && waterline < 1)) return
    return animate(image, waterline, finX, finY)
  }, [src, motion, waterline, finX, finY])
  return (
    <div aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}>
      <img key={src} ref={art} src={src} alt="" style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", objectPosition: "center bottom" }} />
    </div>
  )
}

function animate(image: HTMLImageElement, line: number, x: number, y: number) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  const lifetime = new AbortController()
  const { signal } = lifetime
  let visible = false
  let stop: (() => void) | undefined
  function update() {
    if (signal.aborted) return
    if (!visible || reduced.matches || document.hidden || windowCovered() || !document.hasFocus()) {
      stop?.()
      stop = undefined
    } else if (!stop && image.complete && image.naturalWidth) {
      stop = startWater(image, line, x, y)
    }
  }
  const intersection = new IntersectionObserver((entries) => {
    visible = Boolean(entries.at(-1)?.isIntersecting)
    update()
  })
  intersection.observe(image)
  const unsubscribe = onWindowCovered(update)
  reduced.addEventListener("change", update, { signal })
  document.addEventListener("visibilitychange", update, { signal })
  window.addEventListener("blur", update, { signal })
  window.addEventListener("focus", update, { signal })
  image.addEventListener("load", update, { signal })
  return () => {
    lifetime.abort()
    unsubscribe()
    intersection.disconnect()
    stop?.()
  }
}

function startWater(image: HTMLImageElement, line: number, x: number, y: number) {
  const canvas = document.createElement("canvas")
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: false,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
  })
  if (!gl) return
  const activity = new AbortController()
  let timer: number | undefined
  const resize = new ResizeObserver(size)
  const ratio = image.naturalWidth / image.naturalHeight
  const depth = 1 - line
  function size() {
    // Mirror center bottom cover, including the portion clipped on either side.
    const width = Math.max(image.clientWidth, image.clientHeight * ratio)
    canvas.style.width = width + "px"
    canvas.style.height = width * depth / ratio + "px"
    const pixels = Math.min(width * devicePixelRatio, 1536, Math.sqrt(320_000 * ratio / depth))
    const w = Math.max(1, Math.floor(pixels))
    const h = Math.max(1, Math.floor(pixels * depth / ratio))
    if (canvas.width === w && canvas.height === h) return
    canvas.width = w
    canvas.height = h
    gl?.viewport(0, 0, w, h)
  }
  function dispose() {
    activity.abort()
    resize.disconnect()
    clearTimeout(timer)
    canvas.remove()
    if (gl && !gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext()
  }
  try {
    canvas.style.cssText = "position:absolute;left:50%;bottom:0;transform:translateX(-50%)"
    size()
    const program = prepare(gl, image, line)
    const time = gl.getUniformLocation(program, "t")
    gl.uniform3f(gl.getUniformLocation(program, "anchors"), line, x, y)
    const { signal } = activity
    canvas.addEventListener("webglcontextlost", dispose, { signal })
    image.after(canvas)
    resize.observe(image)
    let lastInput = performance.now()
    let lastFrame = lastInput
    let start = lastInput
    const idle = 30_000
    const draw = () => {
      const now = performance.now()
      if (now - lastInput >= idle) {
        timer = undefined
        return
      }
      lastFrame = now
      gl.uniform1f(time, (now - start) / 1000)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      timer = window.setTimeout(draw, 1000 / 30)
    }
    // Keep the last frame and context. Input can arrive in bursts, including non-bubbling
    // scroll events from a programmatic change anywhere in the desk.
    const pause = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
    }
    const wake = (event: PointerEvent) => {
      if (event.type === "pointermove" && (event.buttons || event.pointerType === "touch")) return
      lastInput = performance.now()
      if (timer !== undefined) return
      start += lastInput - lastFrame
      timer = window.setTimeout(draw, 1000 / 30)
    }
    const options = { signal, passive: true, capture: true }
    for (const event of ["keydown", "beforeinput", "input", "compositionstart", "wheel", "scroll"]) window.addEventListener(event, pause, options)
    window.addEventListener("pointerdown", wake, options)
    window.addEventListener("pointermove", wake, options)
    draw()
    return dispose
  } catch {
    // A failed shader or texture upload leaves the original still visible.
    dispose()
  }
}

function prepare(gl: WebGL2RenderingContext, image: HTMLImageElement, line: number) {
  const program = gl.createProgram()
  if (!program) throw new Error("No water program")
  function attach(type: number, source: string) {
    const shader = gl.createShader(type)
    if (!shader) throw new Error("No water shader")
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Water shader did not link")
  gl.useProgram(program)

  // Upload only the water. Keep the texture sharp when a small preview grows.
  const strip = document.createElement("canvas")
  strip.width = Math.min(image.naturalWidth, 1536)
  const sourceHeight = image.naturalHeight * (1 - line)
  strip.height = Math.min(512, Math.ceil(sourceHeight))
  const context = strip.getContext("2d")
  if (!context) throw new Error("No water texture")
  context.drawImage(image, 0, image.naturalHeight * line, image.naturalWidth, sourceHeight, 0, 0, strip.width, strip.height)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, strip)
  if (gl.getError() !== gl.NO_ERROR) throw new Error("Water texture unavailable")
  return program
}

const vertex = `#version 300 es
 out vec2 uv;
 void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(p*2.-1.,0.,1.);
  uv=vec2(p.x,1.-p.y);
 }`

const fragment = `#version 300 es
 precision highp float;
 in vec2 uv;
 uniform sampler2D lake;
 uniform float t;
 uniform vec3 anchors;
 out vec4 color;
 void main(){
  // Express distances in the 1536 x 1024 study's units, relative to each painting's fin base.
  vec2 scale=vec2(1536.,1024.);
  vec2 strip=scale*vec2(1.,1.-anchors.x);
  vec2 p=uv*strip;
  vec2 q=p+(vec2(0.,anchors.x)-anchors.yz)*scale;
  float d=uv.y;
  float shore=smoothstep(3.,22.,p.y);
  float finL=-52.+(4.-q.y)*.73;
  float finR=52.+max(0.,q.y+22.)*.35;
  float hull=smoothstep(finL-12.,finL,q.x)*(1.-smoothstep(finR,finR+10.,q.x))*(1.-smoothstep(-1.,10.,q.y));
  float wet=shore*(1.-hull)*(1.-smoothstep(.94,1.,d));
  if(wet<.001){color=vec4(0.);return;}
  float bow=abs(q.x);
  float ridge=q.y-.135*max(0.,bow-43.);
  float wake=exp(-ridge*ridge*.004-bow*bow*.000043);
  // Deep-water phase speeds differ by scale. Perspective compresses distant ripples.
  float z=log(1.+5.*d);
  float a=sin(17.*z+.027*p.x-1.58*t+.62*sin(.042*p.x+1.1*t));
  float b=sin(31.*z-.057*p.x-2.29*t+.84*a);
  float c=sin(58.*z+.093*p.x-3.12*t+1.3*b);
  float crest=sin(.24*ridge+.116*bow-4.15*t+.66*b);
  float lift=(.96*a+.58*b+.28*c)*(.60+1.33*d);
  vec2 flow=vec2((.89*b+.66*a)*(.5+d),lift);
  flow+=wake*vec2(sign(q.x)*1.32*crest,1.08*crest+.6*c);
  vec2 at=uv+flow*wet/strip;
  vec3 rgb=texture(lake,at).rgb;
  // Modulate only existing illuminated facets, preserving their edges and hue.
  float bright=smoothstep(.19,.74,max(rgb.r,rgb.g));
  rgb*=1.+bright*(.16*b+.105*c+.12*wake*crest);
  color=vec4(rgb,wet);
 }`
