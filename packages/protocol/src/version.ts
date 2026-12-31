import { z } from "zod"

/**
 * The version every envelope carries (`v` on operations, replies and events). Each side checks it exactly, so it
 * changes only when an envelope does; what a link adds goes in `LINK_VERSION`, which links negotiate.
 */
export const PROTOCOL_VERSION = 1

/**
 * The newest version of a runtime's link this build speaks, agreed at enrolment. 2 adds the runtime's `activity`
 * frame: whether it's working on a Thread, which keeps the Thread's machine running, and nothing else does. 3 adds
 * media (`media.ts`): live streams its clients watch, as binary messages beside the frames. 4 added a `listing` frame
 * keyed by cloud Thread, which a gateway takes and drops. 5 adds the runtime's `sessions` frame: its Sessions as the
 * account's list shows them, keyed by Mako's own IDs under the one-owner rule (`thread-listing.ts`). 6 lets a `sessions` row name its native
 * session, and list one Mako hasn't opened (a terminal's), with how its owner opens it. 7 adds `port-open`: a request to
 * an app the runtime serves on one of its ports, answered on a media stream (`ports.ts`). 8 adds `going-quiet`: the runtime
 * says it's going away on purpose (sleep, quit, sign-out) before it goes. 9 numbers what a runtime sends of a watched
 * conversation (`live`'s `n`), so a gateway takes a resend once and says on a new link what it last relayed (`watch`'s
 * `after`), and lets `live` carry a trace (`correlationId`) and `sessions` say when each row changed and when it was
 * reported (`changedAt`, `reportedAt`). 10 lets a `sessions` row say what a waiting Session waits on the person for
 * (`waitingFor`: an approval, a question, or anything else). 11 lets a `sessions` row say that its Thread is on its way
 * between a device and the cloud, and how far (`move`). 12 lets a `sessions` row say what its owner's rail shows of it:
 * the project it's filed under and what that project has checked out (`project`), the worktree branch it works on
 * (`worktree`), the agents it ran in before (`lineage`), and the background work it waits on (`background`). 13 lets
 * a runtime write live updates in the compact form where every reader reads it (`live-form.ts`): `watch` says the form
 * each watched conversation's readers read (`forms`), `live-form` says it of a Thread's, and `live` and `event` say the
 * form an update is in (`form`). 14 lets a `sessions` row say when the person last sent its Session a message, from any
 * device (`promptedAt`), which every rail orders its projects by, and that another app has a session Mako hasn't opened
 * open (`openElsewhere`). 15 adds SSH to a cloud Thread's machine (`ssh.ts`): `ssh-open` and `ssh-opened`, binary
 * messages from the gateway, and the runtime's `media-ack` for what it took of them. 16 lets a `sessions` row say its
 * folder's origin on GitHub and the branch it pushes to (`repository`), which a Session continued in the cloud while
 * its owner is off clones (`continues.ts`), and says a runtime that agreed it takes such a continue back as a move when
 * it returns. 17 lets a `sessions` row say the Session it was forked from (`forkOf`). 18 lets a `sessions` row say
 * what one of its Session's Fins asks the person (`asking`), which the row waits on, and where the Session stands
 * under it. 19 lets a `sessions` row say its Session's Fins (`fins`): every device shows an Apex's tree as its owner
 * does. 20 lets a row's Fins say all their selectors read of them (`FIN_STATES_VERSION`). 21 takes `borrow` frames,
 * what the runtime's Thread borrows as it changes. 22 lets a `sessions` row say its Session's place among its
 * Thread's Sessions (`order`, `SESSION_ORDER_VERSION`). 23 takes a device runtime's `advertise`: what it can serve
 * and its room. 24 carries the sessions a device lends: `source-ask`, `lent` and `lent-ended` to it, and its
 * `lease-beat`. 25 says the gateway takes a project folder Thread's `project` in a device's quiet note
 * (`QUIET_PROJECT_LINK_VERSION`). 26 says it takes a project folder Thread's other repositories there too
 * (`others`, `QUIET_OTHERS_LINK_VERSION`), and the device folder its project worktree mirrors (`projectFrom`,
 * `QUIET_PROJECT_FROM_LINK_VERSION`). 27 lets a `live` frame be `ephemeral`: the gateway passes it to the conversation's
 watchers who said they read such frames and keeps nothing of it (`EPHEMERAL_LIVE_VERSION`). 28 adds `passing`: the same
 for a Thread the runtime runs, to that Thread's readers who read such frames, never into its log
 (`PASSING_THREAD_VERSION`). 29 lets a `sessions` row say what the person marked its Thread with: where its work
 stands (`workStatus`, since `workStatusAt`) and that it's to be read again (`markedUnread`, `THREAD_MARKS_VERSION`).
 30 says the gateway holds a Fin's reports for its Apex's Session, wherever that runs (`tree-notices.ts`,
 `TREE_NOTICES_LINK_VERSION`). 31 lets a `sessions` row say its deliberate Apex: its name, what it covers, when the
 person last read its digest and its plan (`apex`, `APEX_LISTED_VERSION`), so every device shows it while its owner is
 off. 32 lets a borrower be a Thread in no project, in a `source-ask` or `lent` frame
 (`PROJECTLESS_BORROWER_LINK_VERSION`). 33 lets a `borrow` frame's push be `grants`: a grant reaching the Thread
 changed (`GRANTS_PUSH_LINK_VERSION`). 34 lets a listed Apex say its whole description, what it covers and doesn't
 * below its line (`description`, `APEX_DESCRIPTION_VERSION`). 35 lets a host post mail from one of its Apexes to another's
 * Session for the account to hold and deliver (`apex-mail.ts`, `APEX_MAIL_LINK_VERSION`). 36 lets an Apex move to the
 * cloud with its tree: its machine reads a carry's tree, and the account delivers its Fins' notices to that machine
 * (`APEX_TREE_MOVE_LINK_VERSION`). 37 lets an Apex in the cloud act as one on a device does: its machine reads the
 * account's Apexes, and the account relays its calls to the Fins it placed on a device to that device's host, which takes
 * them from the account for that Apex alone (`apex-cloud.ts`); and every host lands on a base one at a time across the
 * account (`land-lease.ts`, `APEX_CLOUD_CONTROL_LINK_VERSION`). 38 lets a cloud Thread use the person's devices: its
 * machine reads the account's devices, and the account relays its control operations to a device's host, which takes
 * them from the account for that cloud Thread alone (`device-control.ts`, `DEVICE_CONTROL_LINK_VERSION`). 39 says a machine goes on with a turn that ran as its
 * device's cloud checkpoint was taken, as a lost machine's turn goes on (`machine-lost`), when a continue carries one
 * (`LOST_TURN_LINK_VERSION`). 40 adds device operation receipts (`DEVICE_OPERATIONS_LINK_VERSION`). 41 adds a shared MCP call
 * on a paired desktop (`DEVICE_MCP_LINK_VERSION`). 42 carries the display revision of a journal on its
 * Session row (`DISPLAY_REVISION_VERSION`). 43 carries the project's identity on a Session row's project
 * (`PROJECT_IDENTITY_VERSION`), so every device files it under the same project. 44 lets the gateway open a WebSocket
 * to a device's shared port (`port-socket`, `PORT_SOCKET_LINK_VERSION`), so a phone's page keeps its live updates.
 * 45 carries live forms 3 and 4 (`BASE_PATCH_LIVE_VERSION`, in `live-form.ts`, which a window reads without zod). 46 carries
 * completion proposals and explicit Done requests (`TIDY_VERSION`). 47 lets a device whose Thread's folder no machine
 * can make name the machine's folders and its own, a Windows one too, in a quiet note and a cloud checkpoint
 * (`CLOUD_PLACE_LINK_VERSION`), to a gateway that says it continues from them (`cloudPlace`).
 * 48 carries live action patches when every watcher reads them.
 * Every envelope stays at `PROTOCOL_VERSION` on every link version.
 */
export const LINK_VERSION = 48

/** Link 46 carries completion proposals and explicit Done requests. */
export const TIDY_VERSION = 46
/** The first link version a gateway may send `port-socket` and a WebSocket's messages on (`ports.ts`). */
export const PORT_SOCKET_LINK_VERSION = 44
export const PROJECT_IDENTITY_VERSION = 43
export const DISPLAY_REVISION_VERSION = 42
export const DEVICE_MCP_LINK_VERSION = 41

/** A device that understands a signed operation ticket, a deadline and a receipt lookup. */
export const DEVICE_OPERATIONS_LINK_VERSION = 40

/** The first link version a runtime may send `activity` on; a gateway that agreed less never sees one. */
export const ACTIVITY_VERSION = 2

/** The first link version a gateway may ask a runtime for media on; a runtime that agreed less is never asked. */
export const MEDIA_VERSION = 3

/** The first link version a runtime may send `sessions` on; a gateway that agreed less never sees one. */
export const SESSIONS_VERSION = 5

/** The first link version a `sessions` row may carry `nativeId` and `capture` on: a gateway that agreed less refuses them. */
export const NATIVE_SESSIONS_VERSION = 6

/** The first link version a gateway may send `port-open` on; a runtime that agreed less is never asked. */
export const PORTS_VERSION = 7

/** The first link version a runtime may send `going-quiet` on; a gateway that agreed less never sees one. */
export const QUIET_VERSION = 8

/**
 * The first link version whose `live` frames carry the runtime's number (`n`) and a trace, whose `watch` says what was
 * last relayed of each conversation (`after`), and whose `sessions` rows say when they changed (`changedAt`) and when the
 * report went (`reportedAt`). A gateway that agreed less refuses all four.
 */
export const NUMBERED_LIVE_VERSION = 9

/** The first link version whose `sessions` rows say what a waiting Session waits on (`waitingFor`); a gateway that agreed less refuses it. */
export const WAITING_FOR_VERSION = 10

/** The first link version whose `sessions` rows say a Thread on its way between a device and the cloud (`move`); a gateway that agreed less refuses it. */
export const MOVES_VERSION = 11

/**
 * The first link version whose `sessions` rows say what their owner's rail shows of them (`project`, `worktree`,
 * `lineage`, `background`); a gateway that agreed less refuses them.
 */
export const RAIL_VERSION = 12

/**
 * The first link version whose `watch` says the live form each watched conversation's readers read (`forms`), whose
 * gateway says a Thread's (`live-form`), and whose `live` and `event` say the form an update is in (`form`). A runtime
 * on a link that agreed less is told neither, so it writes form 1 alone, which every reader reads.
 */
export const COMPACT_LIVE_VERSION = 13

/**
 * The first link version whose `sessions` rows say when the person last sent them a message (`promptedAt`) and that
 * another app has them open (`openElsewhere`); a gateway that agreed less refuses both.
 */
export const PROMPTED_VERSION = 14

/** The first link version a gateway may send `ssh-open` and binary messages on; a runtime that agreed less is never asked. */
export const SSH_VERSION = 15

/**
 * The first link version whose `sessions` rows may say their `repository`, and whose runtime takes a Thread the account
 * continued in the cloud while it was off as moved when it's back (`continues.ts`): a device on a link that agreed less
 * isn't offered for a continue, and its gateway refuses the field.
 */
export const CONTINUE_VERSION = 16

/** The first link version whose `sessions` rows may say the Session they were forked from (`forkOf`); a gateway that agreed less refuses it. */
export const FORKS_VERSION = 17

/**
 * The first link version whose `sessions` rows may say what a Session's Fin asks the person (`asking`): a link that
 * agreed less hears the row as it stands under the ask, and none of it.
 */
export const ASKING_VERSION = 18

/**
 * The first link version whose `sessions` rows may say their Session's Fins (`fins`): a link that agreed less hears the
 * row without them, as before.
 */
export const FINS_VERSION = 19

/**
 * The first link version whose `sessions` rows may say all of a Fin's state: `refused`, `apexStopped`, `answered`,
 * `unfinished`, and what an idle one waits on (`waitingOn`, `since`). A gateway that agreed 19 refuses a row saying any
 * of them, so it hears each Fin as 19 knew it.
 */
export const FIN_STATES_VERSION = 20

/**
 * The first link version that takes `borrow` frames: what the runtime's Thread borrows changed (`borrow.ts`'s pushes),
 * said as it changes. A link that agreed less reads the same pushes by asking for them.
 */
export const BORROW_LINK_VERSION = 21

/**
 * The first link version whose `sessions` rows may say their Session's place in its Thread (`order`). A gateway that
 * agreed 21 or before refuses a row saying it, so such a gateway hears the row without, and a device showing that
 * Thread ranks its rows as it did before: the first listed first.
 */
export const SESSION_ORDER_VERSION = 22

/**
 * The first link version a device's runtime may send `advertise` on: its capabilities and slots as it probed them
 * (`borrow.ts`), on enrolment, on each change and hourly. A gateway that agreed less hears none, and routes nothing to it.
 */
export const ADVERTISE_LINK_VERSION = 23

/**
 * The first link version that carries the sessions a device lends (`borrow.ts`): what it's asked as a source, the leases
 * it serves as they're issued and end, and its heartbeats for them. A device on an older link answers asks by polling
 * for them, and serves no session, since nothing could keep one alive.
 */
export const LEND_LINK_VERSION = 24

/**
 * The first link version whose gateway takes a quiet note's Thread naming its `project` (`handoff.ts`), where its
 * Sessions open on the machine. Nothing on the link itself changes: the note goes over HTTP, and a gateway before it
 * refuses a note carrying one (its schema is strict), so a device sends it only once its link agreed this.
 */
export const QUIET_PROJECT_LINK_VERSION = 25

/**
 * The first link version whose gateway takes a quiet note's Thread naming its project folder's other repositories, each
 * with its checkpoint (`others`, `handoff.ts`). As with `project`, nothing on the link changes, and a gateway before it
 * refuses a note carrying them, so a device sends them only once its link agreed this.
 */
export const QUIET_OTHERS_LINK_VERSION = 26

/**
 * The first link version whose gateway takes a quiet note's Thread naming the device folder its `project` mirrors
 * (`projectFrom`, `handoff.ts`), where it places each Session by its path from there. A gateway before it refuses a note
 * carrying one, and places every Session outside the standby's folder at `project` itself.
 */
export const QUIET_PROJECT_FROM_LINK_VERSION = 26

/**
 * The first link version whose gateway can be told of a Thread in a folder no machine can make (a Windows one, or one
 * outside a home folder), at the folders its device names on the machine: `project`, `folder` and each Session's there
 * (`QuietSessionSchema`), and `projectFrom` the device's own, which may be a Windows path (`QuietProjectFromSchema`). A
 * gateway before it refuses a note or a cloud checkpoint with a Windows one, so a device names such a Thread's places
 * only once its link agreed this and the gateway says it continues from them (`enrolled`'s `cloudPlace`): the version
 * alone says only that it can read them.
 */
export const CLOUD_PLACE_LINK_VERSION = 47

/**
 * The first link version whose gateway takes an `ephemeral` live frame: a watched conversation's passing state (a
 * running call's steps), relayed to its current watchers that read such frames (`EPHEMERAL_PARAM`) as an `ephemeral`
 * frame, unnumbered, and never kept in its stream's tail, so it can't push a kept update out of it. A runtime on an
 * older link sends none: such a gateway would number and keep it as any update.
 */
export const EPHEMERAL_LIVE_VERSION = 27

/**
 * The first link version whose gateway takes a runtime's `passing` frame: a Thread's passing state (a running call's
 * steps, an app's hint), relayed to the Thread's current readers that read such frames (`EPHEMERAL_PARAM`) as an
 * `ephemeral` frame, under the runtime's generation for it, and never written into the Thread's log. A runtime on an
 * older link sends none: the only way into a Thread then is its log, which keeps everything.
 */
export const PASSING_THREAD_VERSION = 28

/**
 * The first link version whose gateway takes a `sessions` row's Thread marks (`workStatus`, `workStatusAt`,
 * `markedUnread`): a gateway that agreed less gets the row without them, and its devices show no status.
 */
export const THREAD_MARKS_VERSION = 29

/**
 * The first link version whose gateway takes a Fin's report as a notice it holds for the Apex's Session
 * (`tree-notices.ts`). Nothing on the link itself changes: a notice is posted over HTTP, which a gateway before this
 * has no path for, so a Fin's host posts one only once its link agreed this. Whether the Apex's host takes a notice
 * from the account is its own word, in what it advertises (`TREE_NOTICES_CAPABILITY`).
 */
export const TREE_NOTICES_LINK_VERSION = 30

/**
 * The first link version whose gateway takes a `sessions` row's deliberate Apex (`apex`, `ListedApexSchema`): a gateway
 * that agreed less gets the row without it, and its devices read the Apex from its owner while that answers.
 */
export const APEX_LISTED_VERSION = 31

/**
 * The first link version whose device reads a borrower with no project (a cloud Thread in no repository, `borrow.ts`)
 * in a `source-ask` or `lent` frame. A gateway sends a device that agreed less no frame naming one: that device's
 * parser required a project, and a frame it can't read is no answer. Its reads over HTTP say it with `PROJECTLESS_READER`.
 */
export const PROJECTLESS_BORROWER_LINK_VERSION = 32

/**
 * The first link version whose runtime reads a `borrow` frame pushing `grants` (`borrow.ts`): a grant reaching one of
 * its Threads was given, changed or taken back. A gateway sends a runtime that agreed less no such frame, which its
 * parser would refuse; that runtime's Thread finds the push among its pushes when it next asks for them.
 */
export const GRANTS_PUSH_LINK_VERSION = 33

/**
 * The first link version whose gateway takes a listed Apex's whole description (`ListedApexSchema.description`): a
 * gateway that agreed less gets the Apex with its first line alone (`purpose`), as before.
 */
export const APEX_DESCRIPTION_VERSION = 34

/**
 * The first link version whose gateway holds mail between Apexes (`apex-mail.ts`). Nothing on the link itself changes:
 * mail is posted over HTTP, which a gateway before this has no path for, so a host posts it only once its link agreed
 * this. Whether a host takes mail from the account is its own word, in what it advertises (`APEX_MAIL_CAPABILITY`).
 */
export const APEX_MAIL_LINK_VERSION = 35

/**
 * The first link version whose cloud takes an Apex with its tree (`MoveCarry.tree`, `treeCut`'s `carries`): its
 * machines read the records of the Fins a moving Apex leads, and the account delivers those Fins' notices to the
 * machine that runs the Apex's Session now. A device whose link agreed less keeps an Apex with open Fins where it is.
 * The Thread's object holds a notice for a machine whose link agreed less, which can't read one.
 */
export const APEX_TREE_MOVE_LINK_VERSION = 36

/**
 * The first link version whose account serves an Apex that runs in the cloud as a device serves one, and holds the land
 * lease (`apex-cloud.ts`, `land-lease.ts`). The account relays a cloud Apex's call for a Fin it placed on a device only
 * to a device whose link agreed this, which takes it (`APEX_FIN_CALL_OP`); a device whose link agreed less is never sent
 * one, and its Fins answer that their Mako is too old. A device takes its turn at a base from the account only once its
 * link agreed this, and keeps its own lease before. A machine reads both over HTTP, which an older gateway has no path
 * for (404): it then does what it did before.
 */
export const APEX_CLOUD_CONTROL_LINK_VERSION = 37

/**
 * The first link version whose device takes a cloud Thread's control operation from the account
 * (`device-control.ts`): the account relays one only to a device whose link agreed this, and says `unsupported` of any
 * other. A machine reads the devices and posts over HTTP, which an older gateway has no path for (404).
 */
export const DEVICE_CONTROL_LINK_VERSION = 38

/**
 * The first link version whose machine continues a turn a continue carries from a device's cloud checkpoint
 * (`@mako/protocol/device-checkpoints`) as a lost machine's turn: `mako:live-continue-turn` with `machine-lost`, the
 * agent told the last step may not have finished. An account hands a machine whose image speaks less such a turn as a
 * handoff's (`handed-off`), the one reason its host takes there.
 */
export const LOST_TURN_LINK_VERSION = 39

/**
 * The link versions this build can speak. A gateway keeps older versions working for runtimes that wake
 * weeks after they paused; raise `min` only when no supported runtime needs the old one.
 */
export const SUPPORTED_VERSIONS = { min: 1, max: LINK_VERSION } as const

export const VersionRangeSchema = z.lazy(() => z
  .object({
    min: z.number().int().positive(),
    max: z.number().int().positive(),
  })
  .strict()
  .refine((range) => range.min <= range.max, "min is above max"))

export type VersionRange = z.infer<typeof VersionRangeSchema>

/** The highest version both sides speak, or null when the ranges don't meet. */
export function negotiate(
  ours: VersionRange,
  theirs: VersionRange
): number | null {
  const version = Math.min(ours.max, theirs.max)
  return version >= Math.max(ours.min, theirs.min) ? version : null
}
