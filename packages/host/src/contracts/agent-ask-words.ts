import { localWords } from "@mako/protocol/computer-words"
import { agentAskLine, type AgentAskWant } from "./agent-asks.js"

/*
 * How each ask reads on its card (`agentAskWords`): its own module, read by the surfaces that draw an ask's card, so
 * none of it loads before a window's first paint. A row says an ask in its line alone (`agentAskLine`).
 */

/** How every surface says an ask: `name` is the harness's, as the person reads it. */
interface AgentAskWords {
  title: string
  description: string
  detail: string
  allow: string
  keep: string
}

export function agentAskWords(want: AgentAskWant, name: string): AgentAskWords {
  const title = `${name} ${agentAskLine(want).replace(/^W/, "w")}`
  switch (want.kind) {
    case "move": {
      // To another of the person's devices (`to`), or the cloud.
      const where = want.to?.name
      return {
        title,
        description: want.handsOff ? "with its worktree, branch and sessions" : `onto its own branch first, then ${where ?? "the cloud"}`,
        detail: want.handsOff
          ? `Its worktree, branch and every session go to ${where ?? "a cloud machine"}. A turn still running pauses here and goes on there.`
          : `Only its own changes leave the project folder for a new branch, once this turn ends; then it moves to ${where ?? "a cloud machine"}.`,
        allow: where ? `Move to ${where}` : "Move to the cloud",
        keep: "Keep here",
      }
    }
    case "back":
    {
      const to = want.to?.name
      return { title, description: "with its worktree, branch and sessions", detail: to ? `It goes to ${to}, and the cloud machine ends.` : localWords("Its work comes back to the Mac it came from, and the cloud machine ends."), allow: to ? `Move to ${to}` : "Bring it back", keep: "Keep in the cloud" }
    }
    case "model":
      return { title, description: "in this Thread only", detail: "The cost may change. This starts no work. Stop or send with your own model to override it. The harness may keep the model for later turns.", allow: "Use model", keep: "Keep current model" }
    case "rename":
      return { title, description: "its title in the list", detail: "The title it shows everywhere; the agent's work goes on as it is.", allow: "Rename", keep: "Keep this title" }
    case "archive":
      return { title, description: "out of the list", detail: "It leaves the list, and a turn still running stops. Restore brings it back.", allow: "Archive", keep: "Keep it" }
    case "setting":
      return { title, description: "in Settings", detail: localWords("It changes this setting for every Thread on this Mac. You can change it back in Settings."), allow: "Change it", keep: "Leave it" }
    case "automation":
      return {
        title,
        description: "in Automations",
        detail: want.action === "run" ? "It starts the automation's agent now, as Run now does." : "It changes whether this automation runs by itself.",
        allow: want.action === "run" ? "Run now" : want.action === "on" ? "Turn on" : "Turn off",
        keep: "Not now",
      }
    case "proposal":
      if (want.of === "skill")
        return {
          title,
          description: want.cwd ? "in this project's .agents/skills" : "in your skills, on every device",
          detail: want.change === "delete"
            ? "It removes this skill; Mako keeps a copy in its backups. Its card shows what it was."
            : want.cwd
              ? "Every agent in this project can use it once it's in the project's files. Its card shows what changes."
              : "Every agent you start, here and on your other devices, can use it. Its card shows what changes.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      if (want.of === "mcp")
        return {
          title,
          description: want.cwd ? "for this project's Threads, on Mako's list" : "for every Thread, on Mako's list",
          detail: want.change === "delete"
            ? "No agent gets this server once it's off Mako's list. Its card shows what it was."
            : "Every harness Mako starts there gets it, through Mako. Values it needs are asked for on their own card. Its card shows what changes.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      if (want.of === "rule")
        return {
          title,
          description: want.cwd ? "in this folder's rules" : "in your rules",
          detail: "Agents read these rules at their next turn. Its card shows what changes.",
          allow: "Approve",
          keep: "Decline",
        }
      if (want.of === "hook")
        return {
          title,
          description: want.cwd ? "in this project's files" : "in your harness's settings",
          detail: want.change === "delete"
            ? "It removes this hook; Mako keeps the file as it was in its backups. Its card shows the change."
            : "The harness runs it on its own from its next session. Its card shows the change to its file.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      return {
        title,
        description: "in Automations",
        detail: want.change === "delete"
          ? "It removes this automation from the project's .mako/automations.json. Automations shows what it was."
          : want.change === "enable"
            ? "It lets this automation start Threads on its own, as its triggers say. Automations shows what it runs."
            : want.change === "create"
              ? "startOff" in want && want.startOff
                ? "It writes this automation to the project's .mako/automations.json, off until you turn it on. Automations shows all it says."
                : "It writes this automation to the project's .mako/automations.json and turns it on, to run as its triggers say. Automations shows all it says."
              : "It writes this change to the project's .mako/automations.json. Automations shows what changes.",
        allow: want.change === "delete" ? "Delete" : want.change === "enable" ? "Turn on" : "Approve",
        keep: "Decline",
      }
    case "harness":
      return {
        title,
        description: localWords("on this Mac"),
        detail: want.action === "install" ? localWords("It installs this harness on this Mac, as Settings does.") : localWords("It updates this harness on this Mac, as Settings does. Sessions running on it keep their version until they restart."),
        allow: want.action === "install" ? "Install" : "Update",
        keep: "Not now",
      }
    case "restore":
      return { title, description: "back in the list", detail: "It comes back to the list as it was.", allow: "Restore", keep: "Leave it archived" }
    case "file":
      return { title, description: "as one of its Fins", detail: `It becomes one of ${want.name}'s Fins, history and all, and works under its rules. Undo takes it back out.`, allow: "File it", keep: "Keep it on its own" }
    case "unfile":
      return { title, description: "a Thread of its own again", detail: "It leaves the Thread it was filed under and keeps its history and reports.", allow: "Take it out", keep: "Keep it filed" }
    case "command":
      return {
        title,
        description: want.why,
        // Each command whole: a line cuts a long one, and nothing is allowed that its card doesn't show.
        detail: want.commands.map(({ command, passes, cwd }) => `${passes ? "Tried until it passes" : "Runs once"}, in ${cwd}:\n${command}`).join("\n\n"),
        allow: "Run it",
        keep: "Don't run it",
      }
    case "variables":
      return {
        title,
        description: want.why,
        // Where the values go is said beside the fields (`variablesDetail`), which load where they're drawn.
        detail: "",
        allow: "Provide",
        keep: "Not now",
      }
  }
}
