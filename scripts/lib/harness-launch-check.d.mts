export const SEALED_VARIABLE: "MAKO_SEALED"
export function check(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): void
export function checkThisProcess(): void
export function loadCheck(): ((module: string) => void) | undefined
export function shimLaunch(name: string, args: string[], env?: NodeJS.ProcessEnv, cwd?: string): string
export function sealed(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
export function shimsFolder(): string
export function shimsFiles(folder: string, names?: string[]): Record<string, string>
export function shimsId(files: Record<string, string>): string
export function loadsWorkerGuard(options?: string): boolean
export function withWorkerGuard(options?: string): string
