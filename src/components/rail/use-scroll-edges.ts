import { useCallback, useRef, type RefCallback, type RefObject } from "react"

/**
 * A list's ref that marks which of its edges have rows beyond them (`data-more-above`, `data-more-below`), so its
 * stylesheet fades only those: the callback goes on the list, the object is for code that reads it. A ref callback, not
 * an effect, so a list that mounts after its component (an Overview waiting on its first Fin) is watched once it's there.
 */
export function useScrollEdges<T extends HTMLElement>(): [RefObject<T | null>, RefCallback<T>] {
  const scroller = useRef<T>(null)
  const watch = useCallback(
    (node: T) => {
      scroller.current = node
      const stop = watchEdges(node)
      return () => {
        stop()
        scroller.current = null
      }
    },
    []
  )
  return [scroller, watch]
}

/** Read at most once a frame: on scroll, and when the list or any of its sections changes size, as a folder opening or a row arriving does. */
function watchEdges(node: HTMLElement): () => void {
  let frame = 0
  const read = () => {
    frame = 0
    node.toggleAttribute("data-more-above", node.scrollTop > 0.5)
    node.toggleAttribute("data-more-below", node.scrollHeight - node.scrollTop - node.clientHeight > 0.5)
  }
  const soon = () => {
    frame ||= requestAnimationFrame(read)
  }
  const sizes = new ResizeObserver(soon)
  const watch = () => {
    sizes.disconnect()
    sizes.observe(node)
    for (const section of node.children) sizes.observe(section)
  }
  const sections = new MutationObserver(() => {
    watch()
    soon()
  })
  sections.observe(node, { childList: true })
  node.addEventListener("scroll", soon, { passive: true })
  watch()
  read()
  return () => {
    cancelAnimationFrame(frame)
    node.removeEventListener("scroll", soon)
    sections.disconnect()
    sizes.disconnect()
  }
}
