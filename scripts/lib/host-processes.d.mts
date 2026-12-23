/** One process of a host's tree (`hostProcesses`): `mb` only when measured, and absent where it couldn't be read. */
export interface HostProcess {
  pid: number
  ppid: number
  command: string
  depth: number
  mb?: number
}

export function hostProcesses(pid: number, options?: { measured?: boolean }): Promise<HostProcess[]>

export function helperName(command: string): string | undefined
