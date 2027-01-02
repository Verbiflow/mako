import { useLayoutEffect, useReducer, useState } from "react"
import { flushSync } from "react-dom"
import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  Virtualizer,
  type PartialKeys,
  type VirtualItem,
  type VirtualizerOptions,
} from "@tanstack/react-virtual"

/** What a list gives: the scroll element's own observers and scrolling are filled in. */
type VirtualRowsOptions<TScroll extends Element, TItem extends Element> = PartialKeys<
  VirtualizerOptions<TScroll, TItem>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn"
>

/**
 * A virtualized list's rows as this render reads them. `items` is a new array whenever the rows in view or their
 * places change and `totalSize` is a number, so a component reads only values that change with what it draws; the
 * `virtualizer` stays one object for its life and is for effects, events and row refs (`useRowRef`), never for
 * reading in render.
 */
interface VirtualRows<TScroll extends Element, TItem extends Element> {
  virtualizer: Virtualizer<TScroll, TItem>
  items: VirtualItem[]
  totalSize: number
  visible: { startIndex: number; endIndex: number } | null
}

/**
 * The rows of a list scrolled in an element, drawn as they come into view.
 *
 * In place of react-virtual's `useVirtualizer`, which hands back the one mutable virtualizer and has the component
 * read its rows from it. The React Compiler can't memoize that (a cached read of the same object is stale), so the
 * lint's compiler skipped every component calling it and said so. Here the reads happen once, in this hook, and the
 * component gets the values. The build doesn't run the compiler yet; this keeps the components ready for it.
 *
 * The body is react-virtual's own (`useVirtualizerBase` without `directDomUpdates`, which the transcript's timeline
 * still takes from `useVirtualizer`): the virtualizer made once, its options set every render, a change rendering
 * again, at once through `flushSync` when the virtualizer says it's synchronous. It reads a mutable object in render,
 * so the compiler leaves this hook alone.
 */
export function useVirtualRows<TScroll extends Element, TItem extends Element>(
  options: VirtualRowsOptions<TScroll, TItem>,
): VirtualRows<TScroll, TItem> {
  "use no memo"
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const resolved: VirtualizerOptions<TScroll, TItem> = {
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    ...options,
    onChange: (instance, sync) => {
      if (sync) flushSync(rerender)
      else rerender()
      options.onChange?.(instance, sync)
    },
  }
  const [virtualizer] = useState(() => new Virtualizer(resolved))
  virtualizer.setOptions(resolved)
  useLayoutEffect(() => virtualizer._didMount(), [virtualizer])
  useLayoutEffect(() => virtualizer._willUpdate())
  return { virtualizer, items: virtualizer.getVirtualItems(), totalSize: virtualizer.getTotalSize(), visible: virtualizer.range }
}
