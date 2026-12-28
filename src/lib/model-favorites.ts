import { z } from "zod"
const pair = z.object({ harness: z.string().min(1), model: z.string().min(1) })
export type Favorite = z.infer<typeof pair>
export const favoritesSchema = z.record(z.string(), z.array(pair))

export function matchesFavorite(left: Favorite, right: Favorite) {
  return left.harness === right.harness && left.model === right.model
}

export function toggleFavorite(list: Favorite[], entry: Favorite) {
  const remaining = list.filter((item) => !matchesFavorite(item, entry))
  return remaining.length === list.length ? [...list, entry] : remaining
}

