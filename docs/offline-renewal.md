# Offline renewal for shared agent accounts

On the device where you added the account, open **Settings → Devices & sync → Agent sign-ins**.
Turn on **Share agent accounts** to share sign-ins with your other devices. Each device still chooses
which account it uses. Sharing alone leaves offline renewal off.

**Offline renewal** lists eligible accounts on this device. Turn on the switch beside the account you
want to keep available while this device is offline. Mako’s service stores the refresh token and takes
over renewal for that account. You can use this with or without cloud Threads. A sign-in shared by
another device, a saved API key or an account without a supported renewal grant has no switch here.

Turning off renewal may mean signing in again on this device. If **Sign in again** appears, it opens
Accounts and starts sign-in for that specific login. After signing in, check the switch for the new
login. A previous approval does not authorize a replacement login.

## How Settings applies a choice

The host supplies the eligible rows and a separate opaque approval for each login. Settings uses the
harness and account name to look up the label in Accounts. Only the approval and the requested switch
value go back to the host. The enrollment, credentials and choice must still match there.

Until Mako confirms a change, Settings replaces the switch with a waiting message.
Choose **Cancel request** to withdraw an unconfirmed request to start renewal. While a request
to stop renewal is pending, the service may still renew the account. A connection failure prompts a
read of the saved choice without repeating the request. A pending choice can appear alongside **Sign
in again** and remains pending until the host confirms the outcome.

A newer sign-in report supersedes a pending response. Changing
devices or signing out clears the previous enrollment’s rows. If a change cannot be confirmed, check
the current switch in Devices & sync before deciding whether to try again.
