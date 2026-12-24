import type { HarnessRunsAs } from "../sealed-launch.js"

/** Devin: `devin`; its sign-in is under `XDG_DATA_HOME`; its server and sign-in come from Devin's and Windsurf's variables. */
export const devinRunsAs: HarnessRunsAs = {
  executables: ["devin"],
  folders: [{ variable: "XDG_DATA_HOME", inHome: [".local", "share"] }],
  accountVariables: /^(?:DEVIN_|WINDSURF_)/i,
}
