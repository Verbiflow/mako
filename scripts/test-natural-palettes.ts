import assert from "node:assert/strict"
import { test } from "node:test"
import { glassHolds, ThemeSchema, themeProblems } from "@mako/host/contracts/appearance"
import { EARTH, EXPRESSIVE, TRUE_BLACK } from "@mako/host/contracts/natural-palettes"

const NATURAL_THEMES = [TRUE_BLACK, ...EARTH, ...EXPRESSIVE]

test("The natural palettes leave Classic alone and read on glass in both modes", () => {
  assert.deepEqual(NATURAL_THEMES.map(theme => theme.name), [
    "True Black", "Abyss", "Kelp", "Driftwood", "Fern", "Lagoon",
    "Ink", "Dusk", "Coral", "Iris", "Honey", "Orchid",
  ])
  for (const theme of NATURAL_THEMES) {
    ThemeSchema.parse(theme)
    assert.deepEqual(themeProblems(theme), [], theme.name)
    assert.ok(glassHolds(theme), theme.name)
    for (const mode of [theme.dark, theme.light]) {
      assert.equal(Object.keys(mode).length, 9)
      for (const token of Object.values(mode)) assert.match(token, /^oklch\(/)
    }
  }
  const black = NATURAL_THEMES.find(theme => theme.name === "True Black")
  assert.equal(black?.dark.background, "oklch(0 0 0)")
  assert.equal(black?.dark.surface, "oklch(0 0 0)")
})
