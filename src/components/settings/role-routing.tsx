import { useState } from "react"
import { PlusIcon, XIcon } from "lucide-react"
import {
  buildRolePreset,
  ROUTED_ROLES,
  type FinPolicy,
  type FinRolePreset,
  type FinRoleRouting,
  type FinRoleTargets,
  type FinTarget,
  type RoutedRole,
} from "@mako/host/contracts/fin-tuning"
import { IconAction, Segmented } from "@/components/ui/kit"
import { notSaved } from "@/lib/quiet-retry"
import type { HarnessProfile } from "@/lib/types"
import { saveFinPolicy, useFinDefaults } from "@/state/fin-defaults"
import { TargetPicker } from "./fin-rules"

const ROLE_META = {
  lead: { label: "Mission Lead", detail: "Decomposes multi-Fin waves, owns contract v2 pivots, merges" },
  researcher: { label: "Researcher", detail: "High input context, read-only repo synthesis" },
  worker: { label: "Builder (Worker)", detail: "High output tokens, narrow well-specified slice" },
  reviewer: { label: "Reviewer", detail: "Code and design review against the Decision Packet" },
  verifier: { label: "Verifier", detail: "Independent end-to-end check (best on an alternate model family)" },
} as const satisfies Record<RoutedRole, { label: string; detail: string }>

const PRESET_OPTIONS: { value: Exclude<FinRolePreset, "off">; label: string }[] = [
  { value: "balanced", label: "Balanced" },
  { value: "max-quality", label: "Max quality" },
  { value: "custom", label: "Custom" },
]

/**
 * Settings › Fins › Route by role (opt-in): lets users keep Single model by default or opt into per-role model
 * routing with one-click presets (Balanced / Cost-Saver, Max Quality cross-model verify, Custom), a strong-tier
 * escape hatch (`tier: "strong"`), and per-Apex handle overrides.
 */
export function RoleRouting({ order, profiles }: {
  order: readonly string[]
  profiles: Readonly<Record<string, HarnessProfile>>
}) {
  const reading = useFinDefaults((state) => state.reading)
  const [apexDraft, setApexDraft] = useState("")
  const [addingApex, setAddingApex] = useState(false)
  if (!reading) return null

  const policy = reading.policy
  const routing = policy.roleRouting
  const enabled = Boolean(routing && routing.preset !== "off")
  const signedIn = order.filter((harness) => profiles[harness]?.available)
  const available = signedIn.map((harness) => ({
    harness,
    models: profiles[harness]?.models ?? [],
    defaultSettings: profiles[harness]?.settings,
  }))

  const save = (next: FinPolicy) => {
    const again = () => saveFinPolicy(next)
    void again().catch((error: Error) => notSaved("Role routing wasn't saved", { error }, { retry: again }))
  }

  const updateRouting = (next: FinRoleRouting | undefined) => {
    save({ ...policy, roleRouting: next })
  }

  const toggleMode = (mode: "single" | "role") => {
    if (mode === "single") {
      updateRouting(undefined)
      return
    }
    const built = buildRolePreset("balanced", available, signedIn[0])
    updateRouting({ preset: "balanced", ...built, ...(routing?.byApex && { byApex: routing.byApex }) })
  }

  const applyPreset = (preset: Exclude<FinRolePreset, "off">) => {
    if (preset === "custom") {
      updateRouting({
        preset: "custom",
        roles: routing?.roles ?? {},
        ...(routing?.strong && { strong: routing.strong }),
        ...(routing?.byApex && { byApex: routing.byApex }),
      })
      return
    }
    const built = buildRolePreset(preset, available, signedIn[0])
    updateRouting({ preset, ...built, ...(routing?.byApex && { byApex: routing.byApex }) })
  }

  const setRoleTarget = (role: RoutedRole, target: FinTarget | undefined) => {
    const roles: FinRoleTargets = { ...routing?.roles }
    if (target) roles[role] = target
    else delete roles[role]
    updateRouting({
      preset: "custom",
      roles,
      ...(routing?.strong && { strong: routing.strong }),
      ...(routing?.byApex && { byApex: routing.byApex }),
    })
  }

  const setStrongTarget = (target: FinTarget | undefined) => {
    updateRouting({
      preset: "custom",
      roles: routing?.roles ?? {},
      ...(target && { strong: target }),
      ...(routing?.byApex && { byApex: routing.byApex }),
    })
  }

  const addApexOverride = () => {
    const handle = apexDraft.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "")
    if (!handle) return
    const byApex = { ...routing?.byApex, [handle]: routing?.byApex?.[handle] ?? {} }
    updateRouting({
      preset: routing?.preset && routing.preset !== "off" ? routing.preset : "custom",
      roles: routing?.roles ?? {},
      ...(routing?.strong && { strong: routing.strong }),
      byApex,
    })
    setApexDraft("")
    setAddingApex(false)
  }

  const setApexRoleTarget = (handle: string, role: RoutedRole, target: FinTarget | undefined) => {
    const current: FinRoleTargets = { ...routing?.byApex?.[handle] }
    if (target) current[role] = target
    else delete current[role]
    const byApex = { ...routing?.byApex, [handle]: current }
    updateRouting({
      preset: routing?.preset && routing.preset !== "off" ? routing.preset : "custom",
      roles: routing?.roles ?? {},
      ...(routing?.strong && { strong: routing.strong }),
      byApex,
    })
  }

  const removeApexOverride = (handle: string) => {
    const byApex = { ...routing?.byApex }
    delete byApex[handle]
    updateRouting({
      preset: routing?.preset && routing.preset !== "off" ? routing.preset : "custom",
      roles: routing?.roles ?? {},
      ...(routing?.strong && { strong: routing.strong }),
      ...(Object.keys(byApex).length && { byApex }),
    })
  }

  const apexOverrides = Object.entries(routing?.byApex ?? {})

  return (
    <section className="flex flex-col gap-3" aria-label="Route Fins by role">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-ui font-medium">Route Fins by role</h3>
          <p className="mt-0.5 text-label text-muted-foreground">
            Optional. Keep one model everywhere by default, or assign cheaper fast models to Researchers and Builders
            while keeping Frontier models on Leads and cross-family Verifiers.
          </p>
        </div>
        <Segmented
          label="Fin model routing mode"
          value={enabled ? "role" : "single"}
          options={[
            { value: "single", label: "Single model" },
            { value: "role", label: "By role" },
          ]}
          onChange={toggleMode}
        />
      </div>

      {enabled && routing ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 bg-shell/55 px-3 py-2">
            <span className="text-label text-muted-foreground">Preset</span>
            <Segmented
              label="Role routing preset"
              value={routing.preset === "off" ? "balanced" : routing.preset}
              options={PRESET_OPTIONS}
              onChange={applyPreset}
            />
          </div>

          <div role="list" aria-label="Model per Fin role" className="flex flex-col gap-px">
            {ROUTED_ROLES.map((role) => (
              <div key={role} role="listitem" data-role-route={role} className="flex items-center gap-3 bg-raised px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-ui font-medium">{ROLE_META[role].label}</p>
                  <p className="truncate text-label text-faint">{ROLE_META[role].detail}</p>
                </div>
                <TargetPicker
                  target={routing.roles?.[role]}
                  profiles={profiles}
                  signedIn={signedIn}
                  apexOwn
                  onChoose={(target) => setRoleTarget(role, target)}
                />
              </div>
            ))}
            <div role="listitem" data-role-route="strong" className="flex items-center gap-3 bg-shell/55 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-ui font-medium">Strong-tier escape hatch</p>
                <p className="truncate text-label text-faint">Used when a Lead requests tier: "strong" for a tricky slice</p>
              </div>
              <TargetPicker
                target={routing.strong}
                profiles={profiles}
                signedIn={signedIn}
                apexOwn
                onChoose={setStrongTarget}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-label font-medium text-muted-foreground">Per-Apex overrides</span>
              {!addingApex ? (
                <button
                  type="button"
                  onClick={() => setAddingApex(true)}
                  className="pressable inline-flex items-center gap-1 text-label font-medium text-foreground/80 hover:text-foreground"
                >
                  <PlusIcon className="size-3" />
                  Add Apex override
                </button>
              ) : null}
            </div>
            {addingApex ? (
              <div className="flex items-center gap-2 bg-raised px-3 py-2">
                <input
                  type="text"
                  value={apexDraft}
                  onChange={(event) => setApexDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") addApexOverride()
                    if (event.key === "Escape") {
                      setApexDraft("")
                      setAddingApex(false)
                    }
                  }}
                  placeholder="Apex handle (e.g. payments-core)"
                  aria-label="Apex handle for role override"
                  autoFocus
                  className="min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-faint"
                />
                <button
                  type="button"
                  onClick={addApexOverride}
                  className="pressable bg-fill-selected px-2 py-1 text-label font-medium text-foreground"
                >
                  Add
                </button>
                <IconAction size="xs" label="Cancel" onClick={() => { setApexDraft(""); setAddingApex(false) }}>
                  <XIcon />
                </IconAction>
              </div>
            ) : null}
            {apexOverrides.map(([handle, targets]) => (
              <div key={handle} className="flex flex-col gap-px bg-shell/40 p-2">
                <div className="flex items-center justify-between gap-2 px-1 pb-1">
                  <span className="text-label font-medium text-foreground">apex:{handle}</span>
                  <IconAction size="xs" label={`Remove overrides for ${handle}`} onClick={() => removeApexOverride(handle)}>
                    <XIcon />
                  </IconAction>
                </div>
                <div className="flex items-center justify-between gap-3 bg-raised px-2.5 py-2">
                  <span className="text-label text-muted-foreground">Builder (Worker)</span>
                  <TargetPicker
                    target={targets.worker}
                    profiles={profiles}
                    signedIn={signedIn}
                    apexOwn
                    onChoose={(target) => setApexRoleTarget(handle, "worker", target)}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 bg-raised px-2.5 py-2">
                  <span className="text-label text-muted-foreground">Verifier</span>
                  <TargetPicker
                    target={targets.verifier}
                    profiles={profiles}
                    signedIn={signedIn}
                    apexOwn
                    onChoose={(target) => setApexRoleTarget(handle, "verifier", target)}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  )
}
