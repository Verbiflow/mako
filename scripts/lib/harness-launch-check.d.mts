export const SEALED_VARIABLE: "MAKO_SEALED"
export function check(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): void
export function checkThisProcess(): void
export function shimLaunch(name: string, args: string[], env?: NodeJS.ProcessEnv, cwd?: string): string
export function sealed(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
export function shimsFolder(): string
