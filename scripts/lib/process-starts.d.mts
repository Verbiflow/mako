export function recordProcessStarts(file: string): { MAKO_TEST_PROCESS_STARTS: string; NODE_OPTIONS: string }
export function processStarts(file: string, since?: number): Promise<string[]>
export function startsFile(folder: string): string
