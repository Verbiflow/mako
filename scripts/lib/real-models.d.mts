export const REAL_MODELS_VARIABLE: "MAKO_REAL_MODELS"
export const IF_REAL_MODELS_FLAG: "--if-real-models"
export function realModelsAllowed(env?: NodeJS.ProcessEnv): boolean
export function scriptName(): string
export function requireRealModels(suite: string, sends: string): void
export function realModelsFor(part: string, sends: string): boolean
export function assertRealModels(what: string, sends: string, env?: NodeJS.ProcessEnv): void
export function shellApiKey(name: string, sends: string): string | undefined
