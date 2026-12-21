/** A frame's longest side, in pixels: a tile drawn at three pixels to the point. */
const FRAME = 256
/** A video whose first frame takes longer than this has a plain tile. */
const WITHIN_MS = 6_000

/** A small picture of a video near its start, as a data URL; undefined when this browser can't draw it. */
export async function videoFrame(blob: Blob): Promise<string | undefined> {
  const video = document.createElement("video")
  const url = URL.createObjectURL(blob)
  const heard = (type: string) =>
    new Promise<void>((resolve, reject) => {
      video.addEventListener(type, () => resolve(), { once: true })
      video.addEventListener("error", () => reject(new Error("The video can't be drawn")), { once: true })
      setTimeout(() => reject(new Error("The video took too long")), WITHIN_MS)
    })
  try {
    // iOS reads a video's frames only when it may play in the page without sound.
    video.muted = true
    video.playsInline = true
    video.preload = "auto"
    const loaded = heard("loadeddata")
    video.src = url
    video.load()
    await loaded
    // The very first frame is often black.
    const seeked = heard("seeked")
    video.currentTime = Math.min(0.5, (video.duration || 0) / 4)
    await seeked
    const scale = Math.min(1, FRAME / Math.max(video.videoWidth, video.videoHeight))
    if (!Number.isFinite(scale)) return undefined
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL("image/jpeg", 0.7)
  } catch {
    return undefined
  } finally {
    video.removeAttribute("src")
    video.load()
    URL.revokeObjectURL(url)
  }
}
