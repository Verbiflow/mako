# Switch accounts in a Thread

Open the account beside the model in the composer. Between turns, choose another signed-in account.
Only that Thread moves. The checkmark follows the binding its host saved. Its draft stays in the
composer. The switch sends no new prompt. A message waiting for usage follows the existing limit
recovery rules, so there is no need to type it again.

The next turn resumes the native session when the harness supports it. Otherwise the new session
receives the conversation history. The Thread keeps using the chosen account until you change it.

In an empty composer, the choice applies to the next new Thread of that harness. Settings lets you
choose the default for new Threads. Older Threads without a saved account follow that default
until you switch them. The menu identifies accounts by the harness's saved name internally,
so two sign-ins with the same email can have separate plans and meters.

On another device, the menu uses that device's own list when its listing identifies the owner
and the device reports a single default. A disconnected copy, a cloud machine without a device
catalog, or a harness that manages its own logins never offers the local computer's accounts.

## Verification

The scripted cases in `scripts/test-limit-back.ts` inspect launch admission, the native resume ID,
the history file in a handoff and the number of prompts. The later part of
`scripts/test-limit-notice-ui.mjs` checks the saved account in the mock desk and a draft kept
through a switch. `scripts/test-accounts-page.tsx` covers late catalog and meter replies.

## Model discovery

A Thread using a different account from the default asks for its models with the optional
fourth argument to `mako:harness-tuning`. The host checks that the named login is usable before
looking up its environment. Model lists for that account are cached separately and returned
only to the caller. A send that needs model validation uses the saved account too.

The original three arguments are unchanged when the caller has no separate account. The extra
argument is optional on the desk-to-host call. It changes no public API, link message or daemon
wire, and a host that rejects the extra argument cannot change the Thread's binding through this read.
