/**
 * What a cloud machine's agent starts its host with besides its channel (`machine-agent.ts`): the machine runtime the
 * machine was booted as (`<machine>.g<generation>`), which the host's start on its data root is made from
 * (`takeHostStart`), so no restored or forked machine says another's epoch. The agent reads this name from the host it
 * starts, so the two never spell it apart; a host without this module is started without it.
 */
export const MACHINE_RUNTIME_ENV = "MAKO_MACHINE_RUNTIME_ID"
