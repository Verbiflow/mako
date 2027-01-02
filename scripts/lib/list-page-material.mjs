import assert from "node:assert/strict"

/** Compare the actual page fill with the shell's chosen material, even on a display that requires Solid. */
export async function checkPageMaterial(evaluate, until, selector, mode = "dark") {
  // Set the mock account too, so its first read cannot put the default look back.
  await evaluate(`Promise.all([
    window.mako.setPreference("theme", "${mode}"),
    window.mako.setPreference("appearance", { theme: "San Francisco", style: "cinematic", sidebar: "glass", motion: false }),
  ]).then(() => true)`)
  await until(`document.querySelector('[data-window-shell] > [data-scene="San Francisco"] img[src*="cinematic-${mode}"]')?.naturalWidth > 0`, "the selected painting")
  assert.ok(await evaluate(`(() => {
    const page = document.querySelector('${selector}')
    const glass = document.querySelector('[data-window-shell] > [data-scene][data-material="glass"]')
    const expected = document.createElement('span')
    expected.style.backgroundColor = glass ? 'var(--scene-panel)' : 'var(--surface)'
    page.append(expected)
    const matches = getComputedStyle(page).backgroundColor === getComputedStyle(expected).backgroundColor
    expected.remove()
    return matches
  })()`), "the page uses the shell's reading material")
}
