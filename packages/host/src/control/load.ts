/**
 * The control domain as the composition root reaches it without loading it. Browser and computer use loads at its
 * first use (`create-host.ts`'s control domain, `core.ts`'s `openControlNow`): what the core holds of it before then
 * is here, none of which imports the domain's runtime, and `controlLoad` is the domain itself, a part at a time, the
 * last its entry. `check-host-boundaries.mjs` lets the composition root, and nothing else, import this file beside
 * `index.ts`.
 */
export { controlLine } from "../base/control-launch.js"
export { ControlResidency } from "./residency.js"
export { accountBorrowing, BorrowedSimulators } from "./simulators/borrowed.js"
export { controlVideoMedia } from "./video-media.js"
export { ControlSessions } from "./sessions.js"
export { RemoteControl, remoteCallDigest, type AccountDevice, type RemoteCaller, type RemoteControlDeps } from "./remote-control.js"
export { MachineRunner } from "./machine-runner.js"
export { agentCallTrust, openDeviceTrust, relayedTrust, type DeviceTrustParts } from "./device-trust-open.js"
export { declareDeviceTrustMethods } from "./device-trust-methods.js"
export { machineDeviceReach, reconcileDeviceCalls } from "./machine-devices.js"
export { Vault } from "./device-secrets.js"
export { SimulatorTools } from "./simulators/mcp.js"

export const controlLoad = [
  () => import("@mako/control-runtime/browser"),
  () => import("./index.js"),
] as const
