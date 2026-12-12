import type { DeviceAskAnswer, DeviceCallAskView, DeviceGrantAskView } from "@mako/host/contracts/device-trust"
import type { AskCard } from "@/lib/ask-card"
import { deviceAskLine, deviceTrust } from "@/state/device-trust"

/**
 * A call from a Thread elsewhere below full access, as its card asks it: the call as it is, its folder and the agent's
 * reason, then this call alone, its Thread (an Apex's too, when it has one), every call from elsewhere, or no.
 */
export function deviceAskCard(ask: DeviceGrantAskView & { call: DeviceCallAskView }): AskCard {
  const answer = (choice: DeviceAskAnswer) => () => deviceTrust.act({ kind: "answer", ask: ask.id, answer: choice })
  return {
    who: ask.label,
    want: deviceAskLine(ask.call).replace(/^Wants/, "wants"),
    ...(ask.call.cwd && { description: `in ${ask.call.cwd}` }),
    detail: `“${ask.call.reason}” ${ask.from === "cloud" ? "A Thread in the cloud" : `A Thread on ${ask.place}`} below full access asks before each call that acts here.`,
    choices: [
      { answer: "once", label: "Allow once", primary: true, choose: answer("once") },
      ...(ask.call.action === "mcp-call" ? [] : [
        { answer: "thread", label: "Allow for this Thread", choose: answer("thread") },
        ...(ask.apex ? [{ answer: "apex", label: "Allow for this Apex", choose: answer("apex") }] : []),
        { answer: "always", label: "Always allow", choose: answer("always") },
      ]),
      { answer: "deny", label: "Don't allow", choose: answer("deny") },
    ],
  }
}
