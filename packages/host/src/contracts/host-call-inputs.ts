// Generated from host handler parameter types by scripts/generate-host-inputs.mjs.
// Regenerate after changing a handler's arguments; never edit this table by hand.
import { z } from "zod"

/** Argument schemas more than one call takes, each written once. */
const sharedInput1 = () =>
  z.union([
    z.object({ kind: z.literal("agent"), session: z.string() }),
    z.object({ kind: z.literal("person") }),
    z.object({
      kind: z.literal("apex"),
      device: z.string(),
      thread: z.string(),
      session: z.string(),
      conversation: z.string().optional(),
      access: z.union([
        z.literal("ask"),
        z.literal("auto"),
        z.literal("full"),
        z.literal("deny"),
        z.literal("plan"),
        z.literal("edits"),
        z.literal("chat"),
      ]),
      forwards: z.string().optional(),
      epoch: z.number().optional(),
      records: z.literal(true).optional(),
      auth: z
        .object({
          v: z.union([z.literal(1), z.literal(2)]),
          cert: z.object({
            kind: z.literal("runner"),
            v: z.union([z.literal(1), z.literal(2)]),
            env: z.string(),
            account: z.string(),
            issuer: z.union([
              z.object({ kind: z.literal("platform"), key: z.string() }),
              z.object({
                kind: z.literal("device"),
                key: z.string(),
                device: z.string(),
              }),
            ]),
            runner: z.string(),
            at: z.number(),
            expires: z.number(),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            runnerMldsa: z.string().optional(),
            thread: z.string().optional(),
            apex: z.string().optional(),
            machine: z.string().optional(),
          }),
          req: z.object({
            device: z.string(),
            thread: z.string(),
            action: z.string(),
            digest: z.string(),
            nonce: z.string(),
            at: z.number(),
            apex: z.string().optional(),
          }),
          sig: z.union([
            z.string(),
            z.object({ p256: z.string(), mldsa: z.string() }),
          ]),
          grant: z
            .object({
              kind: z.literal("grant"),
              v: z.union([z.literal(1), z.literal(2)]),
              id: z.string(),
              env: z.string(),
              account: z.string(),
              device: z.string(),
              key: z.string(),
              scope: z.union([
                z.object({
                  kind: z.literal("thread"),
                  thread: z.string(),
                  label: z.string(),
                }),
                z.object({
                  kind: z.literal("apex"),
                  apex: z.string(),
                  label: z.string(),
                }),
              ]),
              caps: z.array(
                z.union([
                  z.literal("run"),
                  z.literal("files"),
                  z.literal("computer"),
                  z.literal("ports"),
                  z.literal("sign-ins"),
                ])
              ),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              renews: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
      hybrid: z
        .object({
          v: z.union([z.literal(1), z.literal(2)]),
          cert: z.object({
            kind: z.literal("runner"),
            v: z.union([z.literal(1), z.literal(2)]),
            env: z.string(),
            account: z.string(),
            issuer: z.union([
              z.object({ kind: z.literal("platform"), key: z.string() }),
              z.object({
                kind: z.literal("device"),
                key: z.string(),
                device: z.string(),
              }),
            ]),
            runner: z.string(),
            at: z.number(),
            expires: z.number(),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            runnerMldsa: z.string().optional(),
            thread: z.string().optional(),
            apex: z.string().optional(),
            machine: z.string().optional(),
          }),
          req: z.object({
            device: z.string(),
            thread: z.string(),
            action: z.string(),
            digest: z.string(),
            nonce: z.string(),
            at: z.number(),
            apex: z.string().optional(),
          }),
          sig: z.union([
            z.string(),
            z.object({ p256: z.string(), mldsa: z.string() }),
          ]),
          grant: z
            .object({
              kind: z.literal("grant"),
              v: z.union([z.literal(1), z.literal(2)]),
              id: z.string(),
              env: z.string(),
              account: z.string(),
              device: z.string(),
              key: z.string(),
              scope: z.union([
                z.object({
                  kind: z.literal("thread"),
                  thread: z.string(),
                  label: z.string(),
                }),
                z.object({
                  kind: z.literal("apex"),
                  apex: z.string(),
                  label: z.string(),
                }),
              ]),
              caps: z.array(
                z.union([
                  z.literal("run"),
                  z.literal("files"),
                  z.literal("computer"),
                  z.literal("ports"),
                  z.literal("sign-ins"),
                ])
              ),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              renews: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    }),
  ])
const sharedInput2 = () =>
  z.object({
    liveId: z.string().min(1).max(200).optional(),
    threadPath: z.string().min(1).max(16_384).optional(),
    asOf: z.number().int().nonnegative().max(8_640_000_000_000_000).optional(),
  })
const sharedInput3 = () =>
  z.union([
    z.object({
      kind: z.literal("aws"),
      roleArn: z.string(),
      scope: z.object({
        projects: z.array(z.string()).optional(),
        apexes: z.array(z.string()).optional(),
      }),
      region: z.string().optional(),
    }),
    z.object({
      kind: z.literal("gcp"),
      provider: z.string(),
      scope: z.object({
        projects: z.array(z.string()).optional(),
        apexes: z.array(z.string()).optional(),
      }),
      serviceAccount: z.string().optional(),
      projectId: z.string().optional(),
    }),
    z.object({
      kind: z.literal("azure"),
      tenantId: z.string(),
      clientId: z.string(),
      scope: z.object({
        projects: z.array(z.string()).optional(),
        apexes: z.array(z.string()).optional(),
      }),
      subscriptionId: z.string().optional(),
    }),
    z.object({
      kind: z.literal("vault"),
      address: z.string(),
      role: z.string(),
      scope: z.object({
        projects: z.array(z.string()).optional(),
        apexes: z.array(z.string()).optional(),
      }),
      mount: z.string().optional(),
      namespace: z.string().optional(),
      audience: z.string().optional(),
    }),
    z.object({
      kind: z.literal("oidc"),
      audience: z.string(),
      scope: z.object({
        projects: z.array(z.string()).optional(),
        apexes: z.array(z.string()).optional(),
      }),
    }),
  ])
const sharedInput4 = () =>
  z.union([
    z.object({ action: z.literal("start"), harness: z.string() }),
    z.object({ action: z.literal("code"), id: z.string(), code: z.string() }),
    z.object({ action: z.literal("cancel"), id: z.string() }),
    z.object({
      action: z.literal("use"),
      harness: z.string(),
      name: z.string(),
    }),
  ])
const sharedInput5 = () =>
  z.union([
    z.object({
      id: z.string(),
      target: z.object({ browser: z.string(), tab: z.string() }),
    }),
    z.object({ id: z.string(), conversation: z.string(), source: z.string() }),
  ])
const sharedInput6 = () =>
  z
    .array(
      z.object({
        name: z.string(),
        mimeType: z.string(),
        size: z.number().optional(),
        data: z.string().optional(),
        path: z.string().optional(),
        inlineImage: z.literal(true).optional(),
        upload: z.string().optional(),
      })
    )
    .optional()
const sharedInput7 = () =>
  z.object({
    requestId: z.string(),
    expectedText: z.string(),
    change: z.union([
      z.object({
        kind: z.literal("edit"),
        text: z.string(),
        attachments: z
          .array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number().optional(),
              data: z.string().optional(),
              path: z.string().optional(),
              inlineImage: z.literal(true).optional(),
              upload: z.string().optional(),
            })
          )
          .optional(),
      }),
      z.object({ kind: z.literal("remove") }),
      z.object({ kind: z.literal("pause") }),
      z.object({ kind: z.literal("resume") }),
      z.object({ kind: z.literal("at"), at: z.number() }),
    ]),
  })
const sharedInput8 = () =>
  z
    .array(
      z.object({
        callId: z.string().min(1).max(512),
        path: z
          .string()
          .min(2)
          .max(4_096)
          .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/),
        evidence: z.enum(["shown", "produced", "wrote", "named", "embedded"]),
        startedAt: z
          .number()
          .int()
          .nonnegative()
          .max(8_640_000_000_000_000)
          .optional(),
        endedAt: z
          .number()
          .int()
          .nonnegative()
          .max(8_640_000_000_000_000)
          .optional(),
        digest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        pageDigest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
    )
    .max(200)
const sharedInput9 = () =>
  z.union([
    z.object({
      kind: z.literal("create"),
      sourceId: z.string(),
      draft: z.union([
        z.object({
          kind: z.literal("hook"),
          event: z.string(),
          matcher: z.string().optional(),
          type: z.string(),
          run: z.string(),
          timeout: z.number().optional(),
        }),
        z.object({
          kind: z.literal("command"),
          invocation: z.string(),
          text: z.string(),
        }),
        z.object({
          kind: z.literal("module"),
          name: z.string(),
          text: z.string(),
        }),
      ]),
    }),
    z.object({
      kind: z.literal("edit"),
      entryId: z.string(),
      draft: z.union([
        z.object({
          kind: z.literal("hook"),
          event: z.string(),
          matcher: z.string().optional(),
          type: z.string(),
          run: z.string(),
          timeout: z.number().optional(),
        }),
        z.object({
          kind: z.literal("command"),
          invocation: z.string(),
          text: z.string(),
        }),
        z.object({
          kind: z.literal("module"),
          name: z.string(),
          text: z.string(),
        }),
      ]),
    }),
    z.object({
      kind: z.literal("enable"),
      entryId: z.string(),
      enabled: z.boolean(),
    }),
    z.object({ kind: z.literal("remove"), entryId: z.string() }),
    z.object({ kind: z.literal("trust"), entryId: z.string() }),
  ])
const sharedInput10 = () =>
  z.object({
    source: z.object({
      account: z.string(),
      device: z.string(),
      generation: z.number(),
      session: z.string(),
      thread: z.string(),
      conversation: z.string(),
    }),
    folder: z.string(),
  })
const sharedInput11 = () =>
  z.array(
    z.union([
      z.object({ t: z.literal("move"), x: z.number(), y: z.number() }),
      z.object({ t: z.literal("nudge"), dx: z.number(), dy: z.number() }),
      z.object({ t: z.literal("down"), b: z.number() }),
      z.object({ t: z.literal("up"), b: z.number() }),
      z.object({ t: z.literal("wheel"), dx: z.number(), dy: z.number() }),
      z.object({ t: z.literal("key"), code: z.string(), down: z.boolean() }),
      z.object({ t: z.literal("text"), text: z.string() }),
    ])
  )
const sharedInput12 = () =>
  z.union([
    z.object({
      kind: z.literal("agent"),
      session: z.string(),
      via: z.object({ from: z.string() }).optional(),
      agent: z
        .object({
          thread: z.string(),
          session: z.string(),
          conversation: z.string().optional(),
          folder: z.string(),
          project: z.string().optional(),
          title: z.string().optional(),
        })
        .optional(),
    }),
    z.object({
      kind: z.literal("person"),
      via: z.object({ from: z.string() }).optional(),
    }),
  ])

const inputs = {
  "mako:abort": () => z.tuple([]),
  "mako:access-adopt": () => z.tuple([z.record(z.string(), z.string())]),
  "mako:access-choices": () => z.tuple([]),
  "mako:access-choose": () => z.tuple([z.string(), z.string()]),
  "mako:account-add-key": () => z.tuple([z.string(), z.string()]),
  "mako:account-capture": () => z.tuple([z.string(), z.string()]),
  "mako:account-check-key": () => z.tuple([z.string(), z.string()]),
  "mako:account-cooldowns": () => z.tuple([z.string(), z.string()]),
  "mako:account-keep": () => z.tuple([z.string(), z.string()]),
  "mako:account-kind-login-start": () =>
    z.tuple([
      z.string(),
      z.object({ id: z.string(), fields: z.record(z.string(), z.string()) }),
    ]),
  "mako:account-login-cancel": () => z.tuple([z.string()]),
  "mako:account-login-code": () => z.tuple([z.string(), z.string()]),
  "mako:account-login-start": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:account-login-wait": () => z.tuple([z.string()]),
  "mako:account-removal-plan": () => z.tuple([z.string(), z.string()]),
  "mako:account-remove": () => z.tuple([z.string(), z.string()]),
  "mako:account-reset": () =>
    z.tuple([z.string(), z.string(), z.string(), z.string().optional()]),
  "mako:account-select": () =>
    z.tuple([z.string(), z.union([z.null(), z.string()])]),
  "mako:account-thread-index": () =>
    z.tuple([
      z.object({
        device: z.string().optional(),
        parent: z.string().optional(),
        text: z.string().optional(),
        since: z.number().optional(),
        project: z.string().optional(),
        before: z
          .object({ activity: z.number(), thread: z.string() })
          .optional(),
      }),
    ]),
  "mako:account-usage": () => z.tuple([z.string(), z.string()]),
  "mako:account-usage-places": () => z.tuple([]),
  "mako:accounts": () => z.tuple([z.string().optional()]),
  "mako:activate-tab": () => z.tuple([z.string()]),
  "mako:agent-ask-answer": () => z.tuple([z.string(), z.string(), z.boolean()]),
  "mako:agents-account-room": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:agents-answer": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        to: z.string(),
        ask: z.string().optional(),
        answer: z.string().optional(),
        allow: z.boolean().optional(),
        person: z.boolean().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:agents-back-place": () => z.tuple([z.string()]),
  "mako:agents-cancel": () =>
    z.tuple([
      z.object({
        version: z.number(),
        op: z.string(),
        parent: z.object({
          device: z.string(),
          thread: z.string(),
          session: z.string(),
          conversation: z.string().optional(),
          access: z.union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("deny"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ]),
        }),
        reason: z.string().optional(),
        auth: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        hybrid: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    ]),
  "mako:agents-capabilities": () => z.tuple([]),
  "mako:agents-continue-at": () =>
    z.tuple([z.string(), z.string(), z.string().optional()]),
  "mako:agents-continue-next": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .object({
          notice: z.string().min(1).max(600),
          place: z.string().min(1).max(1200),
          waits: z
            .array(
              z.object({
                thread: z.string().uuid(),
                request: z.string().uuid(),
              })
            )
            .min(1)
            .max(64),
        })
        .optional(),
    ]),
  "mako:agents-diagnostics": () => z.tuple([]),
  "mako:agents-direct": () =>
    z.tuple([
      z.string(),
      z.object({
        exchange: z
          .object({ group: z.string(), replyTo: z.string().optional() })
          .optional(),
        to: z.string(),
        request: z.string(),
        text: z.string(),
        attachments: z
          .array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number().optional(),
              data: z.string().optional(),
              path: z.string().optional(),
              inlineImage: z.literal(true).optional(),
              upload: z.string().optional(),
            })
          )
          .optional(),
      }),
    ]),
  "mako:agents-first": () => z.tuple([z.string(), z.string()]),
  "mako:agents-go-back": () => z.tuple([z.string()]),
  "mako:agents-land-cancel": () => z.tuple([z.string(), z.string()]),
  "mako:agents-limit-places": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:agents-link": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        session: z.string(),
        harness: z.string(),
        pid: z.number().optional(),
        name: z.string().optional(),
        role: z
          .union([
            z.literal("lead"),
            z.literal("worker"),
            z.literal("reviewer"),
            z.literal("verifier"),
            z.literal("researcher"),
          ])
          .optional(),
      }),
    ]),
  "mako:agents-list": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        presentation: z
          .union([z.literal("full"), z.literal("summary")])
          .optional(),
        scope: z
          .union([
            z.literal("children"),
            z.literal("tree"),
            z.literal("shiver"),
            z.literal("apexes"),
            z.literal("threads"),
            z.literal("all"),
            z.literal("crew"),
          ])
          .optional(),
        query: z.string().optional(),
        since: z.string().optional(),
        ended: z.boolean().optional(),
      }),
    ]),
  "mako:agents-move": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        child: z.string().optional(),
        all: z.boolean().optional(),
        harness: z.string(),
        account: z.string().optional(),
        model: z.string().optional(),
        reasoning: z.string().optional(),
        fast: z.boolean().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:agents-next-place": () => z.tuple([z.string(), z.string().optional()]),
  "mako:agents-notice": () =>
    z.tuple([
      z.object({
        op: z.string().optional(),
        from: z
          .object({
            op: z.string().optional(),
            place: z.union([
              z.object({
                kind: z.literal("cloud"),
                thread: z.string(),
                machine: z.string(),
                generation: z.number(),
              }),
              z.object({ kind: z.literal("device"), device: z.string() }),
            ]),
            seq: z.number(),
            at: z.number(),
          })
          .optional(),
        id: z.string(),
        parent: z.object({ thread: z.string(), session: z.string() }),
        child: z.string(),
        report: z.object({
          id: z.string(),
          child: z.string(),
          status: z.union([
            z.literal("failed"),
            z.literal("progress"),
            z.literal("blocked"),
            z.literal("done"),
            z.literal("needs-input"),
          ]),
          summary: z.string(),
          ownerGeneration: z.number(),
          at: z.number(),
          artifacts: z
            .array(
              z.object({
                kind: z.union([
                  z.literal("file"),
                  z.literal("branch"),
                  z.literal("commit"),
                  z.literal("link"),
                  z.literal("pull-request"),
                  z.literal("screenshot"),
                  z.literal("test-run"),
                ]),
                ref: z.string(),
                label: z.string().optional(),
                sha256: z.string().optional(),
              })
            )
            .optional(),
          question: z.string().optional(),
          retainsQuestion: z.literal(true).optional(),
          supersedes: z.array(z.string()).optional(),
          note: z.string().optional(),
          answers: z.array(z.string()).optional(),
          decides: z.union([z.literal("person"), z.literal("apex")]).optional(),
          waitingOn: z
            .array(
              z.union([
                z.object({
                  kind: z.literal("pull-request"),
                  ref: z.string(),
                  repository: z.string().optional(),
                  number: z.number().optional(),
                  until: z
                    .union([
                      z.literal("checks"),
                      z.literal("merge"),
                      z.literal("review"),
                    ])
                    .optional(),
                }),
                z.object({ kind: z.literal("person"), what: z.string() }),
                z.object({ kind: z.literal("other"), text: z.string() }),
              ])
            )
            .optional(),
          options: z
            .array(
              z.object({ label: z.string(), detail: z.string().optional() })
            )
            .optional(),
          recommended: z.number().optional(),
          action: z.string().optional(),
          followUp: z
            .object({ ref: z.string(), version: z.string() })
            .optional(),
          for: z.literal("person").optional(),
          told: z.literal(true).optional(),
          implicit: z.literal(true).optional(),
          unfinished: z.literal(true).optional(),
          handoff: z
            .object({
              to: z.string(),
              child: z.string().optional(),
              text: z.string().optional(),
              deliver: z.literal("steer").optional(),
              reply: z.literal("none").optional(),
            })
            .optional(),
          awaits: z.literal(true).optional(),
          outsideTouches: z.array(z.string()).optional(),
        }),
        standing: z
          .object({
            heard: z.number(),
            working: z.boolean(),
            owner: z.number(),
            seq: z.number(),
          })
          .optional(),
      }),
    ]),
  "mako:agents-place": () =>
    z.tuple([
      z.object({
        version: z.number(),
        op: z.string(),
        clientKey: z.string(),
        parent: z.object({
          device: z.string(),
          thread: z.string(),
          session: z.string(),
          conversation: z.string().optional(),
          access: z.union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("deny"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ]),
          records: z.literal(true).optional(),
        }),
        owner: z.string().min(1).max(512).optional(),
        account: z.string().optional(),
        brief: z.object({
          objective: z.string(),
          doneWhen: z.array(z.string()).optional(),
          boundaries: z.array(z.string()).optional(),
          output: z.string().optional(),
          packet: z
            .object({
              goal: z.string().optional(),
              decisions: z.array(z.string()).optional(),
              rejected: z.array(z.string()).optional(),
              patterns: z.array(z.string()).optional(),
              sourceRef: z.string().optional(),
            })
            .optional(),
        }),
        name: z.string(),
        title: z.string().optional(),
        role: z
          .union([
            z.literal("lead"),
            z.literal("worker"),
            z.literal("reviewer"),
            z.literal("verifier"),
            z.literal("researcher"),
          ])
          .optional(),
        harness: z.string(),
        model: z.string().optional(),
        reasoning: z.string().optional(),
        fast: z.boolean().optional(),
        lead: z
          .object({
            harness: z.string(),
            settings: z.object({
              model: z.string().optional(),
              options: z
                .record(z.string(), z.union([z.boolean(), z.string()]))
                .optional(),
            }),
          })
          .optional(),
        touches: z.array(z.string()).optional(),
        access: z.union([
          z.literal("ask"),
          z.literal("auto"),
          z.literal("full"),
          z.literal("deny"),
          z.literal("plan"),
          z.literal("edits"),
          z.literal("chat"),
        ]),
        workspace: z.object({
          remote: z.string().optional(),
          project: z
            .object({
              name: z.string(),
              members: z.array(
                z.object({ path: z.string(), remote: z.string() })
              ),
              identity: z.string().optional(),
            })
            .optional(),
          branch: z.string().optional(),
          base: z.string().optional(),
          folder: z.string().optional(),
          source: z
            .object({
              version: z.literal(1),
              repository: z.object({
                url: z.string(),
                branch: z.string().optional(),
              }),
              commit: z.string(),
              cwd: z.string(),
              sha256: z.string(),
              project: z
                .object({
                  path: z.string(),
                  others: z.array(
                    z.object({
                      path: z.string(),
                      repository: z.object({
                        url: z.string(),
                        branch: z.string().optional(),
                      }),
                      commit: z.string(),
                    })
                  ),
                })
                .optional(),
            })
            .optional(),
        }),
        auth: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        hybrid: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        mode: z.union([z.literal("wait"), z.literal("background")]).optional(),
        wake: z
          .union([
            z.literal("never"),
            z.literal("decisions"),
            z.literal("finish"),
          ])
          .optional(),
        queue: z.boolean().optional(),
        rules: z
          .object({
            forFins: z.string().optional(),
            apexFins: z.string().optional(),
            roleRules: z
              .array(
                z.object({
                  id: z.string(),
                  when: z.string(),
                  target: z.object({
                    harness: z.string(),
                    account: z.string().optional(),
                    settings: z
                      .object({
                        model: z.string().optional(),
                        options: z
                          .record(
                            z.string(),
                            z.union([z.boolean(), z.string()])
                          )
                          .optional(),
                      })
                      .optional(),
                  }),
                  role: z
                    .union([
                      z.literal("lead"),
                      z.literal("worker"),
                      z.literal("reviewer"),
                      z.literal("verifier"),
                      z.literal("researcher"),
                    ])
                    .optional(),
                })
              )
              .optional(),
          })
          .optional(),
        shared: z.string().optional(),
        files: z
          .array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number(),
              data: z.string(),
            })
          )
          .optional(),
        home: z
          .array(z.object({ path: z.string(), text: z.string() }))
          .optional(),
        bound: z
          .object({
            key: z.string(),
            name: z.string(),
            places: z.array(z.string()),
            handed: z.string().optional(),
          })
          .optional(),
      }),
    ]),
  "mako:agents-read": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        select: z
          .object({
            field: z
              .union([
                z.literal("action"),
                z.literal("summary"),
                z.literal("status"),
                z.literal("question"),
                z.literal("note"),
              ])
              .optional(),
            find: z.string().optional(),
            start: z.number().optional(),
            also: z
              .array(z.object({ child: z.string(), report: z.string() }))
              .optional(),
          })
          .optional(),
        child: z.string(),
        view: z
          .union([
            z.literal("report"),
            z.literal("transcript"),
            z.literal("pulls"),
            z.literal("actions"),
            z.literal("outcome"),
            z.literal("saved"),
          ])
          .optional(),
        search: z.string().optional(),
        snapshot: z.string().optional(),
        offset: z.number().optional(),
        limit: z.number().optional(),
        maxChars: z.number().optional(),
        report: z.string().optional(),
        afterAction: z.string().optional(),
        afterAsk: z.string().optional(),
      }),
    ]),
  "mako:agents-redirect": () =>
    z.tuple([
      z.string(),
      z.object({ from: z.string(), request: z.string(), to: z.string() }),
    ]),
  "mako:agents-report": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        status: z.union([
          z.literal("failed"),
          z.literal("progress"),
          z.literal("blocked"),
          z.literal("done"),
          z.literal("needs-input"),
        ]),
        summary: z.string(),
        artifacts: z
          .array(
            z.object({
              kind: z.union([
                z.literal("file"),
                z.literal("branch"),
                z.literal("commit"),
                z.literal("link"),
                z.literal("pull-request"),
                z.literal("screenshot"),
                z.literal("test-run"),
              ]),
              ref: z.string(),
              label: z.string().optional(),
              sha256: z.string().optional(),
            })
          )
          .optional(),
        question: z.string().optional(),
        supersedes: z.array(z.string()).optional(),
        options: z
          .array(z.object({ label: z.string(), detail: z.string().optional() }))
          .optional(),
        recommended: z.number().optional(),
        action: z.string().optional(),
        followUp: z.object({ ref: z.string(), version: z.string() }).optional(),
        decides: z.union([z.literal("person"), z.literal("apex")]).optional(),
        waitingOn: z
          .array(
            z.union([
              z.object({
                kind: z.literal("pull-request"),
                ref: z.string(),
                repository: z.string().optional(),
                number: z.number().optional(),
                until: z
                  .union([
                    z.literal("checks"),
                    z.literal("merge"),
                    z.literal("review"),
                  ])
                  .optional(),
              }),
              z.object({ kind: z.literal("person"), what: z.string() }),
              z.object({ kind: z.literal("other"), text: z.string() }),
            ])
          )
          .optional(),
        handoff: z.object({ to: z.string() }).optional(),
        answers: z.array(z.string()).optional(),
        note: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:agents-respond": () =>
    z.tuple([
      z.string(),
      z.object({
        fin: z.string(),
        ask: z.string(),
        staged: z.literal(true).optional(),
        option: z.number().optional(),
        answer: z.string().optional(),
        allow: z.boolean().optional(),
        request: z.string(),
      }),
    ]),
  "mako:agents-send": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        to: z.string(),
        forward: z.boolean().optional(),
        text: z.string().optional(),
        deliver: z
          .union([
            z.literal("steer"),
            z.literal("queue"),
            z.literal("interrupt"),
          ])
          .optional(),
        kind: z
          .union([z.literal("ask"), z.literal("handoff"), z.literal("fyi")])
          .optional(),
        re: z.string().optional(),
        task: z.string().optional(),
        by: z.string().optional(),
        why: z.string().optional(),
        reply: z.literal("none").optional(),
        expects: z.literal("answer").optional(),
        context: z.array(z.object({ thread: z.string() })).optional(),
        note: z.string().optional(),
        peer: z.string().optional(),
        news: z
          .array(z.object({ at: z.number(), line: z.string() }))
          .optional(),
        files: z.array(z.string()).optional(),
        carried: z
          .array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number(),
              data: z.string(),
            })
          )
          .optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:agents-settle": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        to: z.string(),
        report: z.string(),
        version: z.number(),
        target: z.object({ ref: z.string(), version: z.string() }),
        disposition: z.union([
          z.object({ kind: z.literal("resolve"), evidence: z.string() }),
          z.object({ kind: z.literal("reclaim"), reason: z.string() }),
          z.object({ kind: z.literal("dismiss"), reason: z.string() }),
          z.object({
            kind: z.literal("defer"),
            reason: z.string(),
            resume: z.string(),
          }),
          z.object({
            kind: z.literal("supersede"),
            report: z.string(),
            reason: z.string(),
          }),
          z.object({
            kind: z.literal("land"),
            method: z
              .union([
                z.literal("merge"),
                z.literal("squash"),
                z.literal("rebase"),
              ])
              .optional(),
          }),
          z.object({
            kind: z.literal("dispatch"),
            to: z.string(),
            request: z.string(),
          }),
          z.object({
            kind: z.literal("handoff"),
            to: z.string(),
            request: z.string(),
          }),
        ]),
        clientKey: z.string(),
      }),
    ]),
  "mako:agents-start": () =>
    z.tuple([
      sharedInput1(),
      z.strictObject({
        brief: z.object({
          objective: z.string(),
          doneWhen: z.array(z.string()).optional(),
          boundaries: z.array(z.string()).optional(),
          output: z.string().optional(),
          packet: z
            .object({
              goal: z.string().optional(),
              decisions: z.array(z.string()).optional(),
              rejected: z.array(z.string()).optional(),
              patterns: z.array(z.string()).optional(),
              sourceRef: z.string().optional(),
            })
            .optional(),
        }),
        name: z.string().optional(),
        harness: z.string().optional(),
        account: z.string().optional(),
        model: z.string().optional(),
        reasoning: z.string().optional(),
        fast: z.boolean().optional(),
        rule: z.number().optional(),
        access: z
          .union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("deny"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ])
          .optional(),
        place: z.string().optional(),
        workspace: z
          .object({
            branch: z.string().optional(),
            base: z.string().optional(),
          })
          .optional(),
        title: z.string().optional(),
        role: z
          .union([
            z.literal("lead"),
            z.literal("worker"),
            z.literal("reviewer"),
            z.literal("verifier"),
            z.literal("researcher"),
          ])
          .optional(),
        mode: z.union([z.literal("wait"), z.literal("background")]).optional(),
        wake: z
          .union([
            z.literal("never"),
            z.literal("decisions"),
            z.literal("finish"),
          ])
          .optional(),
        timeoutMs: z.number().optional(),
        after: z.array(z.string()).optional(),
        files: z.array(z.string()).optional(),
        requires: z
          .array(
            z.union([
              z.object({
                kind: z.literal("decision"),
                fin: z.string(),
                report: z.string(),
                option: z.string(),
                by: z.union([z.literal("person"), z.literal("apex")]),
              }),
              z.object({
                kind: z.literal("file"),
                fin: z.string(),
                ref: z.string(),
                sha256: z.string(),
              }),
              z.object({
                kind: z.literal("commit"),
                fin: z.string(),
                revision: z.string(),
              }),
              z.object({
                kind: z.literal("merge"),
                fin: z.string(),
                url: z.string(),
                head: z.string(),
              }),
            ])
          )
          .optional(),
        touches: z.array(z.string()).optional(),
        proceed: z.string().optional(),
        queue: z.boolean().optional(),
        context: z.array(z.object({ thread: z.string() })).optional(),
        clientKey: z.string(),
        cwd: z.string().optional(),
        placedBecause: z.string().optional(),
      }),
    ]),
  "mako:agents-status": () =>
    z.tuple([sharedInput1(), z.object({ detail: z.boolean().optional() })]),
  "mako:agents-stop": () =>
    z.tuple([
      sharedInput1(),
      z.object({ child: z.string(), reason: z.string().optional() }),
    ]),
  "mako:agents-switch-account": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z
        .object({
          hold: z.string().optional(),
          at: z.number(),
          harness: z.string(),
          model: z.string(),
          login: z.string(),
        })
        .optional(),
    ]),
  "mako:agents-thread-spend": () => z.tuple([z.string()]),
  "mako:agents-wait-until": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("reset") }),
        z.object({ kind: z.literal("at"), at: z.number().int().positive() }),
      ]),
      z.object({
        notice: z.string().min(1).max(600),
        waits: z
          .array(
            z.object({ thread: z.string().uuid(), request: z.string().uuid() })
          )
          .min(1)
          .max(64),
      }),
    ]),
  "mako:apex-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("plan"),
          z.literal("rules"),
          z.literal("coordinate"),
          z.literal("list"),
          z.literal("update"),
          z.literal("create"),
          z.literal("get"),
          z.literal("promote"),
          z.literal("demote"),
          z.literal("gather"),
          z.literal("hand"),
          z.literal("plan_write"),
          z.literal("plan_edit"),
          z.literal("plan_check"),
          z.literal("rules_write"),
          z.literal("rules_edit"),
          z.literal("describe"),
        ]),
        name: z.string().optional(),
        description: z.string().optional(),
        folder: z.string().optional(),
        harness: z.string().optional(),
        model: z.string().optional(),
        threads: z.array(z.string()).optional(),
        to: z.string().optional(),
        confirm: z.boolean().optional(),
        text: z.string().optional(),
        old: z.string().optional(),
        new: z.string().optional(),
        section: z.string().optional(),
        item: z.number().optional(),
        done: z.boolean().optional(),
        layer: z.union([z.literal("apex"), z.literal("fins")]).optional(),
        why: z.string().optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:apex-belongs": () => z.tuple([z.string()]),
  "mako:apex-belongs-dismiss": () => z.tuple([z.string()]),
  "mako:apex-between": () => z.tuple([z.string()]),
  "mako:apex-cloud-fin-call": () =>
    z.tuple([
      z.object({
        cloud: z.string(),
        child: z.string().optional(),
        channel: z.union([
          z.literal("mako:agents-answer"),
          z.literal("mako:agents-cancel"),
          z.literal("mako:agents-capabilities"),
          z.literal("mako:agents-list"),
          z.literal("mako:agents-place"),
          z.literal("mako:agents-read"),
          z.literal("mako:agents-send"),
          z.literal("mako:agents-stop"),
        ]),
        caller: z
          .object({
            kind: z.literal("apex"),
            device: z.string(),
            thread: z.string(),
            session: z.string(),
            conversation: z.string().optional(),
            access: z.union([
              z.literal("ask"),
              z.literal("auto"),
              z.literal("full"),
              z.literal("deny"),
              z.literal("plan"),
              z.literal("edits"),
              z.literal("chat"),
            ]),
            forwards: z.string().optional(),
            epoch: z.number().optional(),
            records: z.literal(true).optional(),
            auth: z
              .object({
                v: z.union([z.literal(1), z.literal(2)]),
                cert: z.object({
                  kind: z.literal("runner"),
                  v: z.union([z.literal(1), z.literal(2)]),
                  env: z.string(),
                  account: z.string(),
                  issuer: z.union([
                    z.object({ kind: z.literal("platform"), key: z.string() }),
                    z.object({
                      kind: z.literal("device"),
                      key: z.string(),
                      device: z.string(),
                    }),
                  ]),
                  runner: z.string(),
                  at: z.number(),
                  expires: z.number(),
                  sig: z.union([
                    z.string(),
                    z.object({ p256: z.string(), mldsa: z.string() }),
                  ]),
                  runnerMldsa: z.string().optional(),
                  thread: z.string().optional(),
                  apex: z.string().optional(),
                  machine: z.string().optional(),
                }),
                req: z.object({
                  device: z.string(),
                  thread: z.string(),
                  action: z.string(),
                  digest: z.string(),
                  nonce: z.string(),
                  at: z.number(),
                  apex: z.string().optional(),
                }),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                grant: z
                  .object({
                    kind: z.literal("grant"),
                    v: z.union([z.literal(1), z.literal(2)]),
                    id: z.string(),
                    env: z.string(),
                    account: z.string(),
                    device: z.string(),
                    key: z.string(),
                    scope: z.union([
                      z.object({
                        kind: z.literal("thread"),
                        thread: z.string(),
                        label: z.string(),
                      }),
                      z.object({
                        kind: z.literal("apex"),
                        apex: z.string(),
                        label: z.string(),
                      }),
                    ]),
                    caps: z.array(
                      z.union([
                        z.literal("run"),
                        z.literal("files"),
                        z.literal("computer"),
                        z.literal("ports"),
                        z.literal("sign-ins"),
                      ])
                    ),
                    at: z.number(),
                    expires: z.number(),
                    sig: z.union([
                      z.string(),
                      z.object({ p256: z.string(), mldsa: z.string() }),
                    ]),
                    renews: z.string().optional(),
                  })
                  .optional(),
              })
              .optional(),
            hybrid: z
              .object({
                v: z.union([z.literal(1), z.literal(2)]),
                cert: z.object({
                  kind: z.literal("runner"),
                  v: z.union([z.literal(1), z.literal(2)]),
                  env: z.string(),
                  account: z.string(),
                  issuer: z.union([
                    z.object({ kind: z.literal("platform"), key: z.string() }),
                    z.object({
                      kind: z.literal("device"),
                      key: z.string(),
                      device: z.string(),
                    }),
                  ]),
                  runner: z.string(),
                  at: z.number(),
                  expires: z.number(),
                  sig: z.union([
                    z.string(),
                    z.object({ p256: z.string(), mldsa: z.string() }),
                  ]),
                  runnerMldsa: z.string().optional(),
                  thread: z.string().optional(),
                  apex: z.string().optional(),
                  machine: z.string().optional(),
                }),
                req: z.object({
                  device: z.string(),
                  thread: z.string(),
                  action: z.string(),
                  digest: z.string(),
                  nonce: z.string(),
                  at: z.number(),
                  apex: z.string().optional(),
                }),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                grant: z
                  .object({
                    kind: z.literal("grant"),
                    v: z.union([z.literal(1), z.literal(2)]),
                    id: z.string(),
                    env: z.string(),
                    account: z.string(),
                    device: z.string(),
                    key: z.string(),
                    scope: z.union([
                      z.object({
                        kind: z.literal("thread"),
                        thread: z.string(),
                        label: z.string(),
                      }),
                      z.object({
                        kind: z.literal("apex"),
                        apex: z.string(),
                        label: z.string(),
                      }),
                    ]),
                    caps: z.array(
                      z.union([
                        z.literal("run"),
                        z.literal("files"),
                        z.literal("computer"),
                        z.literal("ports"),
                        z.literal("sign-ins"),
                      ])
                    ),
                    at: z.number(),
                    expires: z.number(),
                    sig: z.union([
                      z.string(),
                      z.object({ p256: z.string(), mldsa: z.string() }),
                    ]),
                    renews: z.string().optional(),
                  })
                  .optional(),
              })
              .optional(),
          })
          .optional(),
        input: z.record(z.string(), z.json()),
      }),
    ]),
  "mako:apex-create": () =>
    z.tuple([
      z.object({
        name: z.string(),
        description: z.string().optional(),
        purpose: z.string().optional(),
        cwd: z.string(),
        harness: z.string(),
        model: z.string().optional(),
        options: z
          .record(z.string(), z.union([z.boolean(), z.string()]))
          .optional(),
        modeId: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:apex-demote": () => z.tuple([z.string()]),
  "mako:apex-describe-dismiss": () => z.tuple([z.string()]),
  "mako:apex-describe-draft": () => z.tuple([z.string()]),
  "mako:apex-describe-use": () => z.tuple([z.string()]),
  "mako:apex-elsewhere": () => z.tuple([z.string()]),
  "mako:apex-file": () => z.tuple([z.string(), z.string()]),
  "mako:apex-fin-call": () =>
    z.tuple([
      z.object({
        device: z.string(),
        child: z.string(),
        channel: z.union([
          z.literal("mako:agents-answer"),
          z.literal("mako:agents-list"),
          z.literal("mako:agents-read"),
          z.literal("mako:agents-send"),
          z.literal("mako:agents-stop"),
        ]),
        caller: z.object({
          kind: z.literal("apex"),
          device: z.string(),
          thread: z.string(),
          session: z.string(),
          conversation: z.string().optional(),
          access: z.union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("deny"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ]),
          forwards: z.string().optional(),
          epoch: z.number().optional(),
          records: z.literal(true).optional(),
          auth: z
            .object({
              v: z.union([z.literal(1), z.literal(2)]),
              cert: z.object({
                kind: z.literal("runner"),
                v: z.union([z.literal(1), z.literal(2)]),
                env: z.string(),
                account: z.string(),
                issuer: z.union([
                  z.object({ kind: z.literal("platform"), key: z.string() }),
                  z.object({
                    kind: z.literal("device"),
                    key: z.string(),
                    device: z.string(),
                  }),
                ]),
                runner: z.string(),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                runnerMldsa: z.string().optional(),
                thread: z.string().optional(),
                apex: z.string().optional(),
                machine: z.string().optional(),
              }),
              req: z.object({
                device: z.string(),
                thread: z.string(),
                action: z.string(),
                digest: z.string(),
                nonce: z.string(),
                at: z.number(),
                apex: z.string().optional(),
              }),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              grant: z
                .object({
                  kind: z.literal("grant"),
                  v: z.union([z.literal(1), z.literal(2)]),
                  id: z.string(),
                  env: z.string(),
                  account: z.string(),
                  device: z.string(),
                  key: z.string(),
                  scope: z.union([
                    z.object({
                      kind: z.literal("thread"),
                      thread: z.string(),
                      label: z.string(),
                    }),
                    z.object({
                      kind: z.literal("apex"),
                      apex: z.string(),
                      label: z.string(),
                    }),
                  ]),
                  caps: z.array(
                    z.union([
                      z.literal("run"),
                      z.literal("files"),
                      z.literal("computer"),
                      z.literal("ports"),
                      z.literal("sign-ins"),
                    ])
                  ),
                  at: z.number(),
                  expires: z.number(),
                  sig: z.union([
                    z.string(),
                    z.object({ p256: z.string(), mldsa: z.string() }),
                  ]),
                  renews: z.string().optional(),
                })
                .optional(),
            })
            .optional(),
          hybrid: z
            .object({
              v: z.union([z.literal(1), z.literal(2)]),
              cert: z.object({
                kind: z.literal("runner"),
                v: z.union([z.literal(1), z.literal(2)]),
                env: z.string(),
                account: z.string(),
                issuer: z.union([
                  z.object({ kind: z.literal("platform"), key: z.string() }),
                  z.object({
                    kind: z.literal("device"),
                    key: z.string(),
                    device: z.string(),
                  }),
                ]),
                runner: z.string(),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                runnerMldsa: z.string().optional(),
                thread: z.string().optional(),
                apex: z.string().optional(),
                machine: z.string().optional(),
              }),
              req: z.object({
                device: z.string(),
                thread: z.string(),
                action: z.string(),
                digest: z.string(),
                nonce: z.string(),
                at: z.number(),
                apex: z.string().optional(),
              }),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              grant: z
                .object({
                  kind: z.literal("grant"),
                  v: z.union([z.literal(1), z.literal(2)]),
                  id: z.string(),
                  env: z.string(),
                  account: z.string(),
                  device: z.string(),
                  key: z.string(),
                  scope: z.union([
                    z.object({
                      kind: z.literal("thread"),
                      thread: z.string(),
                      label: z.string(),
                    }),
                    z.object({
                      kind: z.literal("apex"),
                      apex: z.string(),
                      label: z.string(),
                    }),
                  ]),
                  caps: z.array(
                    z.union([
                      z.literal("run"),
                      z.literal("files"),
                      z.literal("computer"),
                      z.literal("ports"),
                      z.literal("sign-ins"),
                    ])
                  ),
                  at: z.number(),
                  expires: z.number(),
                  sig: z.union([
                    z.string(),
                    z.object({ p256: z.string(), mldsa: z.string() }),
                  ]),
                  renews: z.string().optional(),
                })
                .optional(),
            })
            .optional(),
        }),
        input: z.record(z.string(), z.json()),
      }),
    ]),
  "mako:apex-gather": () =>
    z.tuple([z.string(), z.array(z.string()), z.boolean().optional()]),
  "mako:apex-mail": () =>
    z.tuple([
      z.object({
        mail: z.object({
          id: z.string(),
          account: z.string().optional(),
          team: z.string().optional(),
          from: z.object({
            session: z.string(),
            thread: z.string(),
            name: z.string(),
            handle: z.string().optional(),
          }),
          to: z.object({ session: z.string(), name: z.string().optional() }),
          kind: z.union([
            z.literal("ask"),
            z.literal("answer"),
            z.literal("handoff"),
            z.literal("fyi"),
          ]),
          re: z.string().optional(),
          chain: z.object({
            root: z.string(),
            hop: z.number(),
            path: z.array(z.string()),
          }),
          task: z.string().optional(),
          text: z.string(),
          by: z.number().optional(),
          deliver: z.union([z.literal("steer"), z.literal("queue")]).optional(),
          why: z.string().optional(),
        }),
        account: z.string(),
        seq: z.number(),
        at: z.number(),
        place: z.union([
          z.object({ kind: z.literal("device"), device: z.string() }),
          z.object({ kind: z.literal("cloud"), thread: z.string() }),
        ]),
        returned: z
          .object({
            why: z.union([z.literal("archived"), z.literal("undelivered")]),
            at: z.number(),
          })
          .optional(),
      }),
    ]),
  "mako:apex-plan-answer": () =>
    z.tuple([z.string(), z.string(), z.number(), z.string()]),
  "mako:apex-plan-check": () =>
    z.tuple([z.string(), z.string(), z.number(), z.boolean()]),
  "mako:apex-plan-read": () => z.tuple([z.string()]),
  "mako:apex-plan-save": () => z.tuple([z.string(), z.string()]),
  "mako:apex-promote": () =>
    z.tuple([
      z.string(),
      z.object({
        name: z.string().optional(),
        description: z.union([z.null(), z.string()]).optional(),
        purpose: z.union([z.null(), z.string()]).optional(),
      }),
    ]),
  "mako:apex-release": () => z.tuple([z.string()]),
  "mako:apex-route": () =>
    z.tuple([
      z.object({
        text: z.string(),
        folder: z.string().optional(),
        source: z
          .union([
            z.literal("linear"),
            z.literal("sentry"),
            z.literal("webhook"),
            z.literal("github"),
            z.literal("slack"),
            z.literal("automation"),
            z.literal("composer"),
          ])
          .optional(),
        sourceKey: z.string().optional(),
      }),
    ]),
  "mako:apex-rule-save": () =>
    z.tuple([
      z.union([
        z.literal("apex"),
        z.literal("folder"),
        z.literal("you"),
        z.literal("you-folder"),
        z.literal("apex-fins"),
      ]),
      z.string(),
      z.object({
        thread: z.string().optional(),
        folder: z.string().optional(),
      }),
    ]),
  "mako:apex-rules-read": () =>
    z.tuple([z.string(), z.union([z.literal("apex"), z.literal("fin")])]),
  "mako:apex-seen": () => z.tuple([z.string()]),
  "mako:apex-send-back": () => z.tuple([z.string(), z.string()]),
  "mako:apex-suggestion-quiet": () => z.tuple([z.string()]),
  "mako:apex-suggestions": () => z.tuple([]),
  "mako:apex-unfile": () => z.tuple([z.string()]),
  "mako:apex-update": () =>
    z.tuple([
      z.string(),
      z.object({
        name: z.string().optional(),
        description: z.union([z.null(), z.string()]).optional(),
        purpose: z.union([z.null(), z.string()]).optional(),
      }),
    ]),
  "mako:apexes": () => z.tuple([]),
  "mako:api-key-make": () =>
    z.tuple([
      z.object({
        name: z.string(),
        scopes: z
          .array(
            z.union([
              z.literal("runs:read"),
              z.literal("runs:write"),
              z.literal("runs:reasoning"),
              z.literal("apexes:handoff"),
              z.literal("threads:any"),
            ])
          )
          .optional(),
        places: z.array(z.string()).optional(),
        repositories: z.array(z.string()).optional(),
        max_access: z
          .union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ])
          .optional(),
        daily_spend_ceiling_usd: z.union([z.null(), z.number()]).optional(),
        expires_at: z.union([z.null(), z.string()]).optional(),
      }),
    ]),
  "mako:api-key-revoke": () => z.tuple([z.string()]),
  "mako:api-keys": () => z.tuple([]),
  "mako:api-run-continue": () => z.tuple([z.json()]),
  "mako:api-run-start": () => z.tuple([z.json()]),
  "mako:appearance-set": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        theme: z.string().optional(),
        custom: z
          .union([
            z.boolean(),
            z.null(),
            z.string(),
            z.number(),
            z.record(z.string(), z.json()),
            z.array(z.json()),
          ])
          .optional(),
        background: z.string().optional(),
        sidebar: z.string().optional(),
        look: z.string().optional(),
        save: z.boolean().optional(),
        tokens: z.boolean().optional(),
        clientKey: z.string().optional(),
      }),
    ]),
  "mako:appshot-capture": () =>
    z.tuple([z.object({ pid: z.number(), windowId: z.number() })]),
  "mako:appshot-feedback": () =>
    z.tuple([
      z.object({
        id: z.string(),
        phase: z.union([
          z.literal("capturing"),
          z.literal("added"),
          z.literal("failed"),
        ]),
        app: z.string(),
        title: z.string(),
        bounds: z
          .object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          })
          .optional(),
        icon: z.string().optional(),
        thumbnail: z.string().optional(),
        destination: z.string().optional(),
        message: z.string().optional(),
        colors: z
          .object({
            surface: z.string(),
            text: z.string(),
            muted: z.string(),
            border: z.string(),
            font: z.string(),
          })
          .optional(),
      }),
    ]),
  "mako:appshot-front": () =>
    z.tuple([
      z.object({ exclude: z.array(z.number()), front: z.number().optional() }),
    ]),
  "mako:appshot-shortcut": () =>
    z.tuple([
      z.union([
        z.null(),
        z.object({
          kind: z.literal("modifiers"),
          modifier: z.union([
            z.literal("shift"),
            z.literal("command"),
            z.literal("option"),
            z.literal("control"),
          ]),
        }),
        z.object({ kind: z.literal("keys"), chord: z.string() }),
      ]),
    ]),
  "mako:appshot-windows": () => z.tuple([]),
  "mako:automations-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("list"),
          z.literal("update"),
          z.literal("create"),
          z.literal("get"),
          z.literal("enable"),
          z.literal("delete"),
          z.literal("proposal"),
          z.literal("runs"),
          z.literal("disable"),
          z.literal("run_now"),
        ]),
        project: z.string().optional(),
        id: z.string().optional(),
        definition: z
          .union([
            z.boolean(),
            z.null(),
            z.string(),
            z.number(),
            z.record(z.string(), z.json()),
            z.array(z.json()),
          ])
          .optional(),
        why: z.string().optional(),
        startOff: z.boolean().optional(),
        proposal: z.string().optional(),
        limit: z.number().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:automations-cloud-start": () => z.tuple([z.json()]),
  "mako:automations-decide": () => z.tuple([z.string(), z.boolean()]),
  "mako:automations-delete": () => z.tuple([z.string(), z.string()]),
  "mako:automations-draft": () => z.tuple([z.string()]),
  "mako:automations-elsewhere": () =>
    z.tuple([z.string(), z.string(), z.boolean()]),
  "mako:automations-enabled": () =>
    z.tuple([z.string(), z.string(), z.boolean(), z.string().optional()]),
  "mako:automations-forward-settle": () =>
    z.tuple([
      z.string(),
      z.object({
        status: z.union([
          z.literal("approved"),
          z.literal("declined"),
          z.literal("expired"),
          z.literal("stale"),
        ]),
        note: z.string().optional(),
      }),
    ]),
  "mako:automations-forwarded": () => z.tuple([]),
  "mako:automations-hook": () =>
    z.tuple([
      z.string(),
      z
        .union([z.literal("linear"), z.literal("sentry"), z.literal("webhook")])
        .optional(),
      z.boolean().optional(),
      z.string().optional(),
    ]),
  "mako:automations-notebook": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z.union([
        z.literal("review"),
        z.literal("local"),
        z.literal("join"),
        z.literal("accept"),
        z.literal("empty"),
        z.literal("import"),
        z.literal("forget"),
        z.literal("publish"),
      ]),
      z.string().optional(),
    ]),
  "mako:automations-output": () => z.tuple([z.string(), z.number()]),
  "mako:automations-outputs": () => z.tuple([z.string(), z.string()]),
  "mako:automations-read": () => z.tuple([z.string().optional()]),
  "mako:automations-run": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.string(),
        decision: z.string().optional(),
        outcome: z.string().optional(),
        title: z.string().optional(),
        summary: z.string().optional(),
        items: z.array(z.string()).optional(),
        revision: z.string().optional(),
        offset: z.number().optional(),
        find: z.string().optional(),
        text: z.string().optional(),
      }),
    ]),
  "mako:automations-run-now": () =>
    z.tuple([z.string(), z.string(), z.string(), z.string().optional()]),
  "mako:automations-run-of": () => z.tuple([z.string()]),
  "mako:automations-run-waiting": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z.union([z.literal("cloud"), z.literal("here")]),
    ]),
  "mako:automations-runs": () =>
    z.tuple([z.string(), z.string().optional(), z.number().optional()]),
  "mako:automations-save": () =>
    z.tuple([
      z.string(),
      z.json(),
      z.string().optional(),
      z.string().optional(),
    ]),
  "mako:automations-templates": () => z.tuple([]),
  "mako:backup-restore": () => z.tuple([z.string()]),
  "mako:backups": () => z.tuple([]),
  "mako:board-issue": () =>
    z.tuple([z.object({ repository: z.string(), number: z.number() })]),
  "mako:board-pull": () =>
    z.tuple([z.object({ repository: z.string(), number: z.number() })]),
  "mako:boot": () => z.tuple([]),
  "mako:browser-control-connect": () => z.tuple([z.string()]),
  "mako:browser-control-disconnect": () => z.tuple([z.string()]),
  "mako:browser-control-prefer": () =>
    z.tuple([z.union([z.null(), z.string()])]),
  "mako:browser-control-status": () => z.tuple([]),
  "mako:browser-extension-setup": () => z.tuple([]),
  "mako:build-update": () =>
    z.tuple([
      z.union([z.literal("upstream"), z.literal("checkout")]).optional(),
    ]),
  "mako:cancel-prompt-files": () => z.tuple([z.string()]),
  "mako:capabilities": () => z.tuple([]),
  "mako:change-usage": () => z.tuple([]),
  "mako:chat-folders": () => z.tuple([z.array(z.string())]),
  "mako:chat-make-project": () =>
    z.tuple([z.object({ folder: z.string(), to: z.string() })]),
  "mako:check-update-source": () => z.tuple([z.boolean()]),
  "mako:check-updates": () => z.tuple([]),
  "mako:checkout-heads": () => z.tuple([z.array(z.string())]),
  "mako:checkout-refresh": () => z.tuple([z.string()]),
  "mako:checkout-refresh-log": () => z.tuple([z.string()]),
  "mako:checkout-refresh-run": () => z.tuple([z.string()]),
  "mako:checkout-update": () =>
    z.tuple([
      z.union([z.literal("state"), z.literal("build"), z.literal("switch")]),
    ]),
  "mako:choose-file-reference": () =>
    z.tuple([
      sharedInput2(),
      z.string().min(1).max(4_096),
      z
        .string()
        .min(2)
        .max(4_096)
        .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/),
    ]),
  "mako:clear-crashes": () => z.tuple([]),
  "mako:clear-queue": () => z.tuple([]),
  "mako:close-tab": () => z.tuple([z.string()]),
  "mako:cloud-access": () => z.tuple([]),
  "mako:cloud-access-connect": () => z.tuple([sharedInput3()]),
  "mako:cloud-access-remove": () => z.tuple([z.string()]),
  "mako:cloud-access-save": () => z.tuple([z.string(), sharedInput3()]),
  "mako:cloud-access-test": () => z.tuple([z.string(), z.string().optional()]),
  "mako:cloud-account": () => z.tuple([]),
  "mako:cloud-browser-session-end": () => z.tuple([z.string()]),
  "mako:cloud-browser-sessions": () => z.tuple([]),
  "mako:cloud-browser-sessions-end": () => z.tuple([]),
  "mako:cloud-carried-files": () => z.tuple([z.string()]),
  "mako:cloud-carried-files-decide": () => z.tuple([z.string(), z.boolean()]),
  "mako:cloud-carried-files-keep": () =>
    z.tuple([z.string(), z.string(), z.boolean()]),
  "mako:cloud-checkpoints": () => z.tuple([]),
  "mako:cloud-checkpoints-delete": () => z.tuple([z.string().optional()]),
  "mako:cloud-desktop": () => z.tuple([z.string(), z.boolean().optional()]),
  "mako:cloud-device-remove": () => z.tuple([z.string()]),
  "mako:cloud-devices": () => z.tuple([]),
  "mako:cloud-global-instructions": () => z.tuple([]),
  "mako:cloud-global-instructions-decide": () => z.tuple([z.boolean()]),
  "mako:cloud-history": () =>
    z.tuple([
      z.union([
        z.object({
          kind: z.literal("find"),
          surface: z.union([
            z.literal("search"),
            z.literal("history"),
            z.literal("rail"),
            z.literal("mention"),
          ]),
          folder: z.string().optional(),
          cloud: z.string().optional(),
          term: z.string(),
          after: z.string().optional(),
        }),
        z.object({ kind: z.literal("projects"), folders: z.array(z.string()) }),
        z.object({
          kind: z.literal("reference"),
          id: z.string(),
          harness: z.string(),
          native: z
            .object({ session: z.string(), thread: z.string() })
            .optional(),
        }),
        z.object({ kind: z.literal("pick"), id: z.string() }),
        z.object({ kind: z.literal("local"), id: z.string() }),
        z.object({ kind: z.literal("start"), folder: z.string().optional() }),
        z.object({
          kind: z.literal("more"),
          cursor: z.string(),
          term: z.string().optional(),
        }),
        z.object({ kind: z.literal("fins"), id: z.string() }),
        z.object({
          kind: z.literal("open"),
          id: z.string(),
          cached: z.string().optional(),
        }),
        z.object({
          kind: z.literal("earlier"),
          id: z.string(),
          cursor: z.string(),
        }),
        z.object({ kind: z.literal("close") }),
      ]),
    ]),
  "mako:cloud-keep-awake": () =>
    z.tuple([z.string(), z.union([z.null(), z.number()]).optional()]),
  "mako:cloud-machine-time": () => z.tuple([]),
  "mako:cloud-offer-projects": () => z.tuple([z.array(z.string())]),
  "mako:cloud-prepare": () =>
    z.tuple([
      z.string(),
      z.number(),
      z
        .object({
          harness: z.string(),
          modeId: z.string().optional(),
          tuning: z
            .object({
              model: z.string().optional(),
              options: z
                .record(z.string(), z.union([z.boolean(), z.string()]))
                .optional(),
            })
            .optional(),
        })
        .optional(),
    ]),
  "mako:cloud-sign-in": () => z.tuple([]),
  "mako:cloud-sign-in-cancel": () => z.tuple([]),
  "mako:cloud-sign-in-holders": () => z.tuple([]),
  "mako:cloud-sign-in-take-back": () => z.tuple([z.string(), z.string()]),
  "mako:cloud-sign-ins": () => z.tuple([z.literal("current").optional()]),
  "mako:cloud-sign-ins-offline-renewal": () =>
    z.tuple([z.string(), z.boolean()]),
  "mako:cloud-sign-ins-share": () =>
    z.tuple([z.boolean(), z.string().optional()]),
  "mako:cloud-sign-ins-take": () => z.tuple([z.string()]),
  "mako:cloud-sign-out": () => z.tuple([]),
  "mako:cloud-start-plan": () => z.tuple([z.string()]),
  "mako:cloud-thread-machine": () =>
    z.tuple([z.string(), z.union([z.null(), z.number()]).optional()]),
  "mako:cloud-turn-on": () => z.tuple([]),
  "mako:cloud-turn-on-check": () => z.tuple([]),
  "mako:cloud-turn-on-retry-bases": () => z.tuple([]),
  "mako:commit-attribution": () => z.tuple([]),
  "mako:commit-attribution-set": () => z.tuple([z.object({ on: z.boolean() })]),
  "mako:compact": () => z.tuple([z.string().optional()]),
  "mako:computer-driver": () => z.tuple([]),
  "mako:computer-driver-connections": () => z.tuple([]),
  "mako:computer-driver-update": () => z.tuple([]),
  "mako:computer-permissions": () => z.tuple([]),
  "mako:computer-permissions-request": () => z.tuple([]),
  "mako:computer-permissions-revoke": () => z.tuple([]),
  "mako:config-proposal": () =>
    z.tuple([
      z.union([
        z.literal("rule"),
        z.literal("mcp"),
        z.literal("hook"),
        z.literal("skill"),
        z.literal("memory"),
      ]),
      z.string(),
    ]),
  "mako:config-proposal-decide": () =>
    z.tuple([
      z.union([
        z.literal("rule"),
        z.literal("mcp"),
        z.literal("hook"),
        z.literal("skill"),
        z.literal("memory"),
      ]),
      z.string(),
      z.boolean(),
    ]),
  "mako:confirm-sessions": () => z.tuple([z.array(z.string())]),
  "mako:continue-readings": () => z.tuple([]),
  "mako:control-preview": () =>
    z.tuple([
      z.string(),
      z.boolean(),
      z.string(),
      z.object({ width: z.number(), height: z.number() }).optional(),
      z.string().optional(),
      z.string().optional(),
    ]),
  "mako:control-preview-frame": () =>
    z.tuple([z.string(), z.string(), z.number()]),
  "mako:control-preview-page": () =>
    z.tuple([z.string(), z.string(), z.string().optional()]),
  "mako:control-preview-source": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:control-preview-viewers": () => z.tuple([z.string()]),
  "mako:control-remote": () =>
    z.tuple([
      z.object({
        thread: z.string(),
        label: z.string(),
        tier: z.union([
          z.literal("ask"),
          z.literal("auto"),
          z.literal("full"),
          z.literal("deny"),
          z.literal("plan"),
          z.literal("edits"),
          z.literal("chat"),
        ]),
        auth: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        hybrid: z
          .object({
            v: z.union([z.literal(1), z.literal(2)]),
            cert: z.object({
              kind: z.literal("runner"),
              v: z.union([z.literal(1), z.literal(2)]),
              env: z.string(),
              account: z.string(),
              issuer: z.union([
                z.object({ kind: z.literal("platform"), key: z.string() }),
                z.object({
                  kind: z.literal("device"),
                  key: z.string(),
                  device: z.string(),
                }),
              ]),
              runner: z.string(),
              at: z.number(),
              expires: z.number(),
              sig: z.union([
                z.string(),
                z.object({ p256: z.string(), mldsa: z.string() }),
              ]),
              runnerMldsa: z.string().optional(),
              thread: z.string().optional(),
              apex: z.string().optional(),
              machine: z.string().optional(),
            }),
            req: z.object({
              device: z.string(),
              thread: z.string(),
              action: z.string(),
              digest: z.string(),
              nonce: z.string(),
              at: z.number(),
              apex: z.string().optional(),
            }),
            sig: z.union([
              z.string(),
              z.object({ p256: z.string(), mldsa: z.string() }),
            ]),
            grant: z
              .object({
                kind: z.literal("grant"),
                v: z.union([z.literal(1), z.literal(2)]),
                id: z.string(),
                env: z.string(),
                account: z.string(),
                device: z.string(),
                key: z.string(),
                scope: z.union([
                  z.object({
                    kind: z.literal("thread"),
                    thread: z.string(),
                    label: z.string(),
                  }),
                  z.object({
                    kind: z.literal("apex"),
                    apex: z.string(),
                    label: z.string(),
                  }),
                ]),
                caps: z.array(
                  z.union([
                    z.literal("run"),
                    z.literal("files"),
                    z.literal("computer"),
                    z.literal("ports"),
                    z.literal("sign-ins"),
                  ])
                ),
                at: z.number(),
                expires: z.number(),
                sig: z.union([
                  z.string(),
                  z.object({ p256: z.string(), mldsa: z.string() }),
                ]),
                renews: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
      }),
      z.record(z.string(), z.json()),
    ]),
  "mako:control-video": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .union([z.null(), z.object({ width: z.number(), height: z.number() })])
        .optional(),
      z.string().optional(),
    ]),
  "mako:conversation-app": () => z.tuple([z.string(), z.string()]),
  "mako:conversation-app-demand": () =>
    z.tuple([
      z.string(),
      z
        .object({
          view: z.string().uuid(),
          generation: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER),
          visible: z.boolean(),
          confirm: z.boolean(),
        })
        .strict(),
    ]),
  "mako:conversation-settings": () => z.tuple([]),
  "mako:conversation-settings-set": () =>
    z.tuple([z.object({ continueAfterRestart: z.boolean() })]),
  "mako:copy": () => z.tuple([z.string()]),
  "mako:crashes": () => z.tuple([]),
  "mako:crashes-dir": () => z.tuple([]),
  "mako:create-pull": () =>
    z.tuple([
      z.object({
        title: z.string(),
        body: z.string(),
        base: z.string().optional(),
        draft: z.boolean().optional(),
        as: z.literal("app").optional(),
      }),
    ]),
  "mako:create-workspace-text": () =>
    z.tuple([z.string(), z.string(), z.string()]),
  "mako:daemon-login": () => z.tuple([]),
  "mako:daemon-login-set": () => z.tuple([z.boolean()]),
  "mako:daemon-status": () => z.tuple([]),
  "mako:default-commit-prompt": () => z.tuple([]),
  "mako:delete-plugin": () => z.tuple([z.string()]),
  "mako:device-access": () => z.tuple([]),
  "mako:device-access-set": () => z.tuple([z.boolean()]),
  "mako:device-api-runs-set": () => z.tuple([z.string(), z.boolean()]),
  "mako:device-follow": () => z.tuple([]),
  "mako:device-harness-install": () => z.tuple([z.string(), z.string()]),
  "mako:device-harnesses": () => z.tuple([z.string()]),
  "mako:device-mcp": () =>
    z.tuple([
      z.union([
        z.object({ kind: z.literal("list") }),
        z.object({
          kind: z.literal("share"),
          id: z.string(),
          variable: z.array(z.string()),
        }),
        z.object({ kind: z.literal("remove"), id: z.string() }),
      ]),
    ]),
  "mako:device-permission-apply": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("threads"), z.literal("api-runs")]),
      z.boolean(),
      z.json(),
    ]),
  "mako:device-sign-in": () => z.tuple([z.string(), sharedInput4()]),
  "mako:device-sign-in-wait": () => z.tuple([z.string(), z.string()]),
  "mako:device-threads-set": () => z.tuple([z.string(), z.boolean()]),
  "mako:device-trust": () => z.tuple([]),
  "mako:device-trust-act": () =>
    z.tuple([
      z.union([
        z.object({
          kind: z.literal("mode"),
          mode: z.union([
            z.literal("off"),
            z.literal("observe"),
            z.literal("enforce"),
          ]),
        }),
        z.object({
          kind: z.literal("answer"),
          ask: z.string(),
          answer: z.union([
            z.literal("thread"),
            z.literal("apex"),
            z.literal("deny"),
            z.literal("always"),
            z.literal("once"),
          ]),
        }),
        z.object({ kind: z.literal("revoke"), grant: z.string() }),
        z.object({ kind: z.literal("renew"), grant: z.string() }),
        z.object({ kind: z.literal("pair-start") }),
        z.object({ kind: z.literal("pair-answer"), pairing: z.string() }),
        z.object({
          kind: z.literal("pair-confirm"),
          pairing: z.string(),
          code: z.string(),
        }),
        z.object({ kind: z.literal("pair-cancel"), pairing: z.string() }),
        z.object({ kind: z.literal("remove-key"), device: z.string() }),
        z.object({ kind: z.literal("allow-again"), key: z.string() }),
        z.object({ kind: z.literal("act-always"), on: z.boolean() }),
        z.object({ kind: z.literal("ask-again"), key: z.string() }),
        z.object({
          kind: z.literal("paired"),
          device: z.string(),
          on: z.boolean(),
        }),
        z.object({ kind: z.literal("refresh") }),
      ]),
    ]),
  "mako:device-trust-proof-call": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("mako:agents-list"), z.literal("mako:agents-read")]),
      z.string(),
    ]),
  "mako:device-update": () => z.tuple([z.string()]),
  "mako:diff-comment-write": () =>
    z.tuple([
      z.union([
        z.object({ conversation: z.string() }),
        z.object({ folder: z.string() }),
      ]),
      z.union([
        z.object({
          op: z.literal("add"),
          id: z.string(),
          anchor: z.object({
            workspace: z.string(),
            path: z.string(),
            line: z.number(),
            side: z.union([z.literal("deletions"), z.literal("additions")]),
            code: z.string().optional(),
            base: z.string().optional(),
          }),
          body: z.string(),
        }),
        z.object({
          op: z.literal("edit"),
          id: z.string(),
          body: z.string(),
          editId: z.string().optional(),
        }),
        z.object({
          op: z.literal("delivered"),
          notes: z.array(
            z.object({
              id: z.string(),
              editId: z.string().optional(),
              body: z.string(),
            })
          ),
        }),
        z.object({ op: z.literal("remove"), ids: z.array(z.string()) }),
        z.object({
          op: z.literal("resolve"),
          id: z.string(),
          reply: z.object({ id: z.string(), body: z.string() }).optional(),
        }),
        z.object({ op: z.literal("reopen"), id: z.string() }),
        z.object({
          op: z.literal("reply"),
          id: z.string(),
          reply: z.object({ id: z.string(), body: z.string() }),
        }),
        z.object({
          op: z.literal("adopt"),
          comments: z.array(
            z.intersection(
              z.object({
                workspace: z.string(),
                path: z.string(),
                line: z.number(),
                side: z.union([z.literal("deletions"), z.literal("additions")]),
                code: z.string().optional(),
                base: z.string().optional(),
              }),
              z.object({
                id: z.string(),
                body: z.string(),
                at: z.number().optional(),
              })
            )
          ),
        }),
      ]),
    ]),
  "mako:diff-comments": () =>
    z.tuple([
      z.union([
        z.object({ conversation: z.string() }),
        z.object({ folder: z.string() }),
      ]),
    ]),
  "mako:direct-peer": () =>
    z.tuple([
      z.object({
        id: z.string(),
        signature: z.union([
          z.string(),
          z.object({ p256: z.string(), mldsa: z.string() }),
        ]),
        scope: z.object({
          runtimeId: z.string(),
          thread: z.string(),
          session: z.string(),
          conversation: z.string(),
          generation: z.number(),
        }),
        offer: z.string(),
      }),
      z.string(),
      z.string(),
      z.number(),
    ]),
  "mako:direct-routes": () => z.tuple([]),
  "mako:direct-routes-reading": () => z.tuple([]),
  "mako:direct-tail": () =>
    z.tuple([
      z.string(),
      z.number(),
      z.union([
        z.literal(4),
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(5),
      ]),
    ]),
  "mako:done-builds": () => z.tuple([]),
  "mako:done-builds-free": () => z.tuple([]),
  "mako:done-checkout-approve": () => z.tuple([z.string(), z.string()]),
  "mako:done-checkout-preview": () => z.tuple([z.string()]),
  "mako:done-preview": () => z.tuple([z.array(z.string())]),
  "mako:done-scratch-approve": () => z.tuple([z.string(), z.string()]),
  "mako:element-pick-cancel": () => z.tuple([z.string()]),
  "mako:element-pick-check": () => z.tuple([z.string()]),
  "mako:element-pick-freeze": () => z.tuple([sharedInput5()]),
  "mako:element-pick-source": () => z.tuple([z.string(), z.string()]),
  "mako:element-pick-start": () => z.tuple([sharedInput5()]),
  "mako:element-pick-targets": () => z.tuple([]),
  "mako:element-pick-wait": () => z.tuple([z.string(), z.number()]),
  "mako:environment-setup": () => z.tuple([z.string()]),
  "mako:environment-setup-log": () => z.tuple([z.string(), z.string()]),
  "mako:environment-setup-rebuild": () => z.tuple([z.string()]),
  "mako:environment-setup-rollback": () => z.tuple([z.string()]),
  "mako:environment-setup-test": () => z.tuple([z.string(), z.string()]),
  "mako:external-editors": () => z.tuple([]),
  "mako:file-events-dismiss": () => z.tuple([]),
  "mako:file-events-restart": () => z.tuple([]),
  "mako:file-events-service": () => z.tuple([]),
  "mako:files-find": () => z.tuple([z.string(), z.number().optional()]),
  "mako:files-folders": () =>
    z.tuple([
      z.array(z.string()),
      z
        .object({
          limit: z.number().optional(),
          since: z.number().optional(),
          epoch: z.string().optional(),
        })
        .optional(),
    ]),
  "mako:files-grep": () =>
    z.tuple([
      z.string(),
      z
        .object({
          regex: z.boolean().optional(),
          caseSensitive: z.boolean().optional(),
          wholeWord: z.boolean().optional(),
          limit: z.number().optional(),
        })
        .optional(),
    ]),
  "mako:fin-default-choose": () =>
    z.tuple([
      z.string(),
      z.union([
        z.null(),
        z.object({
          model: z.string().optional(),
          options: z
            .record(z.string(), z.union([z.boolean(), z.string()]))
            .optional(),
          account: z.string().optional(),
        }),
      ]),
      z.string().optional(),
    ]),
  "mako:fin-defaults": () => z.tuple([]),
  "mako:fin-on-run-out": () =>
    z.tuple([
      z.union([z.literal("ask"), z.literal("wait"), z.literal("continue")]),
      z.string().optional(),
    ]),
  "mako:fin-policy-save": () =>
    z.tuple([
      z.object({
        rules: z.array(
          z.object({
            id: z.string(),
            when: z.string(),
            target: z.object({
              harness: z.string(),
              account: z.string().optional(),
              settings: z
                .object({
                  model: z.string().optional(),
                  options: z
                    .record(z.string(), z.union([z.boolean(), z.string()]))
                    .optional(),
                })
                .optional(),
            }),
            role: z
              .union([
                z.literal("lead"),
                z.literal("worker"),
                z.literal("reviewer"),
                z.literal("verifier"),
                z.literal("researcher"),
              ])
              .optional(),
          })
        ),
        otherwise: z
          .object({
            harness: z.string(),
            account: z.string().optional(),
            settings: z
              .object({
                model: z.string().optional(),
                options: z
                  .record(z.string(), z.union([z.boolean(), z.string()]))
                  .optional(),
              })
              .optional(),
          })
          .optional(),
        forFins: z.string().optional(),
        forApexes: z.string().optional(),
        forLeads: z.string().optional(),
      }),
      z.string().optional(),
    ]),
  "mako:fin-role-rules-save": () =>
    z.tuple([
      z.union([
        z.literal("forFins"),
        z.literal("forApexes"),
        z.literal("forLeads"),
      ]),
      z.string(),
      z.string().optional(),
    ]),
  "mako:folder-source": () => z.tuple([z.string()]),
  "mako:folders-browse": () =>
    z.tuple([
      z.object({ partialPath: z.string(), base: z.string().optional() }),
    ]),
  "mako:folders-found": () =>
    z.tuple([z.object({ within: z.array(z.string()) })]),
  "mako:fork": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("before"), z.literal("at")]).optional(),
    ]),
  "mako:git-cancel-generation": () => z.tuple([z.string()]),
  "mako:git-changed-since": () => z.tuple([z.string()]),
  "mako:git-commit": () =>
    z.tuple([
      z.string(),
      z.object({ amend: z.boolean().optional() }).optional(),
    ]),
  "mako:git-commit-diff-all": () => z.tuple([z.string()]),
  "mako:git-commit-file-diff": () => z.tuple([z.string(), z.string()]),
  "mako:git-commit-files": () => z.tuple([z.string()]),
  "mako:git-default-branch": () => z.tuple([]),
  "mako:git-diff": () => z.tuple([z.string()]),
  "mako:git-diff-all": () => z.tuple([]),
  "mako:git-discard": () => z.tuple([z.array(z.string())]),
  "mako:git-doctor": () => z.tuple([z.string()]),
  "mako:git-draft-evidence": () =>
    z.tuple([
      z.object({ requestId: z.string(), cwd: z.string(), limit: z.number() }),
    ]),
  "mako:git-draft-keep": () =>
    z.tuple([
      z.object({
        requestId: z.string(),
        cwd: z.string(),
        message: z.string(),
        calls: z.number(),
      }),
    ]),
  "mako:git-generate-message": () =>
    z.tuple([
      z.object({
        mode: z.union([z.literal("fast"), z.literal("deep")]).optional(),
        requestId: z.string(),
        cwd: z.string(),
        prompt: z.string().optional(),
        model: z.string().optional(),
      }),
    ]),
  "mako:git-init": () => z.tuple([]),
  "mako:git-log": () => z.tuple([z.number().optional()]),
  "mako:git-push": () =>
    z.tuple([z.object({ cwd: z.string(), branch: z.string() })]),
  "mako:git-remote": () =>
    z.tuple([
      z.object({
        head: z.string().optional(),
        action: z.union([
          z.literal("abort"),
          z.literal("merge"),
          z.literal("continue"),
          z.literal("fetch"),
          z.literal("pull"),
          z.literal("merge_autostash"),
        ]),
        cwd: z.string(),
        branch: z.string(),
      }),
    ]),
  "mako:git-restore-discarded": () => z.tuple([z.string()]),
  "mako:git-select-repository": () => z.tuple([z.string(), z.string()]),
  "mako:git-since-diff": () => z.tuple([z.string(), z.string()]),
  "mako:git-stage": () => z.tuple([z.array(z.string())]),
  "mako:git-stage-all": () => z.tuple([]),
  "mako:git-status": () => z.tuple([]),
  "mako:git-unstage": () => z.tuple([z.array(z.string())]),
  "mako:git-unstage-all": () => z.tuple([]),
  "mako:github-access": () => z.tuple([z.string()]),
  "mako:github-account": () => z.tuple([]),
  "mako:github-authorship": () => z.tuple([]),
  "mako:github-authorship-save": () =>
    z.tuple([z.union([z.literal("you"), z.literal("mako")])]),
  "mako:github-cli-install": () => z.tuple([]),
  "mako:github-connect": () => z.tuple([]),
  "mako:github-device-cancel": () => z.tuple([z.string()]),
  "mako:github-device-poll": () => z.tuple([z.string()]),
  "mako:github-device-start": () => z.tuple([]),
  "mako:github-disconnect": () =>
    z.tuple([
      z.object({
        account: z.string(),
        device: z.string(),
        createdAt: z.string(),
        id: z.string(),
        linkedAt: z.string(),
      }),
    ]),
  "mako:github-sign-in": () => z.tuple([]),
  "mako:github-sign-in-account": () => z.tuple([]),
  "mako:github-sign-in-cancel": () => z.tuple([]),
  "mako:github-sign-in-finished": () => z.tuple([]),
  "mako:github-status": () => z.tuple([]),
  "mako:github-token": () => z.tuple([]),
  "mako:github-token-remove": () => z.tuple([]),
  "mako:github-token-save": () => z.tuple([z.string(), z.string().optional()]),
  "mako:handoff": () => z.tuple([z.string(), z.literal("quit")]),
  "mako:handoff-away-held": () => z.tuple([]),
  "mako:handoff-candidates": () => z.tuple([]),
  "mako:handoff-run-here": () => z.tuple([z.string()]),
  "mako:handoff-settings": () => z.tuple([]),
  "mako:handoff-settings-change": () =>
    z.tuple([
      z.object({
        checkpoints: z.boolean().optional(),
        project: z
          .object({ folder: z.string(), checkpoints: z.boolean() })
          .optional(),
        offline: z.boolean().optional(),
        noticed: z.literal(true).optional(),
      }),
    ]),
  "mako:handoff-settings-set": () => z.tuple([z.boolean()]),
  "mako:harness-availability": () => z.tuple([]),
  "mako:harness-descriptors": () => z.tuple([]),
  "mako:harness-install": () => z.tuple([z.string()]),
  "mako:harness-order": () =>
    z.tuple([z.array(z.string()), z.string().optional()]),
  "mako:harness-order-saved": () => z.tuple([]),
  "mako:harness-profiles": () => z.tuple([z.boolean().optional()]),
  "mako:harness-reinstall-download": () => z.tuple([z.string()]),
  "mako:harness-remove-download": () => z.tuple([z.string(), z.string()]),
  "mako:harness-tuning": () =>
    z.tuple([
      z.string(),
      z.string().optional(),
      z.boolean().optional(),
      z.string().optional(),
    ]),
  "mako:harness-update": () => z.tuple([z.string()]),
  "mako:harness-updates": () => z.tuple([z.boolean().optional()]),
  "mako:harnesses-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("update"),
          z.literal("install"),
          z.literal("read"),
        ]),
        harness: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:held-writes": () =>
    z.tuple([
      z
        .object({
          kind: z.union([z.literal("answer"), z.literal("message")]),
          conversationId: z.string(),
          requestId: z.string(),
        })
        .optional(),
    ]),
  "mako:hook-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("list"),
          z.literal("remove"),
          z.literal("add"),
          z.literal("edit"),
        ]),
        harness: z.string().optional(),
        scope: z.union([z.literal("project"), z.literal("you")]).optional(),
        event: z.string().optional(),
        matcher: z.string().optional(),
        command: z.string().optional(),
        id: z.string().optional(),
        why: z.string().optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:host-log-path": () => z.tuple([]),
  "mako:install-update": () => z.tuple([]),
  "mako:installation-state": () => z.tuple([]),
  "mako:integrations": () => z.tuple([]),
  "mako:issue-search": () =>
    z.tuple([
      z.object({ query: z.string().optional(), limit: z.number().optional() }),
    ]),
  "mako:keep-awake": () => z.tuple([]),
  "mako:keep-awake-set": () =>
    z.tuple([
      z.object({
        on: z.boolean().optional(),
        lidClosed: z.boolean().optional(),
      }),
    ]),
  "mako:launch-prewarm": () => z.tuple([z.string()]),
  "mako:lifecycle-command": () =>
    z.tuple([
      z.union([
        z.object({ kind: z.literal("cancel") }),
        z.object({
          kind: z.literal("wait"),
          action: z.union([
            z.literal("quit"),
            z.literal("install"),
            z.literal("restart"),
          ]),
          stops: z.array(z.string()).optional(),
        }),
        z.object({
          kind: z.literal("stop"),
          action: z.union([
            z.literal("quit"),
            z.literal("install"),
            z.literal("restart"),
          ]),
          revision: z.string(),
        }),
      ]),
    ]),
  "mako:lifecycle-state": () => z.tuple([]),
  "mako:limit-approval": () =>
    z.tuple([
      z.string(),
      z
        .intersection(
          z.object({
            interchangeable: z.array(
              z.object({ harness: z.string(), login: z.string() })
            ),
            fins: z.array(
              z.object({
                harness: z.string(),
                login: z.string(),
                model: z.string(),
              })
            ),
            accountRouting: z.boolean().optional(),
            modelRouting: z.boolean().optional(),
          }),
          z.object({ revision: z.string() })
        )
        .optional(),
    ]),
  "mako:list-files": () => z.tuple([]),
  "mako:list-models": () => z.tuple([]),
  "mako:list-plugins": () => z.tuple([]),
  "mako:list-sessions": () =>
    z.tuple([
      z.string().optional(),
      z.union([z.literal("all"), z.literal("workspace")]).optional(),
    ]),
  "mako:live-action": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({
          kind: z.literal("steer"),
          id: z.string(),
          requestId: z.string(),
          text: z.string(),
          attachments: z.array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number().optional(),
              data: z.string().optional(),
              path: z.string().optional(),
              inlineImage: z.literal(true).optional(),
              upload: z.string().optional(),
            })
          ),
          displayText: z.string().optional(),
          interrupt: z.literal(true).optional(),
        }),
        z.object({
          kind: z.literal("steer-queued"),
          id: z.string(),
          requestId: z.string(),
          queuedRequestId: z.string(),
          text: z.string(),
          attachments: z.array(
            z.object({
              name: z.string(),
              mimeType: z.string(),
              size: z.number().optional(),
              data: z.string().optional(),
              path: z.string().optional(),
              inlineImage: z.literal(true).optional(),
              upload: z.string().optional(),
            })
          ),
          displayText: z.string().optional(),
        }),
        z.object({
          kind: z.literal("compact"),
          id: z.string(),
          requestId: z.string().optional(),
        }),
      ]),
    ]),
  "mako:live-action-acknowledge": () => z.tuple([z.string(), z.string()]),
  "mako:live-attach": () => z.tuple([z.string()]),
  "mako:live-bind": () => z.tuple([z.string(), z.string()]),
  "mako:live-cancel": () => z.tuple([z.string()]),
  "mako:live-cancel-request": () =>
    z.tuple([z.string(), z.union([z.null(), z.string()])]),
  "mako:live-capture": () => z.tuple([z.string(), z.string()]),
  "mako:live-clear-queue": () => z.tuple([z.string()]),
  "mako:live-close": () => z.tuple([z.string()]),
  "mako:live-context-breakdown": () => z.tuple([z.string()]),
  "mako:live-continue": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z.string(),
      sharedInput6(),
      z
        .object({
          model: z.string().optional(),
          options: z
            .record(z.string(), z.union([z.boolean(), z.string()]))
            .optional(),
        })
        .optional(),
    ]),
  "mako:live-continue-turn": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({
        reason: z.union([z.literal("handed-off"), z.literal("machine-lost")]),
        continues: z.string(),
        stopped: z.array(z.string()).optional(),
      }),
    ]),
  "mako:live-continue-with-history": () => z.tuple([z.string(), z.string()]),
  "mako:live-earlier": () => z.tuple([z.string()]),
  "mako:live-edit-queued": () =>
    z.tuple([z.string(), sharedInput7(), z.literal("queue").optional()]),
  "mako:live-files-find": () =>
    z.tuple([z.string(), z.string(), z.number().optional()]),
  "mako:live-files-folders": () =>
    z.tuple([
      z.string(),
      z.array(z.string()),
      z
        .object({
          limit: z.number().optional(),
          since: z.number().optional(),
          epoch: z.string().optional(),
        })
        .optional(),
    ]),
  "mako:live-files-grep": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .object({
          regex: z.boolean().optional(),
          caseSensitive: z.boolean().optional(),
          wholeWord: z.boolean().optional(),
          limit: z.number().optional(),
        })
        .optional(),
    ]),
  "mako:live-fin": () => z.tuple([z.string(), z.string()]),
  "mako:live-folder-choose": () => z.tuple([z.string(), z.string()]),
  "mako:live-folder-remake": () => z.tuple([z.string()]),
  "mako:live-fork": () =>
    z.tuple([
      z.string(),
      z.object({
        id: z.string(),
        provider: z.string(),
        point: z.union([
          z.object({ kind: z.literal("run"), requestId: z.string() }),
          z.object({ kind: z.literal("before-run"), requestId: z.string() }),
          z.object({
            kind: z.literal("native"),
            index: z.number(),
            revision: z.string(),
            anchor: z
              .object({
                index: z.number(),
                id: z.string().optional(),
                at: z.number().optional(),
              })
              .optional(),
          }),
        ]),
        thread: z.union([z.literal("parent"), z.literal("new")]).optional(),
        worktree: z.boolean().optional(),
        move: z.boolean().optional(),
        session: z.string().optional(),
      }),
    ]),
  "mako:live-goal": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({
          kind: z.literal("set"),
          objective: z.string(),
          tokenBudget: z.number().optional(),
        }),
        z.object({ kind: z.literal("pause") }),
        z.object({ kind: z.literal("resume") }),
        z.object({ kind: z.literal("clear") }),
      ]),
      z
        .object({
          model: z.string().optional(),
          options: z
            .record(z.string(), z.union([z.boolean(), z.string()]))
            .optional(),
        })
        .optional(),
    ]),
  "mako:live-hold-until": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({ after: z.string(), at: z.number() }),
    ]),
  "mako:live-keep-made": () => z.tuple([z.string()]),
  "mako:live-locate": () => z.tuple([z.string(), z.string()]),
  "mako:live-merge-fork": () => z.tuple([z.string(), z.string()]),
  "mako:live-mode": () => z.tuple([z.string(), z.string()]),
  "mako:live-page-bundle": () =>
    z.tuple([
      z.string(),
      z.string().regex(/^[a-f0-9]{64}$/),
      z.union([z.literal("review"), z.literal("save")]),
    ]),
  "mako:live-permission": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.union([
        z.object({
          kind: z.literal("choice"),
          optionId: z.union([z.null(), z.string()]),
          feedback: z.string().trim().min(1).optional(),
        }),
        z.object({
          kind: z.literal("answers"),
          answers: z.record(z.string(), z.array(z.string())),
        }),
      ]),
    ]),
  "mako:live-prewarm": () => z.tuple([z.string()]),
  "mako:live-prompt": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      sharedInput6(),
      z
        .object({
          model: z.string().optional(),
          options: z
            .record(z.string(), z.union([z.boolean(), z.string()]))
            .optional(),
        })
        .optional(),
      z
        .union([
          z.literal("project"),
          z.literal("queue"),
          z.object({
            actor: z
              .object({
                kind: z.literal("service"),
                name: z.literal("turn-wait"),
              })
              .optional(),
          }),
        ])
        .optional(),
      z
        .object({
          project: z.string().optional(),
          bindingId: z.string().optional(),
          displayText: z.string().optional(),
          hold: z
            .union([
              z.literal("stop"),
              z.object({
                at: z.number(),
                after: z.string(),
                since: z.number().optional(),
              }),
            ])
            .optional(),
        })
        .optional(),
    ]),
  "mako:live-prompt-versions": () => z.tuple([z.string()]),
  "mako:live-read": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({
          kind: z.literal("snapshot"),
          wide: z.literal(true).optional(),
          passive: z
            .union([z.literal("project"), z.literal("peer")])
            .optional(),
          via: z
            .array(
              z.object({
                thread: z.string(),
                session: z.string(),
                conversation: z.string(),
                harness: z.string(),
                generation: z.number(),
                nativeId: z.string().optional(),
              })
            )
            .optional(),
          opening: z.literal(true).optional(),
          pageRequests: z.literal(true).optional(),
          outputs: z.union([z.literal(true), z.array(z.string())]).optional(),
          prefix: z.union([z.string(), z.literal(true)]).optional(),
          from: z.object({ blocks: z.number(), base: z.number() }).optional(),
          epoch: z.string().optional(),
          confirmCopy: z.string().optional(),
          ifCurrent: z
            .object({ token: z.string(), revision: z.number() })
            .optional(),
          pack: z
            .object({ zstd: z.literal(1), base: z.string().optional() })
            .optional(),
          lean: z.literal(true).optional(),
          why: z.string().optional(),
        }),
        z.object({
          kind: z.literal("earlier"),
          token: z.string(),
          before: z.object({ blocks: z.number(), base: z.number() }),
          passive: z
            .union([z.literal("project"), z.literal("peer")])
            .optional(),
          via: z
            .array(
              z.object({
                thread: z.string(),
                session: z.string(),
                conversation: z.string(),
                harness: z.string(),
                generation: z.number(),
                nativeId: z.string().optional(),
              })
            )
            .optional(),
          receiptPrefix: z.literal(true).optional(),
          lean: z.literal(true).optional(),
        }),
        z.object({
          kind: z.literal("range"),
          token: z.string(),
          from: z.object({ blocks: z.number(), base: z.number() }),
          to: z.object({ blocks: z.number(), base: z.number() }),
        }),
        z.object({
          kind: z.literal("detail"),
          token: z.string(),
          at: z.union([
            z.object({ kind: z.literal("live"), index: z.number() }),
            z.object({ kind: z.literal("base"), id: z.string() }),
          ]),
        }),
        z.object({
          kind: z.literal("original"),
          token: z.string(),
          at: z.union([
            z.object({ kind: z.literal("live"), index: z.number() }),
            z.object({ kind: z.literal("base"), id: z.string() }),
          ]),
        }),
        z.object({
          kind: z.literal("part"),
          record: z.string(),
          offset: z.number(),
          via: z
            .array(
              z.object({
                thread: z.string(),
                session: z.string(),
                conversation: z.string(),
                harness: z.string(),
                generation: z.number(),
                nativeId: z.string().optional(),
              })
            )
            .optional(),
          pack: z
            .object({ zstd: z.literal(1), base: z.string().optional() })
            .optional(),
        }),
        z.object({
          kind: z.literal("prompts"),
          token: z.string(),
          before: z.object({ blocks: z.number(), base: z.number() }).optional(),
        }),
        z.object({
          kind: z.literal("prompt"),
          token: z.string(),
          at: z.union([
            z.object({ side: z.literal("live"), index: z.number() }),
            z.object({
              side: z.literal("base"),
              index: z.number(),
              id: z.string().optional(),
            }),
          ]),
        }),
      ]),
    ]),
  "mako:live-resend": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.union([z.literal("mako:live-action"), z.literal("mako:live-prompt")]),
      z.array(
        z.union([
          z.object({ kind: z.literal("absent") }),
          z.object({ kind: z.literal("value"), value: z.json() }),
        ])
      ),
    ]),
  "mako:live-review": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("changes") }),
        z.object({ kind: z.literal("branch"), base: z.string() }),
        z.object({
          kind: z.literal("commit"),
          sha: z.string(),
          title: z.string().optional(),
        }),
      ]),
      z
        .object({
          model: z.string().optional(),
          options: z
            .record(z.string(), z.union([z.boolean(), z.string()]))
            .optional(),
        })
        .optional(),
    ]),
  "mako:live-rewind": () =>
    z.tuple([
      z.string(),
      z.object({
        id: z.string(),
        requestId: z.string(),
        expectedId: z.string(),
        position: z.union([z.literal("before"), z.literal("after")]).optional(),
      }),
    ]),
  "mako:live-rewind-preview": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.union([z.literal("before"), z.literal("after")]).optional(),
    ]),
  "mako:live-rewind-recover": () => z.tuple([]),
  "mako:live-side-question": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("ask"), question: z.string() }),
        z.object({ kind: z.literal("stop") }),
        z.object({ kind: z.literal("close") }),
      ]),
    ]),
  "mako:live-sign-in-readiness": () => z.tuple([z.string()]),
  "mako:live-sign-in-resume": () => z.tuple([z.string(), z.boolean()]),
  "mako:live-snapshot": () => z.tuple([z.string()]),
  "mako:live-start": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({
        projectApexAccount: z.union([z.null(), z.string()]).optional(),
        initialRequest: z
          .object({
            id: z.string(),
            text: z.string(),
            attachments: z.array(
              z.object({
                name: z.string(),
                mimeType: z.string(),
                size: z.number().optional(),
                data: z.string().optional(),
                path: z.string().optional(),
                inlineImage: z.literal(true).optional(),
                upload: z.string().optional(),
              })
            ),
            grants: z.array(z.string()).optional(),
          })
          .optional(),
        conversationId: z.string(),
        resume: z.string().optional(),
        title: z.string().optional(),
        placeholderTitle: z.boolean().optional(),
        threadPath: z.string().optional(),
        displayPrompt: z.string().optional(),
        modeId: z.string().optional(),
        launchModeId: z.string().optional(),
        tuning: z
          .object({
            model: z.string().optional(),
            options: z
              .record(z.string(), z.union([z.boolean(), z.string()]))
              .optional(),
          })
          .optional(),
        account: z.string().optional(),
        session: z.string().optional(),
        worktree: z.boolean().optional(),
        worktreeStart: z
          .union([
            z.object({ kind: z.literal("from"), ref: z.string() }),
            z.object({
              kind: z.literal("branch"),
              branch: z.string(),
              make: z.object({ from: z.string().optional() }).optional(),
            }),
            z.object({
              kind: z.literal("pull"),
              number: z.number(),
              branch: z.string(),
              cross: z.boolean(),
            }),
          ])
          .optional(),
        purpose: z.literal("setup").optional(),
        goal: z
          .object({ objective: z.string(), tokenBudget: z.number().optional() })
          .optional(),
        goalGrants: z.array(z.string()).optional(),
        review: z
          .union([
            z.object({ kind: z.literal("changes") }),
            z.object({ kind: z.literal("branch"), base: z.string() }),
            z.object({
              kind: z.literal("commit"),
              sha: z.string(),
              title: z.string().optional(),
            }),
          ])
          .optional(),
        cloud: z
          .object({
            repository: z
              .object({ url: z.string(), branch: z.string().optional() })
              .optional(),
            bring: z.literal(true).optional(),
            desktop: z.literal(true).optional(),
          })
          .optional(),
        device: z.string().optional(),
        listedProject: z
          .object({
            account: z.string(),
            device: z.string(),
            generation: z.number(),
            session: z.string(),
            thread: z.string(),
            conversation: z.string(),
          })
          .optional(),
        webSource: z
          .object({
            account: z.string(),
            device: z.string().optional(),
            generation: z.number(),
            session: z.string(),
            thread: z.string(),
            conversation: z.string(),
            folder: z.string(),
            branch: z.string().optional(),
          })
          .optional(),
        parent: z
          .object({
            parent: z.string(),
            op: z.string(),
            name: z.string(),
            role: z.union([
              z.literal("lead"),
              z.literal("worker"),
              z.literal("reviewer"),
              z.literal("verifier"),
              z.literal("researcher"),
            ]),
            origin: z.union([
              z.literal("started"),
              z.literal("attached"),
              z.literal("discovered"),
              z.literal("linked"),
            ]),
            asked: z.object({
              brief: z.object({
                objective: z.string(),
                doneWhen: z.array(z.string()).optional(),
                boundaries: z.array(z.string()).optional(),
                output: z.string().optional(),
                packet: z
                  .object({
                    goal: z.string().optional(),
                    decisions: z.array(z.string()).optional(),
                    rejected: z.array(z.string()).optional(),
                    patterns: z.array(z.string()).optional(),
                    sourceRef: z.string().optional(),
                  })
                  .optional(),
              }),
              harness: z.string().optional(),
              model: z.string().optional(),
              reasoning: z.string().optional(),
              fast: z.boolean().optional(),
              rule: z.number().optional(),
              access: z
                .union([
                  z.literal("ask"),
                  z.literal("auto"),
                  z.literal("full"),
                  z.literal("deny"),
                  z.literal("plan"),
                  z.literal("edits"),
                  z.literal("chat"),
                ])
                .optional(),
              place: z.string().optional(),
              workspace: z
                .object({
                  branch: z.string().optional(),
                  base: z.string().optional(),
                })
                .optional(),
              mode: z
                .union([z.literal("wait"), z.literal("background")])
                .optional(),
              wake: z
                .union([
                  z.literal("never"),
                  z.literal("decisions"),
                  z.literal("finish"),
                ])
                .optional(),
              touches: z.array(z.string()).optional(),
              proceed: z.string().optional(),
              placedBecause: z.string().optional(),
            }),
            parentSession: z.string(),
            startedBy: z.union([
              z.object({ kind: z.literal("person"), principal: z.string() }),
              z.object({ kind: z.literal("agent"), session: z.string() }),
              z.object({
                kind: z.literal("service"),
                name: z.union([
                  z.literal("apex"),
                  z.literal("handoff"),
                  z.literal("goal"),
                  z.literal("workspace"),
                  z.literal("turn-wait"),
                  z.literal("catalog"),
                  z.literal("migration"),
                  z.literal("auto-continue"),
                  z.literal("relay"),
                  z.literal("pull-watch"),
                ]),
              }),
            ]),
            remote: z
              .object({
                device: z.string(),
                access: z.union([
                  z.literal("ask"),
                  z.literal("auto"),
                  z.literal("full"),
                  z.literal("deny"),
                  z.literal("plan"),
                  z.literal("edits"),
                  z.literal("chat"),
                ]),
                conversation: z.string().optional(),
                heard: z.number().optional(),
                account: z.literal(true).optional(),
                source: z
                  .object({
                    account: z.string(),
                    device: z.string(),
                    name: z.string(),
                  })
                  .optional(),
                rules: z
                  .object({
                    forFins: z.string().optional(),
                    apexFins: z.string().optional(),
                    roleRules: z
                      .array(
                        z.object({
                          id: z.string(),
                          when: z.string(),
                          target: z.object({
                            harness: z.string(),
                            account: z.string().optional(),
                            settings: z
                              .object({
                                model: z.string().optional(),
                                options: z
                                  .record(
                                    z.string(),
                                    z.union([z.boolean(), z.string()])
                                  )
                                  .optional(),
                              })
                              .optional(),
                          }),
                          role: z
                            .union([
                              z.literal("lead"),
                              z.literal("worker"),
                              z.literal("reviewer"),
                              z.literal("verifier"),
                              z.literal("researcher"),
                            ])
                            .optional(),
                        })
                      )
                      .optional(),
                  })
                  .optional(),
              })
              .optional(),
            source: z
              .object({
                version: z.literal(1),
                repository: z.object({
                  url: z.string(),
                  branch: z.string().optional(),
                }),
                commit: z.string(),
                cwd: z.string(),
                sha256: z.string(),
                project: z
                  .object({
                    path: z.string(),
                    others: z.array(
                      z.object({
                        path: z.string(),
                        repository: z.object({
                          url: z.string(),
                          branch: z.string().optional(),
                        }),
                        commit: z.string(),
                      })
                    ),
                  })
                  .optional(),
              })
              .optional(),
            tuned: z
              .object({
                source: z.union([
                  z.literal("apex"),
                  z.literal("harness"),
                  z.literal("rule"),
                  z.literal("fins"),
                  z.literal("mako"),
                  z.literal("asked"),
                  z.literal("used"),
                  z.literal("connection"),
                ]),
                model: z.string().optional(),
                words: z
                  .object({
                    model: z.string(),
                    reasoning: z.string().optional(),
                    fast: z.literal(true).optional(),
                  })
                  .optional(),
                note: z.string().optional(),
                rerouted: z
                  .object({
                    from: z.string(),
                    until: z.number().optional(),
                    instead: z.string().optional(),
                    account: z.string().optional(),
                    window: z.string().optional(),
                    to: z
                      .union([
                        z.object({
                          why: z.literal("account"),
                          harness: z.string(),
                          account: z.string(),
                          label: z.string(),
                        }),
                        z.object({
                          why: z.literal("connection"),
                          harness: z.string(),
                          connection: z.string(),
                          connectionName: z.string(),
                          model: z.string(),
                        }),
                        z.object({
                          why: z.literal("harness"),
                          harness: z.string(),
                        }),
                      ])
                      .optional(),
                    at: z.number().optional(),
                    line: z.string().optional(),
                  })
                  .optional(),
                rule: z
                  .object({ when: z.string(), n: z.number().optional() })
                  .optional(),
              })
              .optional(),
            placed: z
              .object({
                target: z.union([
                  z.object({
                    kind: z.literal("device"),
                    device: z.string(),
                    name: z.string(),
                  }),
                  z.object({ kind: z.literal("cloud"), thread: z.string() }),
                ]),
                moving: z
                  .object({ thread: z.string(), move: z.string() })
                  .optional(),
                session: z.string().optional(),
                conversation: z.string().optional(),
                working: z.boolean().optional(),
                epoch: z.number().optional(),
                unconfirmedAt: z.number().optional(),
                machine: z
                  .object({ name: z.string(), generation: z.number() })
                  .optional(),
                stop: z
                  .object({
                    at: z.number(),
                    why: z.string(),
                    unanswered: z.number().optional(),
                    told: z.literal(true).optional(),
                  })
                  .optional(),
                said: z
                  .object({ owner: z.number(), seq: z.number() })
                  .optional(),
                recorded: z.literal(true).optional(),
                routed: z.literal(true).optional(),
                owner: z.string().min(1).max(512).optional(),
                heardAt: z.number().optional(),
                model: z.string().optional(),
                runsOn: z
                  .object({
                    model: z.string(),
                    reasoning: z.string().optional(),
                    fast: z.literal(true).optional(),
                  })
                  .optional(),
              })
              .optional(),
          })
          .optional(),
        apex: z
          .object({
            name: z.string(),
            from: z.union([z.literal("thread"), z.literal("new")]),
            by: z.union([z.literal("agent"), z.literal("person")]),
            description: z.string().optional(),
            purpose: z.string().optional(),
            proposed: z
              .object({
                text: z.string(),
                why: z.string(),
                at: z.number(),
                base: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        apiRun: z
          .object({
            key: z.string(),
            name: z.string(),
            places: z.array(z.string()),
            handed: z.string().optional(),
          })
          .optional(),
      }),
    ]),
  "mako:live-state": () => z.tuple([z.string()]),
  "mako:live-steer-queued": () =>
    z.tuple([
      z.string(),
      z.object({
        kind: z.literal("steer-queued"),
        id: z.string(),
        requestId: z.string(),
        queuedRequestId: z.string(),
        text: z.string(),
        attachments: z.array(
          z.object({
            name: z.string(),
            mimeType: z.string(),
            size: z.number().optional(),
            data: z.string().optional(),
            path: z.string().optional(),
            inlineImage: z.literal(true).optional(),
            upload: z.string().optional(),
          })
        ),
        displayText: z.string().optional(),
      }),
    ]),
  "mako:live-stop-agent": () => z.tuple([z.string(), z.string()]),
  "mako:live-suggest": () => z.tuple([z.string()]),
  "mako:live-transfer": () =>
    z.tuple([
      z.string(),
      z.object({
        id: z.string(),
        provider: z.string(),
        text: z.string(),
        attachments: z.array(
          z.object({
            name: z.string(),
            mimeType: z.string(),
            size: z.number().optional(),
            data: z.string().optional(),
            path: z.string().optional(),
            inlineImage: z.literal(true).optional(),
            upload: z.string().optional(),
          })
        ),
        recoveryOf: z.string().optional(),
        bindingId: z.string().optional(),
        displayText: z.string().optional(),
        tuning: z
          .object({
            model: z.string().optional(),
            options: z
              .record(z.string(), z.union([z.boolean(), z.string()]))
              .optional(),
          })
          .optional(),
        modeId: z.string().optional(),
        access: z
          .union([
            z.literal("ask"),
            z.literal("auto"),
            z.literal("full"),
            z.literal("plan"),
            z.literal("edits"),
            z.literal("chat"),
          ])
          .optional(),
        account: z.string().optional(),
        grants: z.array(z.string()).optional(),
        notification: z.literal(true).optional(),
      }),
    ]),
  "mako:live-turn-changes": () =>
    z.tuple([z.string(), z.string(), z.string().optional()]),
  "mako:live-turn-diff": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z.object({ only: z.boolean().optional() }).optional(),
    ]),
  "mako:live-turn-hunks": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.string(),
      z.object({ context: z.number().optional() }).optional(),
    ]),
  "mako:live-turn-media": () => z.tuple([z.string(), sharedInput8()]),
  "mako:live-turn-undo": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("turn"), requestId: z.string() }),
        z.object({ kind: z.literal("thread") }),
      ]),
      z.string(),
    ]),
  "mako:live-turn-undo-preview": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("turn"), requestId: z.string() }),
        z.object({ kind: z.literal("thread") }),
      ]),
    ]),
  "mako:live-turn-writers": () => z.tuple([z.string(), z.string(), z.string()]),
  "mako:live-wait-stop": () => z.tuple([z.string(), z.string()]),
  "mako:lost-versions": () =>
    z.tuple([
      z.union([
        z.object({ thread: z.string() }),
        z.object({ path: z.string() }),
      ]),
    ]),
  "mako:machine-leaving": () =>
    z.tuple([z.union([z.literal("suspend"), z.literal("shutdown")])]),
  "mako:machine-setup-again": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:machine-setup-known": () => z.tuple([]),
  "mako:machine-setup-start": () =>
    z.tuple([
      z.object({
        ssh: z.string(),
        name: z.string().optional(),
        harnesses: z.array(z.string()).optional(),
      }),
    ]),
  "mako:machine-setup-stop": () => z.tuple([z.string()]),
  "mako:machine-setups": () => z.tuple([]),
  "mako:machine-slot-close": () =>
    z.tuple([z.object({ deployment: z.string(), id: z.string() })]),
  "mako:machine-slot-fetch": () =>
    z.tuple([
      z.object({
        deployment: z.string(),
        id: z.string(),
        port: z.number(),
        method: z.union([
          z.literal("GET"),
          z.literal("HEAD"),
          z.literal("POST"),
          z.literal("PUT"),
          z.literal("PATCH"),
          z.literal("DELETE"),
        ]),
        path: z.string(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.string().optional(),
      }),
    ]),
  "mako:machine-slot-has": () => z.tuple([z.string()]),
  "mako:machine-slot-list": () => z.tuple([z.string()]),
  "mako:machine-slot-open": () =>
    z.tuple([
      z.object({
        deployment: z.string(),
        key: z.object({ machine: z.string(), generation: z.number() }),
        image: z.string(),
        size: z.object({ vcpu: z.number(), memoryMiB: z.number() }),
        labels: z.record(z.string(), z.string()),
        agent: z.string(),
      }),
    ]),
  "mako:machine-slot-pause": () =>
    z.tuple([z.object({ deployment: z.string(), id: z.string() })]),
  "mako:machine-slot-resume": () =>
    z.tuple([z.object({ deployment: z.string(), id: z.string() })]),
  "mako:machine-slot-status": () =>
    z.tuple([z.object({ deployment: z.string(), id: z.string() })]),
  "mako:machine-slot-take": () =>
    z.tuple([
      z.object({
        sha256: z.string(),
        files: z.array(
          z.object({
            name: z.string(),
            base64: z.string(),
            executable: z.boolean().optional(),
          })
        ),
      }),
    ]),
  "mako:machine-slots-set": () => z.tuple([z.boolean()]),
  "mako:machine-slots-setting": () => z.tuple([]),
  "mako:machine-woke": () =>
    z.tuple([z.union([z.literal("resume"), z.literal("unlock-screen")])]),
  "mako:machines-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("wake"),
          z.literal("remove"),
          z.literal("add"),
          z.literal("read"),
        ]),
        device: z.string().optional(),
        ssh: z.string().optional(),
        name: z.string().optional(),
        harnesses: z.array(z.string()).optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:mako-footprint": () => z.tuple([]),
  "mako:mcp-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("list"),
          z.literal("remove"),
          z.literal("add"),
          z.literal("edit"),
        ]),
        name: z.string().optional(),
        scope: z
          .union([z.literal("project"), z.literal("thread"), z.literal("you")])
          .optional(),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        url: z.string().optional(),
        secrets: z.array(z.string()).optional(),
        why: z.string().optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:mcp-discover": () => z.tuple([]),
  "mako:mcp-list-change": () =>
    z.tuple([
      z.union([
        z.object({
          action: z.literal("put"),
          server: z.union([
            z.intersection(
              z.object({
                name: z.string(),
                enabled: z.boolean(),
                secrets: z.array(z.string()),
                project: z.string().optional(),
              }),
              z.object({
                transport: z.literal("stdio"),
                command: z.string(),
                args: z.array(z.string()),
              })
            ),
            z.intersection(
              z.object({
                name: z.string(),
                enabled: z.boolean(),
                secrets: z.array(z.string()),
                project: z.string().optional(),
              }),
              z.object({
                transport: z.union([z.literal("http"), z.literal("sse")]),
                url: z.string(),
                auth: z.literal("oauth").optional(),
              })
            ),
          ]),
          replaces: z.string().optional(),
        }),
        z.object({
          action: z.literal("enable"),
          name: z.string(),
          enabled: z.boolean(),
        }),
        z.object({ action: z.literal("remove"), name: z.string() }),
        z.object({
          action: z.literal("secret"),
          name: z.string(),
          secret: z.string(),
          value: z.union([z.null(), z.string()]),
        }),
      ]),
    ]),
  "mako:mcp-list-sign-in": () => z.tuple([z.string(), z.string().optional()]),
  "mako:mcp-list-sign-out": () => z.tuple([z.string(), z.string().optional()]),
  "mako:mcp-retry": () => z.tuple([z.string()]),
  "mako:mcp-secret-provide": () =>
    z.tuple([z.string(), z.string(), z.string(), z.string().optional()]),
  "mako:mcp-sign-in": () => z.tuple([z.string(), z.string()]),
  "mako:mcp-sign-ins": () => z.tuple([]),
  "mako:mcp-sync-apply": () =>
    z.tuple([
      z.string(),
      z.object({
        provider: z.string(),
        account: z.string(),
        scope: z.union([z.literal("workspace"), z.literal("user")]),
      }),
    ]),
  "mako:mcp-sync-preview": () =>
    z.tuple([
      z.string(),
      z.object({
        provider: z.string(),
        account: z.string(),
        scope: z.union([z.literal("workspace"), z.literal("user")]),
      }),
    ]),
  "mako:measure-update-again": () => z.tuple([]),
  "mako:memory-forget": () => z.tuple([z.string()]),
  "mako:memory-put": () =>
    z.tuple([
      z.object({
        id: z.string(),
        scope: z.union([
          z.literal("folder"),
          z.literal("you"),
          z.literal("you-folder"),
        ]),
        topic: z.string(),
        lesson: z.string(),
        savedAt: z.number(),
        confirmedAt: z.number(),
        folder: z.string().optional(),
        by: z.string().optional(),
        kind: z.union([z.literal("decision"), z.literal("lesson")]).optional(),
        priority: z.literal(true).optional(),
        quote: z.string().optional(),
        saidBy: z.union([z.literal("agent"), z.literal("person")]).optional(),
        supersededBy: z.string().optional(),
      }),
    ]),
  "mako:memory-recall": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        query: z.string().optional(),
        scope: z
          .union([
            z.literal("folder"),
            z.literal("you"),
            z.literal("you-folder"),
          ])
          .optional(),
        limit: z.number().optional(),
        conversation: z.string().optional(),
      }),
    ]),
  "mako:memory-save": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        scope: z.union([
          z.literal("folder"),
          z.literal("you"),
          z.literal("you-folder"),
        ]),
        topic: z.string(),
        lesson: z.string(),
        kind: z.union([z.literal("decision"), z.literal("lesson")]).optional(),
        quote: z.string().optional(),
        replaces: z.string().optional(),
        rule: z.boolean().optional(),
        folder: z.string().optional(),
        merges: z.array(z.string()).optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:merge-pull": () =>
    z.tuple([
      z.union([z.literal("merge"), z.literal("squash"), z.literal("rebase")]),
      z.literal("app").optional(),
    ]),
  "mako:model-connection-add": () =>
    z.tuple([
      z.object({
        name: z.string().optional(),
        models: z.array(
          z.object({
            id: z.string(),
            name: z.string().optional(),
            contextTokens: z.number().optional(),
          })
        ),
        provider: z.string(),
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      }),
    ]),
  "mako:model-connection-check": () =>
    z.tuple([
      z.object({
        provider: z.string(),
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      }),
    ]),
  "mako:model-connection-enable": () => z.tuple([z.string(), z.boolean()]),
  "mako:model-connection-local": () => z.tuple([]),
  "mako:model-connection-remove": () => z.tuple([z.string()]),
  "mako:model-connection-test": () => z.tuple([z.string()]),
  "mako:model-connections": () => z.tuple([]),
  "mako:model-trace": () =>
    z.tuple([
      z.union([z.object({ live: z.string() }), z.object({ path: z.string() })]),
      z.object({
        ids: z.array(z.string()),
        at: z.number().optional(),
        words: z.string().optional(),
      }),
    ]),
  "mako:move-answer": () =>
    z.tuple([z.object({ move: z.string(), waitMs: z.number().optional() })]),
  "mako:move-arrive": () =>
    z.tuple([
      z.object({
        move: z.string(),
        folder: z.string(),
        sessions: z.array(
          z.object({
            harness: z.string(),
            nativeId: z.string(),
            holdings: z.record(z.string(), z.number()).optional(),
            open: z
              .object({
                conversationId: z.string(),
                cwd: z.string().optional(),
                modeId: z.string().optional(),
                tuning: z
                  .object({
                    model: z.string().optional(),
                    options: z
                      .record(z.string(), z.union([z.boolean(), z.string()]))
                      .optional(),
                  })
                  .optional(),
                account: z.string().optional(),
              })
              .optional(),
            interchangeable: z
              .object({ from: z.string(), through: z.string() })
              .optional(),
          })
        ),
        checkpoint: z
          .object({
            version: z.literal(1),
            sha256: z.string(),
            bytes: z.number(),
            head: z.string(),
            index: z.string(),
            work: z.string(),
            branch: z.string().optional(),
          })
          .optional(),
        handoff: z
          .object({
            move: z.string(),
            source: z.union([
              z.object({ kind: z.literal("device"), device: z.string() }),
              z.object({ kind: z.literal("cloud"), runtime: z.string() }),
            ]),
            target: z.union([
              z.object({ kind: z.literal("device"), device: z.string() }),
              z.object({ kind: z.literal("cloud"), runtime: z.string() }),
            ]),
            releasedAt: z.number(),
            thread: z.object({
              id: z.string(),
              owner: z.string(),
              title: z.string().optional(),
              titleSource: z
                .union([
                  z.literal("auto"),
                  z.literal("user"),
                  z.literal("frozen"),
                ])
                .optional(),
              originalTitle: z.string().optional(),
            }),
            sessions: z.array(
              z.object({
                id: z.string(),
                origin: z.union([
                  z.literal("new"),
                  z.literal("started"),
                  z.literal("imported"),
                  z.literal("captured"),
                  z.literal("fork"),
                ]),
                position: z.number(),
                generation: z.number(),
                journals: z.array(z.string()),
                parent: z.string().optional(),
              })
            ),
            account: z.string().min(1).max(512).optional(),
          })
          .optional(),
        nativeGroup: z.literal(true).optional(),
        fin: z.string().optional(),
        carry: z.object({ sha256: z.string(), bytes: z.number() }).optional(),
        others: z
          .array(
            z.object({
              path: z.string(),
              url: z.string(),
              checkpoint: z.object({
                version: z.literal(1),
                sha256: z.string(),
                bytes: z.number(),
                head: z.string(),
                index: z.string(),
                work: z.string(),
                branch: z.string().optional(),
              }),
              branch: z.string().optional(),
            })
          )
          .optional(),
      }),
    ]),
  "mako:move-bytes": () =>
    z.tuple([
      z.object({ move: z.string(), scope: z.string(), command: z.json() }),
    ]),
  "mako:move-depart": () =>
    z.tuple([
      z.object({
        move: z.string(),
        folder: z.string(),
        conversations: z.array(z.string()),
        device: z.string(),
        carry: z.literal(true).optional(),
      }),
    ]),
  "mako:move-follow": () => z.tuple([z.object({ folder: z.string() })]),
  "mako:move-hand-over": () =>
    z.tuple([
      z.object({ from: z.string(), move: z.string(), request: z.json() }),
    ]),
  "mako:move-ready": () =>
    z.tuple([
      z.object({
        folder: z.string(),
        repositories: z
          .array(
            z.object({
              path: z.string(),
              url: z.string(),
              branch: z.string().optional(),
            })
          )
          .optional(),
        harnesses: z.array(z.string()).optional(),
        launches: z
          .array(
            z.object({
              harness: z.string(),
              tuning: z
                .object({
                  model: z.string().optional(),
                  options: z
                    .record(z.string(), z.union([z.boolean(), z.string()]))
                    .optional(),
                })
                .optional(),
            })
          )
          .optional(),
        runtimes: z
          .record(z.string(), z.union([z.null(), z.string()]))
          .optional(),
        from: z
          .object({
            device: z.string(),
            move: z.string(),
            thread: z.string(),
            repository: z.object({
              url: z.string(),
              branch: z.string().optional(),
            }),
            following: z
              .object({
                parent: z.string(),
                op: z.string(),
                groupMove: z.string(),
              })
              .optional(),
            transfer: z
              .object({
                account: z.string(),
                sender: z.string(),
                receiver: z.string(),
                history: z.array(
                  z.object({
                    commits: z.array(z.string()),
                    published: z.string().optional(),
                  })
                ),
                project: z.string(),
                source: z.union([
                  z.object({ kind: z.literal("device"), device: z.string() }),
                  z.object({ kind: z.literal("cloud"), runtime: z.string() }),
                ]),
                generations: z.array(
                  z.object({ id: z.string(), generation: z.number() })
                ),
                sessions: z.array(
                  z.object({
                    harness: z.string(),
                    nativeId: z.string(),
                    conversationId: z.string(),
                  })
                ),
                desktopRead: z.literal(true).optional(),
              })
              .optional(),
            proof: z
              .object({
                auth: z
                  .object({
                    v: z.union([z.literal(1), z.literal(2)]),
                    cert: z.object({
                      kind: z.literal("runner"),
                      v: z.union([z.literal(1), z.literal(2)]),
                      env: z.string(),
                      account: z.string(),
                      issuer: z.union([
                        z.object({
                          kind: z.literal("platform"),
                          key: z.string(),
                        }),
                        z.object({
                          kind: z.literal("device"),
                          key: z.string(),
                          device: z.string(),
                        }),
                      ]),
                      runner: z.string(),
                      at: z.number(),
                      expires: z.number(),
                      sig: z.union([
                        z.string(),
                        z.object({ p256: z.string(), mldsa: z.string() }),
                      ]),
                      runnerMldsa: z.string().optional(),
                      thread: z.string().optional(),
                      apex: z.string().optional(),
                      machine: z.string().optional(),
                    }),
                    req: z.object({
                      device: z.string(),
                      thread: z.string(),
                      action: z.string(),
                      digest: z.string(),
                      nonce: z.string(),
                      at: z.number(),
                      apex: z.string().optional(),
                    }),
                    sig: z.union([
                      z.string(),
                      z.object({ p256: z.string(), mldsa: z.string() }),
                    ]),
                    grant: z
                      .object({
                        kind: z.literal("grant"),
                        v: z.union([z.literal(1), z.literal(2)]),
                        id: z.string(),
                        env: z.string(),
                        account: z.string(),
                        device: z.string(),
                        key: z.string(),
                        scope: z.union([
                          z.object({
                            kind: z.literal("thread"),
                            thread: z.string(),
                            label: z.string(),
                          }),
                          z.object({
                            kind: z.literal("apex"),
                            apex: z.string(),
                            label: z.string(),
                          }),
                        ]),
                        caps: z.array(
                          z.union([
                            z.literal("run"),
                            z.literal("files"),
                            z.literal("computer"),
                            z.literal("ports"),
                            z.literal("sign-ins"),
                          ])
                        ),
                        at: z.number(),
                        expires: z.number(),
                        sig: z.union([
                          z.string(),
                          z.object({ p256: z.string(), mldsa: z.string() }),
                        ]),
                        renews: z.string().optional(),
                      })
                      .optional(),
                  })
                  .optional(),
                hybrid: z
                  .object({
                    v: z.union([z.literal(1), z.literal(2)]),
                    cert: z.object({
                      kind: z.literal("runner"),
                      v: z.union([z.literal(1), z.literal(2)]),
                      env: z.string(),
                      account: z.string(),
                      issuer: z.union([
                        z.object({
                          kind: z.literal("platform"),
                          key: z.string(),
                        }),
                        z.object({
                          kind: z.literal("device"),
                          key: z.string(),
                          device: z.string(),
                        }),
                      ]),
                      runner: z.string(),
                      at: z.number(),
                      expires: z.number(),
                      sig: z.union([
                        z.string(),
                        z.object({ p256: z.string(), mldsa: z.string() }),
                      ]),
                      runnerMldsa: z.string().optional(),
                      thread: z.string().optional(),
                      apex: z.string().optional(),
                      machine: z.string().optional(),
                    }),
                    req: z.object({
                      device: z.string(),
                      thread: z.string(),
                      action: z.string(),
                      digest: z.string(),
                      nonce: z.string(),
                      at: z.number(),
                      apex: z.string().optional(),
                    }),
                    sig: z.union([
                      z.string(),
                      z.object({ p256: z.string(), mldsa: z.string() }),
                    ]),
                    grant: z
                      .object({
                        kind: z.literal("grant"),
                        v: z.union([z.literal(1), z.literal(2)]),
                        id: z.string(),
                        env: z.string(),
                        account: z.string(),
                        device: z.string(),
                        key: z.string(),
                        scope: z.union([
                          z.object({
                            kind: z.literal("thread"),
                            thread: z.string(),
                            label: z.string(),
                          }),
                          z.object({
                            kind: z.literal("apex"),
                            apex: z.string(),
                            label: z.string(),
                          }),
                        ]),
                        caps: z.array(
                          z.union([
                            z.literal("run"),
                            z.literal("files"),
                            z.literal("computer"),
                            z.literal("ports"),
                            z.literal("sign-ins"),
                          ])
                        ),
                        at: z.number(),
                        expires: z.number(),
                        sig: z.union([
                          z.string(),
                          z.object({ p256: z.string(), mldsa: z.string() }),
                        ]),
                        renews: z.string().optional(),
                      })
                      .optional(),
                  })
                  .optional(),
              })
              .optional(),
            project: z
              .object({ folder: z.string(), name: z.string() })
              .optional(),
          })
          .optional(),
      }),
    ]),
  "mako:move-refuse": () =>
    z.tuple([
      z.object({
        move: z.string(),
        from: z.string(),
        reason: z.string(),
        handoff: z
          .object({
            move: z.string(),
            source: z.union([
              z.object({ kind: z.literal("device"), device: z.string() }),
              z.object({ kind: z.literal("cloud"), runtime: z.string() }),
            ]),
            target: z.union([
              z.object({ kind: z.literal("device"), device: z.string() }),
              z.object({ kind: z.literal("cloud"), runtime: z.string() }),
            ]),
            releasedAt: z.number(),
            thread: z.object({
              id: z.string(),
              owner: z.string(),
              title: z.string().optional(),
              titleSource: z
                .union([
                  z.literal("auto"),
                  z.literal("user"),
                  z.literal("frozen"),
                ])
                .optional(),
              originalTitle: z.string().optional(),
            }),
            sessions: z.array(
              z.object({
                id: z.string(),
                origin: z.union([
                  z.literal("new"),
                  z.literal("started"),
                  z.literal("imported"),
                  z.literal("captured"),
                  z.literal("fork"),
                ]),
                position: z.number(),
                generation: z.number(),
                journals: z.array(z.string()),
                parent: z.string().optional(),
              })
            ),
            account: z.string().min(1).max(512).optional(),
          })
          .optional(),
      }),
    ]),
  "mako:move-stage": () =>
    z.tuple([
      z.object({
        move: z.string(),
        folder: z.string(),
        checkpoint: z.object({
          version: z.literal(1),
          sha256: z.string(),
          bytes: z.number(),
          head: z.string(),
          index: z.string(),
          work: z.string(),
          branch: z.string().optional(),
        }),
        sessions: z.array(
          z.object({
            harness: z.string(),
            nativeId: z.string(),
            holdings: z.record(z.string(), z.number()).optional(),
          })
        ),
        carry: z.object({ sha256: z.string(), bytes: z.number() }).optional(),
      }),
    ]),
  "mako:move-stay": () =>
    z.tuple([
      z.object({ move: z.string(), device: z.string(), reason: z.string() }),
    ]),
  "mako:native-authoring-apply": () =>
    z.tuple([
      z.object({
        provider: z.string(),
        family: z.union([
          z.literal("mcp"),
          z.literal("hooks"),
          z.literal("commands"),
        ]),
        cwd: z.string(),
      }),
      sharedInput9(),
      z.union([z.null(), z.string()]),
    ]),
  "mako:native-authoring-catalog": () => z.tuple([]),
  "mako:native-authoring-preview": () =>
    z.tuple([
      z.object({
        provider: z.string(),
        family: z.union([
          z.literal("mcp"),
          z.literal("hooks"),
          z.literal("commands"),
        ]),
        cwd: z.string(),
      }),
      sharedInput9(),
    ]),
  "mako:native-authoring-view": () =>
    z.tuple([
      z.object({
        provider: z.string(),
        family: z.union([
          z.literal("mcp"),
          z.literal("hooks"),
          z.literal("commands"),
        ]),
        cwd: z.string(),
      }),
    ]),
  "mako:native-dismiss": () => z.tuple([z.string()]),
  "mako:native-edit-queued": () => z.tuple([sharedInput7()]),
  "mako:native-receipt": () => z.tuple([z.string()]),
  "mako:native-requests": () => z.tuple([]),
  "mako:native-routing": () => z.tuple([]),
  "mako:native-submit": () =>
    z.tuple([
      z.object({
        id: z.string(),
        path: z.string(),
        text: z.string(),
        attachments: z.array(
          z.object({
            name: z.string(),
            mimeType: z.string(),
            size: z.number().optional(),
            data: z.string().optional(),
            path: z.string().optional(),
            inlineImage: z.literal(true).optional(),
            upload: z.string().optional(),
          })
        ),
        tuning: z
          .object({
            model: z.string().optional(),
            options: z
              .record(z.string(), z.union([z.boolean(), z.string()]))
              .optional(),
          })
          .optional(),
      }),
    ]),
  "mako:navigate-tree": () => z.tuple([z.string()]),
  "mako:new-session": () => z.tuple([]),
  "mako:notice-route": () => z.tuple([]),
  "mako:notification-permission": () => z.tuple([]),
  "mako:notify": () =>
    z.tuple([
      z.object({
        id: z.string(),
        subject: z.string(),
        title: z.string(),
        subtitle: z.string().optional(),
        body: z.string(),
        silent: z.boolean(),
      }),
    ]),
  "mako:notify-dismiss": () => z.tuple([z.string()]),
  "mako:open-in-editor": () => z.tuple([z.string(), z.string().optional()]),
  "mako:open-notification-settings": () => z.tuple([]),
  "mako:open-preview-window": () => z.tuple([]),
  "mako:open-session": () => z.tuple([z.string()]),
  "mako:open-tab": () =>
    z.tuple([
      z
        .object({
          cwd: z.string().optional(),
          sessionPath: z.string().optional(),
        })
        .optional(),
    ]),
  "mako:open-url": () => z.tuple([z.string()]),
  "mako:pause-all": () => z.tuple([]),
  "mako:pause-all-resume": () => z.tuple([z.array(z.string()).optional()]),
  "mako:pause-all-state": () => z.tuple([]),
  "mako:peer-workspace": () =>
    z.tuple([
      z.object({
        cwd: z.string(),
        root: z.string().optional(),
        channel: z.string(),
        args: z.array(z.json()),
        source: z.object({
          account: z.string(),
          device: z.string(),
          generation: z.number(),
          session: z.string(),
          thread: z.string(),
          conversation: z.string(),
        }),
        folder: z.string(),
      }),
      z
        .union([
          z.boolean(),
          z.null(),
          z.string(),
          z.number(),
          z.record(z.string(), z.json()),
          z.array(z.json()),
        ])
        .optional(),
    ]),
  "mako:pick-folder": () => z.tuple([z.string().optional()]),
  "mako:place-checkout": () =>
    z.tuple([
      z.union([
        z.object({ remote: z.string() }),
        z.object({
          project: z.object({
            name: z.string(),
            members: z.array(
              z.object({ path: z.string(), remote: z.string() })
            ),
            identity: z.string().optional(),
          }),
        }),
      ]),
    ]),
  "mako:place-harnesses": () => z.tuple([]),
  "mako:place-reach": () => z.tuple([z.object({ remote: z.string() })]),
  "mako:place-sign-in": () => z.tuple([sharedInput4()]),
  "mako:place-sign-in-wait": () =>
    z.tuple([z.object({ id: z.string(), waitMs: z.number().optional() })]),
  "mako:place-update": () => z.tuple([]),
  "mako:place-version": () => z.tuple([]),
  "mako:plan-build-claim": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({
        thread: z.string().optional(),
        conversation: z.string().optional(),
      }),
      z.union([z.null(), z.number()]),
    ]),
  "mako:plan-build-record": () =>
    z.tuple([
      z.string(),
      z.object({
        at: z.number(),
        conversation: z.string().optional(),
        thread: z.string().optional(),
      }),
    ]),
  "mako:plan-build-release": () => z.tuple([z.string()]),
  "mako:plan-builds": () => z.tuple([]),
  "mako:plugins-dir": () => z.tuple([]),
  "mako:preference-offer": () => z.tuple([z.string(), z.json(), z.number()]),
  "mako:preference-set": () =>
    z.tuple([z.string(), z.json(), z.string().optional()]),
  "mako:preferences": () => z.tuple([]),
  "mako:preferences-file": () => z.tuple([]),
  "mako:prepare-prompt-files": () =>
    z.tuple([
      z.string(),
      z.array(
        z.object({
          name: z.string(),
          mimeType: z.string(),
          size: z.number().optional(),
          data: z.string().optional(),
          path: z.string().optional(),
          inlineImage: z.literal(true).optional(),
          upload: z.string().optional(),
        })
      ),
      z.string(),
    ]),
  "mako:project-apex": () =>
    z.tuple([
      z.string(),
      z.union([z.null(), z.string()]),
      z.string().optional(),
      z.string().optional(),
    ]),
  "mako:project-apex-draft": () =>
    z.tuple([z.string(), z.union([z.null(), z.string()])]),
  "mako:project-apex-release": () =>
    z.tuple([
      z.string(),
      z.union([z.null(), z.string()]),
      z.string().optional(),
    ]),
  "mako:project-app-setup": () => z.tuple([z.string()]),
  "mako:project-board": () =>
    z.tuple([
      z.object({
        folders: z.array(z.string()),
        kind: z.union([z.literal("pulls"), z.literal("issues")]),
        why: z.union([z.literal("look"), z.literal("refresh")]).optional(),
      }),
    ]),
  "mako:project-clone": () =>
    z.tuple([
      z.object({ id: z.string(), repository: z.string(), into: z.string() }),
    ]),
  "mako:project-clone-cancel": () => z.tuple([z.string()]),
  "mako:project-coordinate": () =>
    z.tuple([
      z.object({
        change: z.union([
          z.object({
            kind: z.literal("claim"),
            path: z.string(),
            id: z.string(),
            expectedVersion: z.number(),
          }),
          z.object({
            kind: z.literal("release"),
            id: z.string(),
            expectedVersion: z.number(),
          }),
          z.object({
            summary: z.string(),
            source: z.string(),
            revision: z.string(),
            kind: z.literal("evidence"),
            id: z.string(),
            expectedVersion: z.number(),
            path: z.string().optional(),
          }),
          z.object({
            summary: z.string(),
            evidenceIds: z.array(z.string()),
            kind: z.literal("decide"),
            id: z.string(),
            expectedVersion: z.number(),
          }),
        ]),
        threadId: z.string(),
      }),
    ]),
  "mako:project-coordination": () =>
    z.tuple([z.object({ threadId: z.string() })]),
  "mako:project-create": () =>
    z.tuple([z.object({ path: z.string(), git: z.boolean() })]),
  "mako:project-here": () =>
    z.tuple([
      sharedInput10(),
      z
        .object({
          device: z.string(),
          repositories: z.array(
            z.object({ path: z.string(), remote: z.string() })
          ),
          github: z.boolean(),
        })
        .optional(),
    ]),
  "mako:project-hints": () =>
    z.tuple([
      z.object({
        account: z.string(),
        device: z.string(),
        roots: z.array(z.object({ device: z.string(), folder: z.string() })),
      }),
    ]),
  "mako:project-identities": () => z.tuple([z.array(z.string())]),
  "mako:project-image": () => z.tuple([z.string()]),
  "mako:project-link": () => z.tuple([sharedInput10(), z.string()]),
  "mako:project-mail": () =>
    z.tuple([
      z.union([
        z.intersection(
          z.object({ threadId: z.string() }),
          z.object({ action: z.literal("read") })
        ),
        z.intersection(
          z.object({ threadId: z.string() }),
          z.object({
            action: z.union([z.literal("enable"), z.literal("revoke")]),
            revision: z.string(),
          })
        ),
      ]),
    ]),
  "mako:project-peer": () => z.tuple([z.json(), z.json()]),
  "mako:project-settings": () => z.tuple([z.string()]),
  "mako:project-settings-save": () =>
    z.tuple([
      z.string(),
      z.object({ baseBranch: z.union([z.null(), z.string()]) }),
    ]),
  "mako:project-source": () =>
    z.tuple([
      sharedInput10(),
      z
        .union([z.literal("paired"), z.literal("candidate"), z.literal("sync")])
        .optional(),
    ]),
  "mako:project-staging": () =>
    z.tuple([
      z.union([
        z.object({ threadId: z.string(), action: z.literal("inspect") }),
        z.object({
          threadId: z.string(),
          action: z.union([z.literal("enable"), z.literal("submit")]),
          context: z.string(),
          commit: z.string(),
        }),
        z.object({
          threadId: z.string(),
          action: z.union([z.literal("resume"), z.literal("disable")]),
          context: z.string(),
        }),
      ]),
    ]),
  "mako:project-sync": () =>
    z.tuple([
      z.object({
        account: z.string(),
        device: z.string(),
        roots: z.array(z.object({ device: z.string(), folder: z.string() })),
      }),
      z.boolean().optional(),
    ]),
  "mako:project-variables": () => z.tuple([z.string()]),
  "mako:project-variables-here": () =>
    z.tuple([
      z.string(),
      z.boolean(),
      z
        .object({
          account: z.string(),
          device: z.string(),
          repository: z.union([z.null(), z.string()]),
        })
        .optional(),
    ]),
  "mako:project-variables-remove": () =>
    z.tuple([
      z.string(),
      z.object({
        name: z.string(),
        scope: z.union([
          z.literal("project"),
          z.literal("thread"),
          z.literal("personal"),
        ]),
        thread: z.string().optional(),
      }),
      z
        .object({
          account: z.string(),
          device: z.string(),
          repository: z.union([z.null(), z.string()]),
        })
        .optional(),
    ]),
  "mako:project-variables-write": () =>
    z.tuple([
      z.string(),
      z.object({
        name: z.string(),
        scope: z.union([
          z.literal("project"),
          z.literal("thread"),
          z.literal("personal"),
        ]),
        value: z.string(),
        thread: z.string().optional(),
      }),
      z
        .object({
          account: z.string(),
          device: z.string(),
          repository: z.union([z.null(), z.string()]),
        })
        .optional(),
    ]),
  "mako:prompt": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("followUp"), z.literal("steer")]).optional(),
      z.array(z.object({ mimeType: z.string(), data: z.string() })).optional(),
    ]),
  "mako:prompt-upload": () =>
    z.tuple([
      z.union([
        z.object({
          kind: z.literal("plan"),
          digest: z.string(),
          size: z.number(),
          hashes: z.array(z.string()),
        }),
        z.object({
          kind: z.literal("part"),
          digest: z.string(),
          offset: z.number(),
          data: z.string(),
        }),
        z.object({ kind: z.literal("finish"), digest: z.string() }),
        z.object({ kind: z.literal("limits") }),
        z.object({ kind: z.literal("drop"), digest: z.string() }),
      ]),
    ]),
  "mako:provider-connection-action": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("refresh") }),
        z.object({ kind: z.literal("sign-in-browser") }),
        z.object({ kind: z.literal("sign-in-key"), apiKey: z.string() }),
        z.object({ kind: z.literal("sign-out") }),
      ]),
    ]),
  "mako:provider-connections": () => z.tuple([z.boolean().optional()]),
  "mako:provider-residency": () => z.tuple([]),
  "mako:pull-branches": () => z.tuple([]),
  "mako:pull-request": () => z.tuple([]),
  "mako:pull-request-search": () =>
    z.tuple([
      z.object({ query: z.string().optional(), limit: z.number().optional() }),
    ]),
  "mako:pull-requests": () => z.tuple([z.number().optional()]),
  "mako:quit-client": () => z.tuple([]),
  "mako:read-file": () => z.tuple([z.string()]),
  "mako:read-live-file": () =>
    z.tuple([z.string(), z.string(), z.literal("preview").optional()]),
  "mako:reading-settings": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .object({ on: z.boolean(), previous: z.union([z.null(), z.string()]) })
        .optional(),
    ]),
  "mako:recipe-approve": () => z.tuple([z.string(), z.string()]),
  "mako:reconnect-host": () => z.tuple([]),
  "mako:relaunch": () => z.tuple([]),
  "mako:remembered": () => z.tuple([]),
  "mako:remote-fin": () => z.tuple([z.string(), z.string()]),
  "mako:repo-avatar": () => z.tuple([z.string()]),
  "mako:report-crash": () =>
    z.tuple([
      z.union([z.literal("renderer-error"), z.literal("renderer-rejection")]),
      z.object({
        message: z.string(),
        stack: z.string().optional(),
        source: z.string().optional(),
      }),
    ]),
  "mako:request-notification-permission": () => z.tuple([]),
  "mako:rerun-checks": () => z.tuple([]),
  "mako:resolve-file-references": () =>
    z.tuple([sharedInput2(), z.array(z.string().min(1).max(4_096)).max(400)]),
  "mako:resolve-turn-media": () => z.tuple([sharedInput8()]),
  "mako:restart-client": () => z.tuple([]),
  "mako:restore-version": () => z.tuple([z.string(), z.number()]),
  "mako:reveal": () => z.tuple([z.string(), z.literal("folder").optional()]),
  "mako:reveal-plugins": () => z.tuple([]),
  "mako:review-sessions": () => z.tuple([]),
  "mako:routing-cluster-draft": () => z.tuple([z.string()]),
  "mako:routing-clusters": () => z.tuple([]),
  "mako:routing-move": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ to: z.string() }),
        z.object({ to: z.literal("thread") }),
      ]),
    ]),
  "mako:routing-mute": () => z.tuple([z.string()]),
  "mako:routing-of": () => z.tuple([z.string()]),
  "mako:routing-sent": () =>
    z.tuple([
      z.object({
        request: z.string().optional(),
        conversation: z.string().optional(),
        to: z.string().optional(),
        routed: z.string().optional(),
        level: z.union([
          z.literal("none"),
          z.literal("clear"),
          z.literal("likely"),
          z.literal("unsure"),
        ]),
        why: z.string(),
        cluster: z.string().optional(),
        also: z.string().optional(),
        text: z.string(),
        folder: z.string().optional(),
      }),
    ]),
  "mako:rule-layers": () => z.tuple([z.string().optional()]),
  "mako:run-command": () => z.tuple([z.string(), z.string().optional()]),
  "mako:saved-worktree": () =>
    z.tuple([
      z.object({
        id: z.string(),
        branch: z.string(),
        file: z
          .object({
            revision: z.string(),
            slot: z.string(),
            path: z.string(),
            layer: z.union([
              z.literal("head"),
              z.literal("index"),
              z.literal("work"),
            ]),
          })
          .optional(),
        source: z.object({
          account: z.string(),
          device: z.string(),
          generation: z.number(),
          session: z.string(),
          thread: z.string(),
          conversation: z.string(),
        }),
        folder: z.string(),
      }),
    ]),
  "mako:screen-input": () => z.tuple([z.string(), sharedInput11()]),
  "mako:screen-view-input": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("display"), index: z.number().optional() }),
        z.object({ kind: z.literal("window"), windowId: z.number() }),
      ]),
      z.string(),
      sharedInput11(),
    ]),
  "mako:screen-view-leave": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("display"), index: z.number().optional() }),
        z.object({ kind: z.literal("window"), windowId: z.number() }),
      ]),
      z.string(),
    ]),
  "mako:screen-view-open": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("display"), index: z.number().optional() }),
        z.object({ kind: z.literal("window"), windowId: z.number() }),
      ]),
    ]),
  "mako:screen-view-read": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("display"), index: z.number().optional() }),
        z.object({ kind: z.literal("window"), windowId: z.number() }),
      ]),
      z.string(),
      z.string(),
      z
        .union([z.null(), z.object({ width: z.number(), height: z.number() })])
        .optional(),
    ]),
  "mako:search": () =>
    z.tuple([
      z.string(),
      z
        .object({
          regex: z.boolean().optional(),
          caseSensitive: z.boolean().optional(),
          wholeWord: z.boolean().optional(),
          threads: z.boolean().optional(),
          scope: z.union([z.literal("all"), z.literal("workspace")]).optional(),
        })
        .optional(),
    ]),
  "mako:select-update-source": () => z.tuple([z.string()]),
  "mako:session-reader-history": () => z.tuple([]),
  "mako:set-active-tools": () => z.tuple([z.array(z.string())]),
  "mako:set-auto-compaction": () => z.tuple([z.boolean()]),
  "mako:set-badge-count": () => z.tuple([z.number()]),
  "mako:set-cwd": () => z.tuple([z.string(), z.string().optional()]),
  "mako:set-model": () => z.tuple([z.string(), z.string()]),
  "mako:set-name": () => z.tuple([z.string()]),
  "mako:set-thinking": () =>
    z.tuple([
      z.union([
        z.literal("off"),
        z.literal("minimal"),
        z.literal("low"),
        z.literal("medium"),
        z.literal("high"),
        z.literal("xhigh"),
        z.literal("max"),
      ]),
    ]),
  "mako:set-update-automatic": () => z.tuple([z.boolean()]),
  "mako:settings-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([z.literal("set"), z.literal("read")]),
        setting: z.string().optional(),
        value: z
          .union([z.boolean(), z.string(), z.array(z.string())])
          .optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:setup": () => z.tuple([z.string()]),
  "mako:setup-act": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({
          act: z.literal("answer"),
          ask: z.string(),
          answer: z.union([
            z.literal("add-to-setup"),
            z.literal("allow-project"),
            z.literal("allow-thread"),
            z.literal("decline"),
          ]),
        }),
        z.object({
          act: z.literal("row"),
          place: z.string(),
          row: z.string(),
          action: z.union([
            z.literal("add"),
            z.literal("stop"),
            z.literal("keep"),
            z.literal("retry"),
            z.literal("send"),
          ]),
        }),
        z.object({ act: z.literal("rebuild") }),
      ]),
    ]),
  "mako:share-change": () =>
    z.tuple([
      z.string(),
      z.union([
        z.object({ kind: z.literal("link") }),
        z.object({ kind: z.literal("emails"), emails: z.array(z.string()) }),
        z.object({ kind: z.literal("team"), team: z.string().optional() }),
      ]),
    ]),
  "mako:share-output": () =>
    z.tuple([
      z.object({
        output: z.object({
          name: z.string(),
          file: z.string(),
          series: z.string(),
          occurrence: z.string(),
          at: z.number(),
          sha256: z.string(),
          bytes: z.number(),
          revision: z.number(),
        }),
        audience: z.object({
          kind: z.literal("emails"),
          emails: z.array(z.string()),
        }),
        expiresAt: z.string(),
      }),
    ]),
  "mako:share-stop": () => z.tuple([z.string()]),
  "mako:share-thread": () =>
    z.tuple([
      z.string(),
      z
        .union([
          z.object({ kind: z.literal("link") }),
          z.object({ kind: z.literal("emails"), emails: z.array(z.string()) }),
          z.object({ kind: z.literal("team"), team: z.string().optional() }),
        ])
        .optional(),
    ]),
  "mako:shared-ports": () => z.tuple([]),
  "mako:shares": () => z.tuple([]),
  "mako:shutdown-ack": () => z.tuple([z.string()]),
  "mako:simulator-setup": () => z.tuple([z.boolean().optional()]),
  "mako:simulator-setup-press": () =>
    z.tuple([
      z.union([
        z.literal("get-xcode"),
        z.literal("finish-xcode"),
        z.literal("download-runtime"),
        z.literal("create-simulators"),
        z.literal("install-tools"),
        z.literal("allow-agents"),
        z.literal("try"),
      ]),
      z
        .object({
          folder: z.string().optional(),
          allowed: z.boolean().optional(),
        })
        .optional(),
    ]),
  "mako:simulators-act": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        action: z.union([
          z.object({ kind: z.literal("open-url"), url: z.string() }),
          z.object({
            kind: z.literal("tap"),
            at: z.object({ x: z.number(), y: z.number() }),
          }),
          z.object({
            kind: z.literal("touch"),
            phase: z.union([
              z.literal("move"),
              z.literal("begin"),
              z.literal("end"),
            ]),
            at: z.object({ x: z.number(), y: z.number() }),
          }),
          z.object({
            kind: z.literal("swipe"),
            from: z.object({ x: z.number(), y: z.number() }),
            to: z.object({ x: z.number(), y: z.number() }),
            ms: z.number().optional(),
          }),
          z.object({
            kind: z.literal("pinch"),
            at: z.object({ x: z.number(), y: z.number() }),
            scale: z.number(),
            ms: z.number().optional(),
          }),
          z.object({ kind: z.literal("type"), text: z.string() }),
          z.object({
            kind: z.literal("key"),
            key: z.union([
              z.literal("tab"),
              z.literal("down"),
              z.literal("up"),
              z.literal("return"),
              z.literal("backspace"),
              z.literal("escape"),
              z.literal("space"),
              z.literal("left"),
              z.literal("right"),
            ]),
          }),
          z.object({
            kind: z.literal("rotate"),
            to: z.union([
              z.literal("portrait"),
              z.literal("landscape-left"),
              z.literal("landscape-right"),
              z.literal("portrait-upside-down"),
            ]),
          }),
          z.object({ kind: z.literal("keyboard"), shown: z.boolean() }),
          z.object({ kind: z.literal("home") }),
          z.object({ kind: z.literal("add-to-home-screen") }),
        ]),
      }),
    ]),
  "mako:simulators-list": () => z.tuple([sharedInput12()]),
  "mako:simulators-open": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        url: z.string().optional(),
      }),
    ]),
  "mako:simulators-read": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        what: z.union([
          z.literal("page"),
          z.literal("console"),
          z.literal("accessibility"),
        ]),
        after: z.number().optional(),
      }),
    ]),
  "mako:simulators-record": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        recording: z.union([z.literal("start"), z.literal("stop")]),
      }),
    ]),
  "mako:simulators-release": () =>
    z.tuple([
      sharedInput12(),
      z.object({ simulator: z.string(), host: z.string() }),
    ]),
  "mako:simulators-shot": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        inline: z.boolean().optional(),
      }),
    ]),
  "mako:simulators-watch": () =>
    z.tuple([
      sharedInput12(),
      z.object({
        simulator: z.string(),
        host: z.string(),
        viewer: z.string(),
        box: z.object({ width: z.number(), height: z.number() }).optional(),
        waitMs: z.number().optional(),
        decoded: z.number().optional(),
        leave: z.boolean().optional(),
      }),
    ]),
  "mako:skill-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("list"),
          z.literal("create"),
          z.literal("remove"),
          z.literal("edit"),
          z.literal("read"),
        ]),
        name: z.string().optional(),
        scope: z
          .union([z.literal("project"), z.literal("thread"), z.literal("you")])
          .optional(),
        description: z.string().optional(),
        body: z.string().optional(),
        why: z.string().optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:skills-discover": () => z.tuple([]),
  "mako:skills-remove-preview": () =>
    z.tuple([
      z.string(),
      z.object({
        provider: z.string(),
        account: z.string(),
        scope: z.union([z.literal("workspace"), z.literal("user")]),
      }),
    ]),
  "mako:skills-resolve": () => z.tuple([z.array(z.string()), z.string()]),
  "mako:skills-sync-apply": () =>
    z.tuple([
      z.string(),
      z.array(
        z.object({
          provider: z.string(),
          account: z.string(),
          scope: z.union([z.literal("workspace"), z.literal("user")]),
        })
      ),
    ]),
  "mako:skills-sync-preview": () =>
    z.tuple([
      z.string(),
      z.object({
        provider: z.string(),
        account: z.string(),
        scope: z.union([z.literal("workspace"), z.literal("user")]),
      }),
    ]),
  "mako:snapshot-budget": () => z.tuple([]),
  "mako:snapshot-budget-set": () =>
    z.tuple([
      z.object({
        mode: z.union([z.literal("preview"), z.literal("evict")]),
        maxBytes: z.number(),
      }),
    ]),
  "mako:stage-file": () => z.tuple([z.string(), z.string()]),
  "mako:stage-file-part": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({ path: z.string(), offset: z.number() }).optional(),
    ]),
  "mako:stage-file-path": () => z.tuple([z.string()]),
  "mako:storage": () => z.tuple([z.boolean()]),
  "mako:storage-budget-set": () =>
    z.tuple([z.object({ autoFree: z.boolean() })]),
  "mako:storage-free": () => z.tuple([]),
  "mako:storage-plan": () => z.tuple([]),
  "mako:storage-reclaim": () =>
    z.tuple([
      z.union([z.literal("now"), z.literal("approve")]),
      z.array(z.string()),
    ]),
  "mako:store-formats": () => z.tuple([]),
  "mako:stream-original": () =>
    z.tuple([
      z.object({
        file: z.string().optional(),
        ranges: z.array(z.tuple([z.number(), z.number()])).optional(),
        rows: z
          .array(
            z.object({
              table: z.string(),
              key: z.record(z.string(), z.union([z.string(), z.number()])),
            })
          )
          .optional(),
      }),
    ]),
  "mako:surface-window": () => z.tuple([]),
  "mako:sync-areas": () => z.tuple([]),
  "mako:sync-read-again": () => z.tuple([z.string(), z.string()]),
  "mako:sync-readings": () => z.tuple([]),
  "mako:sync-status": () => z.tuple([]),
  "mako:telemetry": () => z.tuple([]),
  "mako:telemetry-choose": () =>
    z.tuple([
      z.object({
        usage: z.boolean().optional(),
        errors: z.boolean().optional(),
      }),
    ]),
  "mako:thread-abort-run": () => z.tuple([z.string()]),
  "mako:thread-app": () => z.tuple([z.string(), z.string().optional()]),
  "mako:thread-app-check": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("full"), z.literal("quick")]),
      z.string().optional(),
      z.array(z.string()).optional(),
    ]),
  "mako:thread-app-demand": () =>
    z.tuple([
      z
        .object({
          connection: z.string().uuid(),
          generation: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER),
          visible: z.boolean(),
          apps: z.boolean().optional(),
          outputs: z
            .array(
              z
                .string()
                .regex(
                  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|folder-[0-9a-f]{16})$/
                )
                .brand<"AppKey">()
            )
            .max(64)
            .optional(),
        })
        .strict()
        .optional(),
    ]),
  "mako:thread-app-make-room": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:thread-app-marks": () => z.tuple([]),
  "mako:thread-app-output": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({ file: z.string(), offset: z.number() }).optional(),
    ]),
  "mako:thread-app-probe": () => z.tuple([z.string()]),
  "mako:thread-app-restart": () => z.tuple([z.string(), z.string().optional()]),
  "mako:thread-app-room": () => z.tuple([]),
  "mako:thread-app-start": () => z.tuple([z.string(), z.string().optional()]),
  "mako:thread-app-stop": () => z.tuple([z.string(), z.string().optional()]),
  "mako:thread-app-stop-apps": () => z.tuple([z.array(z.string())]),
  "mako:thread-app-take-turn": () =>
    z.tuple([z.string(), z.string().optional()]),
  "mako:thread-archive": () =>
    z.tuple([
      z.object({
        id: z.string(),
        target: z.union([
          z.object({ kind: z.literal("live"), id: z.string() }),
          z.object({ kind: z.literal("file"), path: z.string() }),
          z.object({
            kind: z.literal("native"),
            provider: z.string(),
            nativeId: z.string(),
          }),
        ]),
        archived: z.boolean(),
        anyway: z.literal(true).optional(),
      }),
    ]),
  "mako:thread-archives": () => z.tuple([]),
  "mako:thread-changes": () => z.tuple([z.string()]),
  "mako:thread-contexts": () => z.tuple([z.array(z.string())]),
  "mako:thread-continuation-plan": () => z.tuple([z.string()]),
  "mako:thread-continuation-resolve": () => z.tuple([z.string()]),
  "mako:thread-continue": () => z.tuple([z.string(), z.string()]),
  "mako:thread-continue-offer": () => z.tuple([z.string()]),
  "mako:thread-controls": () =>
    z.tuple([
      z.union([
        z.object({ kind: z.literal("live"), id: z.string() }),
        z.object({ kind: z.literal("file"), path: z.string() }),
        z.object({
          kind: z.literal("native"),
          provider: z.string(),
          nativeId: z.string(),
        }),
      ]),
    ]),
  "mako:thread-create-session": () =>
    z.tuple([z.string(), z.string(), z.string().optional()]),
  "mako:thread-entry": () => z.tuple([z.string(), z.string()]),
  "mako:thread-file": () =>
    z.tuple([z.string(), z.string(), z.literal("preview").optional()]),
  "mako:thread-follow": () => z.tuple([z.string(), z.number()]),
  "mako:thread-groups": () => z.tuple([]),
  "mako:thread-harness-check": () => z.tuple([z.string()]),
  "mako:thread-index-older": () =>
    z.tuple([
      z.object({
        before: z.number(),
        limit: z.number().optional(),
        offset: z.number().optional(),
      }),
    ]),
  "mako:thread-index-open": () => z.tuple([z.string()]),
  "mako:thread-index-search": () =>
    z.tuple([
      z.object({
        query: z.string(),
        limit: z.number().optional(),
        offset: z.number().optional(),
        archived: z.union([z.literal("only"), z.literal("include")]).optional(),
        topLevel: z.boolean().optional(),
      }),
    ]),
  "mako:thread-list-read-again": () => z.tuple([]),
  "mako:thread-mark": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.object({
        review: z
          .object({
            id: z.string(),
            action: z.union([
              z.literal("dismiss"),
              z.literal("keep"),
              z.literal("approve"),
              z.literal("later"),
              z.literal("undo"),
            ]),
          })
          .optional(),
        status: z
          .union([
            z.null(),
            z.literal("done"),
            z.literal("backlog"),
            z.literal("in-progress"),
            z.literal("in-review"),
          ])
          .optional(),
        unread: z.boolean().optional(),
        humanDone: z.literal(true).optional(),
      }),
    ]),
  "mako:thread-marks": () => z.tuple([]),
  "mako:thread-move": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .object({
          why: z.union([
            z.literal("quit"),
            z.literal("asked"),
            z.literal("shutdown"),
            z.literal("sleep"),
          ]),
          releaseBy: z.number().optional(),
        })
        .optional(),
      z
        .union([
          z.object({
            device: z.string(),
            name: z.string().optional(),
            withFins: z.array(z.string()).optional(),
          }),
          z.object({
            cloud: z.literal(true),
            withFins: z.array(z.string()),
            centsPerHour: z.number(),
          }),
        ])
        .optional(),
    ]),
  "mako:thread-move-check": () =>
    z.tuple([
      z.string(),
      z.object({
        device: z.string(),
        name: z.string().optional(),
        withFins: z.array(z.string()).optional(),
      }),
    ]),
  "mako:thread-open": () => z.tuple([z.string()]),
  "mako:thread-origin": () => z.tuple([z.string()]),
  "mako:thread-original": () => z.tuple([z.string(), z.string()]),
  "mako:thread-owner-resolve": () => z.tuple([z.string()]),
  "mako:thread-page": () =>
    z.tuple([z.string(), z.number().optional(), z.number().optional()]),
  "mako:thread-preview": () => z.tuple([z.string()]),
  "mako:thread-purposes": () => z.tuple([]),
  "mako:thread-remember-mode": () => z.tuple([z.string(), z.string()]),
  "mako:thread-rename": () =>
    z.tuple([
      z.string(),
      z.string(),
      z.union([z.null(), z.string()]),
      z.string().optional(),
    ]),
  "mako:thread-restore-plan": () => z.tuple([z.string()]),
  "mako:thread-return": () =>
    z.tuple([
      z.string(),
      z.string(),
      z
        .object({
          project: z.string().optional(),
          to: z.object({ name: z.string() }).optional(),
        })
        .optional(),
    ]),
  "mako:thread-run": () => z.tuple([z.string()]),
  "mako:thread-scratch": () => z.tuple([]),
  "mako:thread-scratch-set": () =>
    z.tuple([
      z.object({
        mode: z.union([z.literal("remove"), z.literal("preview")]),
        idleDays: z.number(),
        kept: z.array(z.string()),
        dataMode: z
          .union([z.literal("remove"), z.literal("preview")])
          .optional(),
      }),
    ]),
  "mako:thread-splits": () => z.tuple([]),
  "mako:thread-stop": () =>
    z.tuple([
      z.union([
        z.object({
          kind: z.literal("live"),
          id: z.string(),
          requestId: z.string(),
        }),
        z.object({
          kind: z.literal("native"),
          path: z.string(),
          token: z.string(),
        }),
      ]),
    ]),
  "mako:thread-title-regenerate": () => z.tuple([z.string()]),
  "mako:thread-titles": () => z.tuple([]),
  "mako:thread-titles-import": () =>
    z.tuple([z.array(z.object({ thread: z.string(), title: z.string() }))]),
  "mako:thread-unfollow": () => z.tuple([]),
  "mako:thread-watched": () => z.tuple([z.string(), z.boolean()]),
  "mako:threads": () =>
    z.tuple([
      z
        .object({ cwd: z.string().optional(), harness: z.string().optional() })
        .optional(),
    ]),
  "mako:threads-act": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z.union([
          z.literal("file"),
          z.literal("model"),
          z.literal("status"),
          z.literal("unread"),
          z.literal("rename"),
          z.literal("archive"),
          z.literal("restore"),
          z.literal("unfile"),
        ]),
        model: z.string().optional(),
        title: z.string().optional(),
        apex: z.string().optional(),
        status: z
          .union([
            z.literal("done"),
            z.literal("none"),
            z.literal("backlog"),
            z.literal("in-progress"),
            z.literal("in-review"),
          ])
          .optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:threads-move": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        to: z.union([
          z.literal("device"),
          z.literal("cloud"),
          z.literal("back"),
        ]),
        device: z.string().optional(),
        conversation: z.string().optional(),
        clientKey: z.string(),
      }),
    ]),
  "mako:tool-told": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        door: z.union([z.literal("mcp"), z.literal("cli")]),
        tool: z.string(),
        code: z.string().optional(),
      }),
    ]),
  "mako:trace": () =>
    z.tuple([
      z.intersection(
        z.object({
          id: z.string().optional(),
          area: z.string().optional(),
          since: z.number().optional(),
          until: z.number().optional(),
          limit: z.number().optional(),
        }),
        z.object({
          devices: z.union([z.literal("all"), z.literal("here")]).optional(),
        })
      ),
    ]),
  "mako:trace-lines": () =>
    z.tuple([
      z.object({
        id: z.string().optional(),
        area: z.string().optional(),
        since: z.number().optional(),
        until: z.number().optional(),
        limit: z.number().optional(),
      }),
      z
        .union([
          z.boolean(),
          z.null(),
          z.string(),
          z.number(),
          z.record(z.string(), z.json()),
          z.array(z.json()),
        ])
        .optional(),
    ]),
  "mako:transcript-document": () =>
    z.tuple([
      z.union([
        z.object({ kind: z.literal("live"), id: z.string() }),
        z.object({ kind: z.literal("file"), path: z.string() }),
      ]),
      z.union([z.literal("full"), z.literal("concise")]),
    ]),
  "mako:turn-wait": () =>
    z.tuple([
      sharedInput1(),
      z.object({
        action: z
          .union([
            z.literal("start"),
            z.literal("hold"),
            z.literal("list"),
            z.literal("cancel"),
          ])
          .optional(),
        description: z.string().optional(),
        on: z
          .array(
            z.union([
              z.object({ fin: z.string() }),
              z.object({
                pull: z.string(),
                until: z
                  .union([
                    z.literal("checks"),
                    z.literal("merge"),
                    z.literal("review"),
                  ])
                  .optional(),
              }),
              z.object({
                check: z.union([z.literal("full"), z.literal("quick")]),
                target: z.string().optional(),
              }),
              z.object({ device: z.string(), ask: z.string() }),
              z.object({
                run: z.string(),
                cwd: z.string().optional(),
                device: z.string().optional(),
              }),
              z.object({ job: z.string(), device: z.string().optional() }),
              z.object({
                passes: z.string(),
                every: z.number().optional(),
                cwd: z.string().optional(),
                device: z.string().optional(),
              }),
            ])
          )
          .optional(),
        seconds: z.number().optional(),
        at: z.string().optional(),
        returnWhen: z.union([z.literal("any"), z.literal("all")]).optional(),
        conversation: z.string().optional(),
        clientKey: z.string().optional(),
        after: z.number().optional(),
      }),
    ]),
  "mako:unopened-conversations": () => z.tuple([]),
  "mako:unread-records": () => z.tuple([]),
  "mako:unwatch-file": () => z.tuple([]),
  "mako:update-state": () => z.tuple([]),
  "mako:usage": () => z.tuple([]),
  "mako:usage-shown": () => z.tuple([z.boolean()]),
  "mako:user-avatar": () => z.tuple([]),
  "mako:utility-choice": () => z.tuple([z.string(), z.string()]),
  "mako:utility-model-catalog": () =>
    z.tuple([
      z.union([
        z.object({
          source: z.literal("catalog"),
          provider: z.union([
            z.literal("google"),
            z.literal("openai"),
            z.literal("anthropic"),
            z.literal("openai-compatible"),
          ]),
          refresh: z.boolean().optional(),
        }),
        z.intersection(
          z.object({ source: z.literal("provider") }),
          z.object({
            provider: z.union([
              z.literal("google"),
              z.literal("openai"),
              z.literal("anthropic"),
              z.literal("openai-compatible"),
            ]),
            baseUrl: z.string().optional(),
            apiKey: z.string().optional(),
          })
        ),
      ]),
    ]),
  "mako:utility-model-connect": () =>
    z.tuple([
      z.object({
        apiKey: z.string().optional(),
        provider: z.union([
          z.literal("google"),
          z.literal("openai"),
          z.literal("anthropic"),
          z.literal("openai-compatible"),
        ]),
        model: z.string(),
        name: z.string().optional(),
        baseUrl: z.string().optional(),
        contextTokens: z.number(),
      }),
    ]),
  "mako:utility-model-disconnect": () =>
    z.tuple([
      z.union([
        z.literal("google"),
        z.literal("openai"),
        z.literal("anthropic"),
        z.literal("openai-compatible"),
      ]),
    ]),
  "mako:utility-model-settings": () => z.tuple([]),
  "mako:variables-put": () =>
    z.tuple([
      z.object({
        name: z.string(),
        scope: z.union([
          z.literal("project"),
          z.literal("thread"),
          z.literal("personal"),
        ]),
        value: z.string(),
        repository: z.string().optional(),
        thread: z.string().optional(),
      }),
      z.object({ device: z.string(), account: z.string() }),
    ]),
  "mako:view-hints": () => z.tuple([]),
  "mako:wake-device": () => z.tuple([z.string()]),
  "mako:wake-facts": () => z.tuple([]),
  "mako:wake-hold": () => z.tuple([]),
  "mako:wake-send": () => z.tuple([z.string()]),
  "mako:wake-turn-on": () => z.tuple([]),
  "mako:watch-file": () => z.tuple([z.string()]),
  "mako:window-shown": () => z.tuple([z.boolean()]),
  "mako:workspace-move-answer": () =>
    z.tuple([
      z.string(),
      z.union([z.literal("deny"), z.literal("allow"), z.literal("always")]),
    ]),
  "mako:workspace-move-bring": () => z.tuple([z.string(), z.boolean()]),
  "mako:workspace-move-bring-stayed": () => z.tuple([z.string()]),
  "mako:workspace-move-forget": () => z.tuple([z.string()]),
  "mako:workspace-move-hold": () =>
    z.tuple([
      z.object({
        thread: z.string(),
        cwd: z.string(),
        conversation: z.string().optional(),
      }),
    ]),
  "mako:workspace-move-outcome": () => z.tuple([z.string()]),
  "mako:workspace-move-put-back": () =>
    z.tuple([z.string(), z.array(z.string().min(1)).min(1).max(1_000)]),
  "mako:workspace-moves": () => z.tuple([]),
  "mako:worktree-branches": () => z.tuple([z.string()]),
  "mako:worktree-bring-back": () => z.tuple([z.string()]),
  "mako:worktree-inventory": () => z.tuple([]),
  "mako:worktree-merge": () => z.tuple([z.string()]),
  "mako:worktree-pulls": () => z.tuple([z.string()]),
  "mako:worktree-removal": () => z.tuple([z.string()]),
  "mako:worktree-remove": () => z.tuple([z.string()]),
  "mako:worktree-retention": () => z.tuple([]),
  "mako:worktree-retention-set": () =>
    z.tuple([
      z.union([
        z.object({ kind: z.literal("days"), days: z.number() }),
        z.object({
          kind: z.literal("mode"),
          mode: z.union([
            z.literal("checkout"),
            z.literal("preview"),
            z.literal("packages"),
          ]),
          finishedFins: z.boolean(),
        }),
        z.object({
          kind: z.literal("keep"),
          path: z.string(),
          keep: z.boolean(),
        }),
      ]),
    ]),
  "mako:worktree-review": () => z.tuple([z.string()]),
  "mako:worktree-review-diffs": () => z.tuple([z.string()]),
  "mako:worktree-skip": () => z.tuple([z.string()]),
  "mako:worktree-start-point": () => z.tuple([z.string(), z.boolean()]),
  "mako:worktree-summaries": () =>
    z.tuple([z.literal("changes").optional(), z.literal("focus").optional()]),
  "mako:worktree-update": () => z.tuple([z.string()]),
  "mako:worktree-want": () => z.tuple([z.string()]),
  "mako:worktrees": () => z.tuple([]),
  "mako:write-plugin": () => z.tuple([z.string(), z.string()]),
}

export type HostChannel = keyof typeof inputs
export type HostCallInput<Channel extends HostChannel> = ReturnType<
  (typeof inputs)[Channel]
>
export type HostArguments<Channel extends HostChannel> = z.output<
  HostCallInput<Channel>
>

/** A domain of the host that declares methods. */
export type HostMethodDomain =
  | "application"
  | "attribution"
  | "control"
  | "conversations"
  | "git"
  | "harnesses"
  | "media"
  | "threads"
  | "tools"
  | "usage"
  | "workspaces"

const domains = /* @__PURE__ */ new Map<HostChannel, HostMethodDomain>([
  ["mako:abort", "workspaces"],
  ["mako:access-adopt", "harnesses"],
  ["mako:access-choices", "harnesses"],
  ["mako:access-choose", "harnesses"],
  ["mako:account-add-key", "harnesses"],
  ["mako:account-capture", "harnesses"],
  ["mako:account-check-key", "harnesses"],
  ["mako:account-cooldowns", "harnesses"],
  ["mako:account-keep", "harnesses"],
  ["mako:account-kind-login-start", "harnesses"],
  ["mako:account-login-cancel", "harnesses"],
  ["mako:account-login-code", "harnesses"],
  ["mako:account-login-start", "harnesses"],
  ["mako:account-login-wait", "harnesses"],
  ["mako:account-removal-plan", "harnesses"],
  ["mako:account-remove", "harnesses"],
  ["mako:account-reset", "harnesses"],
  ["mako:account-select", "harnesses"],
  ["mako:account-thread-index", "conversations"],
  ["mako:account-usage", "harnesses"],
  ["mako:account-usage-places", "usage"],
  ["mako:accounts", "harnesses"],
  ["mako:activate-tab", "workspaces"],
  ["mako:agent-ask-answer", "conversations"],
  ["mako:agents-account-room", "conversations"],
  ["mako:agents-answer", "conversations"],
  ["mako:agents-back-place", "conversations"],
  ["mako:agents-cancel", "conversations"],
  ["mako:agents-capabilities", "conversations"],
  ["mako:agents-continue-at", "conversations"],
  ["mako:agents-continue-next", "conversations"],
  ["mako:agents-diagnostics", "conversations"],
  ["mako:agents-direct", "conversations"],
  ["mako:agents-first", "conversations"],
  ["mako:agents-go-back", "conversations"],
  ["mako:agents-land-cancel", "conversations"],
  ["mako:agents-limit-places", "conversations"],
  ["mako:agents-link", "conversations"],
  ["mako:agents-list", "conversations"],
  ["mako:agents-move", "conversations"],
  ["mako:agents-next-place", "conversations"],
  ["mako:agents-notice", "conversations"],
  ["mako:agents-place", "conversations"],
  ["mako:agents-read", "conversations"],
  ["mako:agents-redirect", "conversations"],
  ["mako:agents-report", "conversations"],
  ["mako:agents-respond", "conversations"],
  ["mako:agents-send", "conversations"],
  ["mako:agents-settle", "conversations"],
  ["mako:agents-start", "conversations"],
  ["mako:agents-status", "conversations"],
  ["mako:agents-stop", "conversations"],
  ["mako:agents-switch-account", "conversations"],
  ["mako:agents-thread-spend", "conversations"],
  ["mako:agents-wait-until", "conversations"],
  ["mako:apex-act", "conversations"],
  ["mako:apex-belongs", "conversations"],
  ["mako:apex-belongs-dismiss", "conversations"],
  ["mako:apex-between", "conversations"],
  ["mako:apex-cloud-fin-call", "conversations"],
  ["mako:apex-create", "conversations"],
  ["mako:apex-demote", "conversations"],
  ["mako:apex-describe-dismiss", "conversations"],
  ["mako:apex-describe-draft", "conversations"],
  ["mako:apex-describe-use", "conversations"],
  ["mako:apex-elsewhere", "conversations"],
  ["mako:apex-file", "conversations"],
  ["mako:apex-fin-call", "conversations"],
  ["mako:apex-gather", "conversations"],
  ["mako:apex-mail", "conversations"],
  ["mako:apex-plan-answer", "conversations"],
  ["mako:apex-plan-check", "conversations"],
  ["mako:apex-plan-read", "conversations"],
  ["mako:apex-plan-save", "conversations"],
  ["mako:apex-promote", "conversations"],
  ["mako:apex-release", "conversations"],
  ["mako:apex-route", "conversations"],
  ["mako:apex-rule-save", "conversations"],
  ["mako:apex-rules-read", "conversations"],
  ["mako:apex-seen", "conversations"],
  ["mako:apex-send-back", "conversations"],
  ["mako:apex-suggestion-quiet", "conversations"],
  ["mako:apex-suggestions", "conversations"],
  ["mako:apex-unfile", "conversations"],
  ["mako:apex-update", "conversations"],
  ["mako:apexes", "conversations"],
  ["mako:api-key-make", "usage"],
  ["mako:api-key-revoke", "usage"],
  ["mako:api-keys", "usage"],
  ["mako:api-run-continue", "conversations"],
  ["mako:api-run-start", "conversations"],
  ["mako:appearance-set", "conversations"],
  ["mako:appshot-capture", "control"],
  ["mako:appshot-front", "control"],
  ["mako:appshot-windows", "control"],
  ["mako:automations-act", "conversations"],
  ["mako:automations-cloud-start", "workspaces"],
  ["mako:automations-decide", "workspaces"],
  ["mako:automations-delete", "workspaces"],
  ["mako:automations-draft", "workspaces"],
  ["mako:automations-elsewhere", "workspaces"],
  ["mako:automations-enabled", "workspaces"],
  ["mako:automations-forward-settle", "workspaces"],
  ["mako:automations-forwarded", "workspaces"],
  ["mako:automations-hook", "workspaces"],
  ["mako:automations-notebook", "workspaces"],
  ["mako:automations-output", "workspaces"],
  ["mako:automations-outputs", "workspaces"],
  ["mako:automations-read", "workspaces"],
  ["mako:automations-run", "conversations"],
  ["mako:automations-run-now", "workspaces"],
  ["mako:automations-run-of", "workspaces"],
  ["mako:automations-run-waiting", "workspaces"],
  ["mako:automations-runs", "workspaces"],
  ["mako:automations-save", "workspaces"],
  ["mako:automations-templates", "workspaces"],
  ["mako:backup-restore", "tools"],
  ["mako:backups", "tools"],
  ["mako:board-issue", "git"],
  ["mako:board-pull", "git"],
  ["mako:boot", "workspaces"],
  ["mako:browser-control-connect", "control"],
  ["mako:browser-control-disconnect", "control"],
  ["mako:browser-control-prefer", "control"],
  ["mako:browser-control-status", "control"],
  ["mako:browser-extension-setup", "control"],
  ["mako:build-update", "application"],
  ["mako:cancel-prompt-files", "conversations"],
  ["mako:capabilities", "workspaces"],
  ["mako:change-usage", "attribution"],
  ["mako:chat-folders", "threads"],
  ["mako:chat-make-project", "workspaces"],
  ["mako:check-update-source", "application"],
  ["mako:check-updates", "application"],
  ["mako:checkout-heads", "workspaces"],
  ["mako:checkout-refresh", "workspaces"],
  ["mako:checkout-refresh-log", "workspaces"],
  ["mako:checkout-refresh-run", "workspaces"],
  ["mako:choose-file-reference", "attribution"],
  ["mako:clear-crashes", "application"],
  ["mako:clear-queue", "workspaces"],
  ["mako:close-tab", "workspaces"],
  ["mako:cloud-access", "usage"],
  ["mako:cloud-access-connect", "usage"],
  ["mako:cloud-access-remove", "usage"],
  ["mako:cloud-access-save", "usage"],
  ["mako:cloud-access-test", "usage"],
  ["mako:cloud-account", "usage"],
  ["mako:cloud-browser-session-end", "usage"],
  ["mako:cloud-browser-sessions", "usage"],
  ["mako:cloud-browser-sessions-end", "usage"],
  ["mako:cloud-carried-files", "workspaces"],
  ["mako:cloud-carried-files-decide", "workspaces"],
  ["mako:cloud-carried-files-keep", "workspaces"],
  ["mako:cloud-checkpoints", "conversations"],
  ["mako:cloud-checkpoints-delete", "conversations"],
  ["mako:cloud-desktop", "conversations"],
  ["mako:cloud-device-remove", "usage"],
  ["mako:cloud-devices", "usage"],
  ["mako:cloud-global-instructions", "workspaces"],
  ["mako:cloud-global-instructions-decide", "workspaces"],
  ["mako:cloud-history", "usage"],
  ["mako:cloud-keep-awake", "conversations"],
  ["mako:cloud-machine-time", "conversations"],
  ["mako:cloud-offer-projects", "conversations"],
  ["mako:cloud-prepare", "conversations"],
  ["mako:cloud-sign-in", "usage"],
  ["mako:cloud-sign-in-cancel", "usage"],
  ["mako:cloud-sign-in-holders", "usage"],
  ["mako:cloud-sign-in-take-back", "usage"],
  ["mako:cloud-sign-ins", "usage"],
  ["mako:cloud-sign-ins-offline-renewal", "usage"],
  ["mako:cloud-sign-ins-share", "usage"],
  ["mako:cloud-sign-ins-take", "usage"],
  ["mako:cloud-sign-out", "usage"],
  ["mako:cloud-start-plan", "conversations"],
  ["mako:cloud-thread-machine", "conversations"],
  ["mako:cloud-turn-on", "conversations"],
  ["mako:cloud-turn-on-check", "conversations"],
  ["mako:cloud-turn-on-retry-bases", "conversations"],
  ["mako:commit-attribution", "conversations"],
  ["mako:commit-attribution-set", "conversations"],
  ["mako:compact", "workspaces"],
  ["mako:computer-driver", "control"],
  ["mako:computer-driver-connections", "control"],
  ["mako:computer-driver-update", "control"],
  ["mako:computer-permissions", "control"],
  ["mako:computer-permissions-request", "control"],
  ["mako:computer-permissions-revoke", "control"],
  ["mako:config-proposal", "tools"],
  ["mako:config-proposal-decide", "tools"],
  ["mako:confirm-sessions", "conversations"],
  ["mako:continue-readings", "conversations"],
  ["mako:control-preview", "control"],
  ["mako:control-preview-frame", "control"],
  ["mako:control-preview-page", "control"],
  ["mako:control-preview-source", "control"],
  ["mako:control-preview-viewers", "control"],
  ["mako:control-remote", "control"],
  ["mako:control-video", "conversations"],
  ["mako:conversation-app", "workspaces"],
  ["mako:conversation-app-demand", "workspaces"],
  ["mako:conversation-settings", "conversations"],
  ["mako:conversation-settings-set", "conversations"],
  ["mako:crashes", "application"],
  ["mako:crashes-dir", "application"],
  ["mako:create-pull", "git"],
  ["mako:create-workspace-text", "workspaces"],
  ["mako:daemon-login", "threads"],
  ["mako:daemon-login-set", "threads"],
  ["mako:daemon-status", "threads"],
  ["mako:default-commit-prompt", "git"],
  ["mako:delete-plugin", "tools"],
  ["mako:device-access", "control"],
  ["mako:device-access-set", "control"],
  ["mako:device-api-runs-set", "usage"],
  ["mako:device-follow", "application"],
  ["mako:device-harness-install", "harnesses"],
  ["mako:device-harnesses", "harnesses"],
  ["mako:device-mcp", "control"],
  ["mako:device-permission-apply", "usage"],
  ["mako:device-sign-in", "harnesses"],
  ["mako:device-sign-in-wait", "harnesses"],
  ["mako:device-threads-set", "usage"],
  ["mako:device-trust", "control"],
  ["mako:device-trust-act", "control"],
  ["mako:device-trust-proof-call", "control"],
  ["mako:device-update", "application"],
  ["mako:diff-comment-write", "git"],
  ["mako:diff-comments", "git"],
  ["mako:direct-peer", "usage"],
  ["mako:direct-routes", "usage"],
  ["mako:direct-routes-reading", "usage"],
  ["mako:direct-tail", "usage"],
  ["mako:done-builds", "usage"],
  ["mako:done-builds-free", "usage"],
  ["mako:done-checkout-approve", "workspaces"],
  ["mako:done-checkout-preview", "workspaces"],
  ["mako:done-preview", "workspaces"],
  ["mako:done-scratch-approve", "workspaces"],
  ["mako:element-pick-cancel", "control"],
  ["mako:element-pick-check", "control"],
  ["mako:element-pick-freeze", "control"],
  ["mako:element-pick-source", "control"],
  ["mako:element-pick-start", "control"],
  ["mako:element-pick-targets", "control"],
  ["mako:element-pick-wait", "control"],
  ["mako:environment-setup", "workspaces"],
  ["mako:environment-setup-log", "workspaces"],
  ["mako:environment-setup-rebuild", "workspaces"],
  ["mako:environment-setup-rollback", "workspaces"],
  ["mako:environment-setup-test", "workspaces"],
  ["mako:external-editors", "workspaces"],
  ["mako:file-events-dismiss", "workspaces"],
  ["mako:file-events-restart", "workspaces"],
  ["mako:file-events-service", "workspaces"],
  ["mako:files-find", "workspaces"],
  ["mako:files-folders", "workspaces"],
  ["mako:files-grep", "workspaces"],
  ["mako:fin-default-choose", "harnesses"],
  ["mako:fin-defaults", "harnesses"],
  ["mako:fin-on-run-out", "harnesses"],
  ["mako:fin-policy-save", "harnesses"],
  ["mako:fin-role-rules-save", "harnesses"],
  ["mako:folder-source", "conversations"],
  ["mako:folders-browse", "workspaces"],
  ["mako:folders-found", "workspaces"],
  ["mako:fork", "workspaces"],
  ["mako:git-cancel-generation", "git"],
  ["mako:git-changed-since", "git"],
  ["mako:git-commit", "git"],
  ["mako:git-commit-diff-all", "git"],
  ["mako:git-commit-file-diff", "git"],
  ["mako:git-commit-files", "git"],
  ["mako:git-default-branch", "git"],
  ["mako:git-diff", "git"],
  ["mako:git-diff-all", "git"],
  ["mako:git-discard", "git"],
  ["mako:git-doctor", "git"],
  ["mako:git-draft-evidence", "git"],
  ["mako:git-draft-keep", "git"],
  ["mako:git-generate-message", "git"],
  ["mako:git-init", "git"],
  ["mako:git-log", "git"],
  ["mako:git-push", "git"],
  ["mako:git-remote", "git"],
  ["mako:git-restore-discarded", "git"],
  ["mako:git-select-repository", "git"],
  ["mako:git-since-diff", "git"],
  ["mako:git-stage", "git"],
  ["mako:git-stage-all", "git"],
  ["mako:git-status", "git"],
  ["mako:git-unstage", "git"],
  ["mako:git-unstage-all", "git"],
  ["mako:github-access", "usage"],
  ["mako:github-account", "usage"],
  ["mako:github-authorship", "usage"],
  ["mako:github-authorship-save", "usage"],
  ["mako:github-cli-install", "git"],
  ["mako:github-connect", "git"],
  ["mako:github-device-cancel", "usage"],
  ["mako:github-device-poll", "usage"],
  ["mako:github-device-start", "usage"],
  ["mako:github-disconnect", "usage"],
  ["mako:github-sign-in", "git"],
  ["mako:github-sign-in-account", "git"],
  ["mako:github-sign-in-cancel", "git"],
  ["mako:github-sign-in-finished", "git"],
  ["mako:github-status", "git"],
  ["mako:github-token", "usage"],
  ["mako:github-token-remove", "usage"],
  ["mako:github-token-save", "usage"],
  ["mako:handoff", "conversations"],
  ["mako:handoff-away-held", "conversations"],
  ["mako:handoff-candidates", "conversations"],
  ["mako:handoff-run-here", "conversations"],
  ["mako:handoff-settings", "conversations"],
  ["mako:handoff-settings-change", "conversations"],
  ["mako:handoff-settings-set", "conversations"],
  ["mako:harness-availability", "harnesses"],
  ["mako:harness-descriptors", "harnesses"],
  ["mako:harness-install", "harnesses"],
  ["mako:harness-order", "git"],
  ["mako:harness-order-saved", "git"],
  ["mako:harness-profiles", "harnesses"],
  ["mako:harness-reinstall-download", "harnesses"],
  ["mako:harness-remove-download", "harnesses"],
  ["mako:harness-tuning", "harnesses"],
  ["mako:harness-update", "harnesses"],
  ["mako:harness-updates", "harnesses"],
  ["mako:harnesses-act", "conversations"],
  ["mako:held-writes", "conversations"],
  ["mako:hook-act", "tools"],
  ["mako:host-log-path", "application"],
  ["mako:install-update", "application"],
  ["mako:installation-state", "application"],
  ["mako:integrations", "tools"],
  ["mako:issue-search", "git"],
  ["mako:keep-awake", "conversations"],
  ["mako:keep-awake-set", "conversations"],
  ["mako:launch-prewarm", "tools"],
  ["mako:lifecycle-command", "application"],
  ["mako:lifecycle-state", "application"],
  ["mako:limit-approval", "harnesses"],
  ["mako:list-files", "workspaces"],
  ["mako:list-models", "workspaces"],
  ["mako:list-plugins", "tools"],
  ["mako:list-sessions", "workspaces"],
  ["mako:live-action", "conversations"],
  ["mako:live-action-acknowledge", "conversations"],
  ["mako:live-attach", "conversations"],
  ["mako:live-bind", "conversations"],
  ["mako:live-cancel", "conversations"],
  ["mako:live-cancel-request", "conversations"],
  ["mako:live-capture", "conversations"],
  ["mako:live-clear-queue", "conversations"],
  ["mako:live-close", "conversations"],
  ["mako:live-context-breakdown", "conversations"],
  ["mako:live-continue", "conversations"],
  ["mako:live-continue-turn", "conversations"],
  ["mako:live-continue-with-history", "conversations"],
  ["mako:live-earlier", "conversations"],
  ["mako:live-edit-queued", "conversations"],
  ["mako:live-files-find", "conversations"],
  ["mako:live-files-folders", "conversations"],
  ["mako:live-files-grep", "conversations"],
  ["mako:live-fin", "conversations"],
  ["mako:live-folder-choose", "conversations"],
  ["mako:live-folder-remake", "conversations"],
  ["mako:live-fork", "conversations"],
  ["mako:live-goal", "conversations"],
  ["mako:live-hold-until", "conversations"],
  ["mako:live-keep-made", "media"],
  ["mako:live-locate", "conversations"],
  ["mako:live-merge-fork", "conversations"],
  ["mako:live-mode", "conversations"],
  ["mako:live-page-bundle", "media"],
  ["mako:live-permission", "conversations"],
  ["mako:live-prewarm", "conversations"],
  ["mako:live-prompt", "conversations"],
  ["mako:live-prompt-versions", "conversations"],
  ["mako:live-read", "conversations"],
  ["mako:live-resend", "conversations"],
  ["mako:live-review", "conversations"],
  ["mako:live-rewind", "conversations"],
  ["mako:live-rewind-preview", "conversations"],
  ["mako:live-rewind-recover", "conversations"],
  ["mako:live-side-question", "conversations"],
  ["mako:live-sign-in-readiness", "conversations"],
  ["mako:live-sign-in-resume", "conversations"],
  ["mako:live-snapshot", "conversations"],
  ["mako:live-start", "conversations"],
  ["mako:live-state", "conversations"],
  ["mako:live-steer-queued", "conversations"],
  ["mako:live-stop-agent", "conversations"],
  ["mako:live-suggest", "conversations"],
  ["mako:live-transfer", "conversations"],
  ["mako:live-turn-changes", "conversations"],
  ["mako:live-turn-diff", "conversations"],
  ["mako:live-turn-hunks", "conversations"],
  ["mako:live-turn-media", "media"],
  ["mako:live-turn-undo", "conversations"],
  ["mako:live-turn-undo-preview", "conversations"],
  ["mako:live-turn-writers", "conversations"],
  ["mako:live-wait-stop", "conversations"],
  ["mako:lost-versions", "attribution"],
  ["mako:machine-leaving", "application"],
  ["mako:machine-setup-again", "usage"],
  ["mako:machine-setup-known", "usage"],
  ["mako:machine-setup-start", "usage"],
  ["mako:machine-setup-stop", "usage"],
  ["mako:machine-setups", "usage"],
  ["mako:machine-slot-close", "usage"],
  ["mako:machine-slot-fetch", "usage"],
  ["mako:machine-slot-has", "usage"],
  ["mako:machine-slot-list", "usage"],
  ["mako:machine-slot-open", "usage"],
  ["mako:machine-slot-pause", "usage"],
  ["mako:machine-slot-resume", "usage"],
  ["mako:machine-slot-status", "usage"],
  ["mako:machine-slot-take", "usage"],
  ["mako:machine-slots-set", "usage"],
  ["mako:machine-slots-setting", "usage"],
  ["mako:machine-woke", "application"],
  ["mako:machines-act", "conversations"],
  ["mako:mako-footprint", "usage"],
  ["mako:mcp-act", "tools"],
  ["mako:mcp-discover", "tools"],
  ["mako:mcp-list-change", "tools"],
  ["mako:mcp-list-sign-in", "tools"],
  ["mako:mcp-list-sign-out", "tools"],
  ["mako:mcp-retry", "tools"],
  ["mako:mcp-secret-provide", "tools"],
  ["mako:mcp-sign-in", "tools"],
  ["mako:mcp-sign-ins", "tools"],
  ["mako:mcp-sync-apply", "tools"],
  ["mako:mcp-sync-preview", "tools"],
  ["mako:measure-update-again", "application"],
  ["mako:memory-forget", "conversations"],
  ["mako:memory-put", "conversations"],
  ["mako:memory-recall", "conversations"],
  ["mako:memory-save", "conversations"],
  ["mako:merge-pull", "git"],
  ["mako:model-connection-add", "harnesses"],
  ["mako:model-connection-check", "harnesses"],
  ["mako:model-connection-enable", "harnesses"],
  ["mako:model-connection-local", "harnesses"],
  ["mako:model-connection-remove", "harnesses"],
  ["mako:model-connection-test", "harnesses"],
  ["mako:model-connections", "harnesses"],
  ["mako:model-trace", "conversations"],
  ["mako:move-answer", "conversations"],
  ["mako:move-arrive", "conversations"],
  ["mako:move-bytes", "conversations"],
  ["mako:move-depart", "conversations"],
  ["mako:move-follow", "conversations"],
  ["mako:move-hand-over", "conversations"],
  ["mako:move-ready", "conversations"],
  ["mako:move-refuse", "conversations"],
  ["mako:move-stage", "conversations"],
  ["mako:move-stay", "conversations"],
  ["mako:native-authoring-apply", "tools"],
  ["mako:native-authoring-catalog", "tools"],
  ["mako:native-authoring-preview", "tools"],
  ["mako:native-authoring-view", "tools"],
  ["mako:native-dismiss", "conversations"],
  ["mako:native-edit-queued", "conversations"],
  ["mako:native-receipt", "conversations"],
  ["mako:native-requests", "conversations"],
  ["mako:native-routing", "conversations"],
  ["mako:native-submit", "conversations"],
  ["mako:navigate-tree", "workspaces"],
  ["mako:new-session", "workspaces"],
  ["mako:notice-route", "usage"],
  ["mako:open-in-editor", "workspaces"],
  ["mako:open-session", "workspaces"],
  ["mako:open-tab", "workspaces"],
  ["mako:pause-all", "conversations"],
  ["mako:pause-all-resume", "conversations"],
  ["mako:pause-all-state", "conversations"],
  ["mako:peer-workspace", "conversations"],
  ["mako:pick-folder", "workspaces"],
  ["mako:place-checkout", "conversations"],
  ["mako:place-harnesses", "harnesses"],
  ["mako:place-reach", "conversations"],
  ["mako:place-sign-in", "harnesses"],
  ["mako:place-sign-in-wait", "harnesses"],
  ["mako:place-update", "application"],
  ["mako:place-version", "application"],
  ["mako:plan-build-claim", "workspaces"],
  ["mako:plan-build-record", "workspaces"],
  ["mako:plan-build-release", "workspaces"],
  ["mako:plan-builds", "workspaces"],
  ["mako:plugins-dir", "tools"],
  ["mako:preference-offer", "harnesses"],
  ["mako:preference-set", "harnesses"],
  ["mako:preferences", "harnesses"],
  ["mako:preferences-file", "harnesses"],
  ["mako:prepare-prompt-files", "conversations"],
  ["mako:project-apex", "conversations"],
  ["mako:project-apex-draft", "conversations"],
  ["mako:project-apex-release", "conversations"],
  ["mako:project-app-setup", "workspaces"],
  ["mako:project-board", "git"],
  ["mako:project-clone", "workspaces"],
  ["mako:project-clone-cancel", "workspaces"],
  ["mako:project-coordinate", "conversations"],
  ["mako:project-coordination", "conversations"],
  ["mako:project-create", "workspaces"],
  ["mako:project-here", "conversations"],
  ["mako:project-hints", "conversations"],
  ["mako:project-identities", "conversations"],
  ["mako:project-image", "git"],
  ["mako:project-link", "conversations"],
  ["mako:project-mail", "conversations"],
  ["mako:project-peer", "conversations"],
  ["mako:project-settings", "workspaces"],
  ["mako:project-settings-save", "workspaces"],
  ["mako:project-source", "conversations"],
  ["mako:project-staging", "conversations"],
  ["mako:project-sync", "conversations"],
  ["mako:project-variables", "workspaces"],
  ["mako:project-variables-here", "workspaces"],
  ["mako:project-variables-remove", "workspaces"],
  ["mako:project-variables-write", "workspaces"],
  ["mako:prompt", "workspaces"],
  ["mako:prompt-upload", "conversations"],
  ["mako:provider-connection-action", "harnesses"],
  ["mako:provider-connections", "harnesses"],
  ["mako:provider-residency", "conversations"],
  ["mako:pull-branches", "git"],
  ["mako:pull-request", "git"],
  ["mako:pull-request-search", "git"],
  ["mako:pull-requests", "git"],
  ["mako:read-file", "workspaces"],
  ["mako:read-live-file", "conversations"],
  ["mako:reading-settings", "conversations"],
  ["mako:recipe-approve", "workspaces"],
  ["mako:relaunch", "application"],
  ["mako:remembered", "conversations"],
  ["mako:remote-fin", "conversations"],
  ["mako:repo-avatar", "git"],
  ["mako:report-crash", "application"],
  ["mako:rerun-checks", "git"],
  ["mako:resolve-file-references", "attribution"],
  ["mako:resolve-turn-media", "media"],
  ["mako:restore-version", "attribution"],
  ["mako:reveal", "workspaces"],
  ["mako:reveal-plugins", "tools"],
  ["mako:review-sessions", "conversations"],
  ["mako:routing-cluster-draft", "conversations"],
  ["mako:routing-clusters", "conversations"],
  ["mako:routing-move", "conversations"],
  ["mako:routing-mute", "conversations"],
  ["mako:routing-of", "conversations"],
  ["mako:routing-sent", "conversations"],
  ["mako:rule-layers", "conversations"],
  ["mako:run-command", "workspaces"],
  ["mako:saved-worktree", "conversations"],
  ["mako:screen-input", "usage"],
  ["mako:screen-view-input", "usage"],
  ["mako:screen-view-leave", "usage"],
  ["mako:screen-view-open", "usage"],
  ["mako:screen-view-read", "usage"],
  ["mako:search", "workspaces"],
  ["mako:select-update-source", "application"],
  ["mako:session-reader-history", "threads"],
  ["mako:set-active-tools", "workspaces"],
  ["mako:set-auto-compaction", "workspaces"],
  ["mako:set-cwd", "workspaces"],
  ["mako:set-model", "workspaces"],
  ["mako:set-name", "workspaces"],
  ["mako:set-thinking", "workspaces"],
  ["mako:set-update-automatic", "application"],
  ["mako:settings-act", "conversations"],
  ["mako:setup", "workspaces"],
  ["mako:setup-act", "workspaces"],
  ["mako:share-change", "usage"],
  ["mako:share-output", "usage"],
  ["mako:share-stop", "usage"],
  ["mako:share-thread", "usage"],
  ["mako:shared-ports", "workspaces"],
  ["mako:shares", "usage"],
  ["mako:shutdown-ack", "application"],
  ["mako:simulator-setup", "control"],
  ["mako:simulator-setup-press", "control"],
  ["mako:simulators-act", "control"],
  ["mako:simulators-list", "control"],
  ["mako:simulators-open", "control"],
  ["mako:simulators-read", "control"],
  ["mako:simulators-record", "control"],
  ["mako:simulators-release", "control"],
  ["mako:simulators-shot", "control"],
  ["mako:simulators-watch", "control"],
  ["mako:skill-act", "tools"],
  ["mako:skills-discover", "tools"],
  ["mako:skills-remove-preview", "tools"],
  ["mako:skills-resolve", "tools"],
  ["mako:skills-sync-apply", "tools"],
  ["mako:skills-sync-preview", "tools"],
  ["mako:snapshot-budget", "conversations"],
  ["mako:snapshot-budget-set", "conversations"],
  ["mako:stage-file", "workspaces"],
  ["mako:stage-file-part", "workspaces"],
  ["mako:stage-file-path", "workspaces"],
  ["mako:storage", "usage"],
  ["mako:storage-budget-set", "usage"],
  ["mako:storage-free", "usage"],
  ["mako:storage-plan", "usage"],
  ["mako:storage-reclaim", "usage"],
  ["mako:store-formats", "threads"],
  ["mako:stream-original", "threads"],
  ["mako:sync-areas", "application"],
  ["mako:sync-read-again", "conversations"],
  ["mako:sync-readings", "conversations"],
  ["mako:sync-status", "conversations"],
  ["mako:telemetry", "usage"],
  ["mako:telemetry-choose", "usage"],
  ["mako:thread-abort-run", "conversations"],
  ["mako:thread-app", "workspaces"],
  ["mako:thread-app-check", "workspaces"],
  ["mako:thread-app-demand", "workspaces"],
  ["mako:thread-app-make-room", "workspaces"],
  ["mako:thread-app-marks", "workspaces"],
  ["mako:thread-app-output", "workspaces"],
  ["mako:thread-app-probe", "workspaces"],
  ["mako:thread-app-restart", "workspaces"],
  ["mako:thread-app-room", "workspaces"],
  ["mako:thread-app-start", "workspaces"],
  ["mako:thread-app-stop", "workspaces"],
  ["mako:thread-app-stop-apps", "workspaces"],
  ["mako:thread-app-take-turn", "workspaces"],
  ["mako:thread-archive", "threads"],
  ["mako:thread-archives", "threads"],
  ["mako:thread-changes", "attribution"],
  ["mako:thread-contexts", "threads"],
  ["mako:thread-continuation-plan", "conversations"],
  ["mako:thread-continuation-resolve", "conversations"],
  ["mako:thread-continue", "conversations"],
  ["mako:thread-continue-offer", "conversations"],
  ["mako:thread-controls", "threads"],
  ["mako:thread-create-session", "threads"],
  ["mako:thread-entry", "threads"],
  ["mako:thread-file", "threads"],
  ["mako:thread-follow", "threads"],
  ["mako:thread-groups", "threads"],
  ["mako:thread-harness-check", "conversations"],
  ["mako:thread-index-older", "threads"],
  ["mako:thread-index-open", "threads"],
  ["mako:thread-index-search", "threads"],
  ["mako:thread-list-read-again", "conversations"],
  ["mako:thread-mark", "threads"],
  ["mako:thread-marks", "threads"],
  ["mako:thread-move", "conversations"],
  ["mako:thread-move-check", "conversations"],
  ["mako:thread-open", "threads"],
  ["mako:thread-origin", "threads"],
  ["mako:thread-original", "threads"],
  ["mako:thread-owner-resolve", "conversations"],
  ["mako:thread-page", "threads"],
  ["mako:thread-preview", "threads"],
  ["mako:thread-purposes", "threads"],
  ["mako:thread-remember-mode", "threads"],
  ["mako:thread-rename", "threads"],
  ["mako:thread-restore-plan", "conversations"],
  ["mako:thread-return", "conversations"],
  ["mako:thread-run", "conversations"],
  ["mako:thread-scratch", "workspaces"],
  ["mako:thread-scratch-set", "workspaces"],
  ["mako:thread-splits", "threads"],
  ["mako:thread-stop", "threads"],
  ["mako:thread-title-regenerate", "threads"],
  ["mako:thread-titles", "threads"],
  ["mako:thread-titles-import", "threads"],
  ["mako:thread-unfollow", "threads"],
  ["mako:thread-watched", "conversations"],
  ["mako:threads", "threads"],
  ["mako:threads-act", "conversations"],
  ["mako:threads-move", "conversations"],
  ["mako:tool-told", "conversations"],
  ["mako:trace", "application"],
  ["mako:trace-lines", "application"],
  ["mako:transcript-document", "conversations"],
  ["mako:turn-wait", "conversations"],
  ["mako:unopened-conversations", "conversations"],
  ["mako:unread-records", "threads"],
  ["mako:unwatch-file", "workspaces"],
  ["mako:update-state", "application"],
  ["mako:usage", "usage"],
  ["mako:usage-shown", "harnesses"],
  ["mako:user-avatar", "git"],
  ["mako:utility-choice", "git"],
  ["mako:utility-model-catalog", "git"],
  ["mako:utility-model-connect", "git"],
  ["mako:utility-model-disconnect", "git"],
  ["mako:utility-model-settings", "git"],
  ["mako:variables-put", "workspaces"],
  ["mako:view-hints", "workspaces"],
  ["mako:wake-device", "usage"],
  ["mako:wake-facts", "usage"],
  ["mako:wake-hold", "usage"],
  ["mako:wake-send", "usage"],
  ["mako:wake-turn-on", "usage"],
  ["mako:watch-file", "workspaces"],
  ["mako:window-shown", "workspaces"],
  ["mako:workspace-move-answer", "workspaces"],
  ["mako:workspace-move-bring", "workspaces"],
  ["mako:workspace-move-bring-stayed", "workspaces"],
  ["mako:workspace-move-forget", "workspaces"],
  ["mako:workspace-move-hold", "workspaces"],
  ["mako:workspace-move-outcome", "workspaces"],
  ["mako:workspace-move-put-back", "workspaces"],
  ["mako:workspace-moves", "workspaces"],
  ["mako:worktree-branches", "workspaces"],
  ["mako:worktree-bring-back", "workspaces"],
  ["mako:worktree-inventory", "workspaces"],
  ["mako:worktree-merge", "workspaces"],
  ["mako:worktree-pulls", "workspaces"],
  ["mako:worktree-removal", "workspaces"],
  ["mako:worktree-remove", "workspaces"],
  ["mako:worktree-retention", "workspaces"],
  ["mako:worktree-retention-set", "workspaces"],
  ["mako:worktree-review", "workspaces"],
  ["mako:worktree-review-diffs", "workspaces"],
  ["mako:worktree-skip", "workspaces"],
  ["mako:worktree-start-point", "workspaces"],
  ["mako:worktree-summaries", "workspaces"],
  ["mako:worktree-update", "workspaces"],
  ["mako:worktree-want", "workspaces"],
  ["mako:worktrees", "workspaces"],
  ["mako:write-plugin", "tools"],
])

/** The domain that declares a host method, so a call can load it before its handler exists; a client call has none. */
export function hostChannelDomain(
  channel: HostChannel
): HostMethodDomain | undefined {
  return domains.get(channel)
}

export function isHostChannel(name: string): name is HostChannel {
  return Object.hasOwn(inputs, name)
}

// Marked pure so a bundle that reads none of these drops the whole table: the call alone would keep it in the desk's
// first script, which reaches this file only through a module that also holds the copy reader.
export const hostChannels: readonly HostChannel[] =
  /* @__PURE__ */ Object.keys(inputs).filter(isHostChannel)

/** A call's argument schema, built anew; a caller that parses often keeps it (`HostCallInputs`). */
export function hostCallSchema<Channel extends HostChannel>(
  channel: Channel
): HostCallInput<Channel> {
  // SAFETY: inputs[channel] is the builder HostCallInput<Channel> is the return type of; TypeScript loses that correlation when calling through a generic key.
  return inputs[channel]() as HostCallInput<Channel>
}

/** Call schemas, each built at its first use rather than when the process starts, kept for as long as their holder lives. */
export class HostCallInputs {
  readonly #built = new Map<HostChannel, z.ZodType>()

  of<Channel extends HostChannel>(channel: Channel): HostCallInput<Channel> {
    let schema = this.#built.get(channel)
    if (!schema) this.#built.set(channel, (schema = hostCallSchema(channel)))
    // SAFETY: `#built` only holds what hostCallSchema(channel) returned for this same key.
    return schema as HostCallInput<Channel>
  }
}
