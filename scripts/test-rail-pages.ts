import { createElement } from "react"
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { PagedRows } from "@/components/rail/paged-rows"

for (const count of [0, 20, 21, 400]) {
  const rows = Array.from({ length: count }, (_, index) => index)
  const rendered: number[] = []
  const markup = renderToStaticMarkup(
    createElement(PagedRows<number>, { rows, render: (index) => {
      rendered.push(index)
      return createElement("button", { key: index }, index)
    }})
  )
  assert.deepEqual(rendered, rows.slice(0, 20))
  assert.equal(markup.includes("Show "), count > 20)
  if (count > 20) assert.match(markup, new RegExp(`Show ${Math.min(20, count - 20)} more`))
}
