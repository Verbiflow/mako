# What an agent can change

A Thread can choose its own model within a list the person approves or propose a change. Its parent can retune a Fin. A sibling can share information. Reading a Thread, receiving a message or retaining its notes grants no authority to act for its owner.

| Request | Authority | When it takes effect |
| --- | --- | --- |
| `thread` with action `model` | The active agent picks one authorized catalog ID. Without delegation, only the person approves a proposal, even at full access. | On the next eligible message in that conversation. Approval sends nothing. |
| `agents_move` | The parent names its Fin. Its access, the Fin's pin and the destination's capabilities constrain the move. | Between turns. A same-harness retune keeps the session. Login changes have [separate rules](multiple-accounts.md). |
| `thread_move` | The caller's own Thread under [device move rules](device-network.md). The destination must accept it. | A worktree can hand off during a turn. A main checkout waits for the turn to end. |
| `mcp` | Thread scope affects its own launches. Broader scope follows the person's server policy. Only the person supplies credentials. | At launch. Wrapping a tool call in code keeps its caller and checks. |
| `agents_start`, context and forks | A brief starts a separate conversation. A reference grants the specified history. A fork takes a copy at its fork point. | The new Thread has its own identity. No approval transfers with a reference. |
| `agents_send`, `agents_report` and steering | Siblings exchange information. A Fin reports to its parent. The person can speak directly in any Thread. | Each message has its own receipt. Steering can enter a running turn where the harness supports it. |

## Proposing a model

For example, an agent can call `thread({action: "model", model: "model-id", clientKey: "review"})`. The result `asked` means the person has a decision to make. The agent finishes normally. A refusal or missing answer grants nothing.

The host checks the exact ID against the catalog, checks the account's launch settings at approval and records the decision with the conversation. The receipt is scoped to the source request, binding, harness, login, access mode and settings. The person can decline or stop. A queued message, an explicit selection, a changed scope, an uncertain turn or a missing catalog prevents application. API runs, encoded variants and incompatible options are unsupported.

The next ordinary message after successful completion consumes the decision in the journal write that accepts that message. A retry uses the original input fingerprint. Approval never starts or retries a turn. A restart retains the decision, but the host must still have a matching catalog to apply it. The harness may keep the selected model on later turns. Its own reports show what actually ran.

## Delegating model choice

On the desktop running the Thread, open the model picker and choose **Agent model choices**. Select the models and choose **Allow in this Thread**. Each Thread, including each Fin, needs its own permission. Opening or editing a list starts no work. The grant can survive a restart on the same device. Use **Revoke permission** in that menu to end it. Stop, a manual model sent with a message or a parent retune also clears it. Revoking leaves the current model in place.

The agent calls `thread({action: "model", clientKey: "list"})` to see the delegated IDs. It can select one with the same tool during a running turn. The result `selected` stages the choice for the next ordinary message after that turn finishes. An ID outside the list is refused. The host checks the grant again before submission, so a revoked choice cannot consume a mail receipt. If validation fails during delivery the message stays held. A lost response gives no authority to retry.

Delegation requires a signed-in desktop owner, a subscription with a known plan and a harness that confirms the active account. The grant binds to that owner, device, login, conversation, harness, binding, access mode and model options. The host verifies the exact model and checks known plan limits before sending. Usage varies by model. This adds no spending allowance or numeric budget, account fallback, access change, cross-device delegation or automatic follow-up turn. API runs and unknown billing routes are ineligible.
