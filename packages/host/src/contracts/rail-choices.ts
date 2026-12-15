/** The scope follows the account. Each window supplies its own current folder. */
export const RAIL_SCOPES = ["workspace", "all"] as const
export type RailScope = (typeof RAIL_SCOPES)[number]
export const RAIL_SORTS = ["recent", "created", "name"] as const
export type RailSortBy = (typeof RAIL_SORTS)[number]

/**
 * How the rail organises Threads: Apexes on top and every other Thread below (the default); the same with each Apex's
 * Fins all shown; by project; every Thread newest first; or the archive.
 */
export const RAIL_GROUPINGS = ["apexes", "apex-fins", "project", "recent", "archived"] as const
export type RailGrouping = (typeof RAIL_GROUPINGS)[number]

/** How much an Apex's row says: its name, its project and its Fins on two lines (the default), or its name alone. */
export const RAIL_DENSITIES = ["detailed", "compact"] as const
export type RailDensity = (typeof RAIL_DENSITIES)[number]
