// The seal (docs/development.md, "The seal"): a sealed home for a test's tree, and every launch in it sealed.
export interface Seal {
  marker: string | undefined
  home: string | undefined
  runtime?: string
  pid?: number
  roots: string[]
  persons: string[]
  protected: string[]
}
export const MARKER_VARIABLE: "MAKO_SEALED_HOME"
export function realPath(path: string): string
export function boundaries(given: { roots: (string | undefined)[]; persons: (string | undefined)[] }): Pick<Seal, "roots" | "persons" | "protected">
export function allowed(path: string, seal: Pick<Seal, "roots" | "persons" | "protected">): boolean
export function sealChild(env: NodeJS.ProcessEnv, seal: Seal): NodeJS.ProcessEnv
export function sealAt(marker: string | undefined): Seal | undefined
export function installTop(env?: NodeJS.ProcessEnv, entry?: string): Seal & { marker: string; home: string }
export function installChild(seal: Seal, env?: NodeJS.ProcessEnv): Seal
export function withoutNpmGuard(options?: string): string
export function loadsNpmGuard(options?: string): boolean
export function namedByScript(script?: string, main?: string, env?: NodeJS.ProcessEnv): boolean
export function inertHere(env?: NodeJS.ProcessEnv, main?: string, mainThread?: boolean): boolean
export function markInert(env?: NodeJS.ProcessEnv): void
export function clearInert(env?: NodeJS.ProcessEnv): void
export function installSeal(env?: NodeJS.ProcessEnv): Seal
export function sealFor(env?: NodeJS.ProcessEnv): Seal
export function activeSeal(): Seal | undefined
export function sealRefusal(env: NodeJS.ProcessEnv, seal?: Seal): string | undefined
export function sealSummary(seal?: Seal): string
export function harnessCommands(): Set<string>
