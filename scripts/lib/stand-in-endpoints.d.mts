export function harnessOf(file: string): string | undefined
export function onThisComputer(url: string): boolean
export const HARNESSES: readonly string[]
export function modelEndpoint(harness: string, launch?: { args?: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string }): { endpoint: string; standIn: boolean }
