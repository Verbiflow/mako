import { useEffect } from "react"
import { CheckIcon, ChevronDownIcon, UserRoundIcon } from "lucide-react"
import { placeHarnessBlock, placeHarnessWords, type PlaceHarness, type PlaceHarnesses } from "@mako/host/contracts/place-harnesses"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/menu"
import { Action } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { Shimmer } from "@/components/ui/shimmer"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { useCloudAccount } from "@/state/cloud-account"
import { chooseDeviceSetting, chosenKey, installOnDevice, readDeviceHarnesses, useDeviceHarnesses } from "@/state/device-harnesses"
import { placeHarnessFix } from "@/state/device-harness-fix"
import { signInOnDevice, useDeviceSignIn } from "@/state/device-sign-in"
import { DeviceSignInAnchor } from "./device-sign-in"
import { useHarnessOrder } from "@/state/harness-order"
import { useRunPlace } from "@/state/run-place"
import { setComposerHarness } from "@/state/thread-tuning"
import { useThreads } from "@/state/thread-store"

/** The chosen device's name as the account lists it. */
function useDeviceName(device: string): string {
  return useCloudAccount((state) => state.devices?.list.find((each) => each.id === device)?.name) ?? "That device"
}

/** The device's harnesses in the person's order, then the rest as the device lists them. */
function ordered(catalog: PlaceHarnesses, order: readonly string[]): PlaceHarness[] {
  const rank = (harness: string) => {
    const at = order.indexOf(harness)
    return at === -1 ? order.length : at
  }
  return [...catalog.harnesses].sort((left, right) => rank(left.harness) - rank(right.harness))
}

/** The model a start there runs on: the one chosen there, else the device's default for the harness. */
function modelThere(there: PlaceHarness | undefined, chosen: string | undefined): PlaceHarness["models"][number] | undefined {
  const id = chosen ?? there?.defaultModel
  return there?.models.find((each) => each.id === id)
}

/** The account a start there runs on: the one chosen there, else the one the device starts new Threads on. */
function accountThere(there: PlaceHarness | undefined, chosen: string | undefined): PlaceHarness["accounts"][number] | undefined {
  return there?.accounts.find((each) => !each.signedOut && (chosen === undefined ? each.active : each.name === chosen))
}

export function DeviceChip({ device }: { device: string }) {
  const catalog = useDeviceHarnesses((state) => state.byDevice[device])
  return catalog ? <DeviceAgentModelPicker device={device} catalog={catalog} /> : <Action size="xs" onClick={() => void readDeviceHarnesses(device)}>Refresh models</Action>
}

/**
 * The composer's harness and model chip while a new Thread is to start on another of the person's devices: that
 * device's harnesses, each one's models and accounts there, read from it (`mako:device-harnesses`), never this Mac's.
 * A harness not installed there offers to install it there; one installed and not signed in there offers to sign it
 * in there from here, where the device can, and the line beside the place says the same.
 */
export function DeviceAgentModelPicker({ device, catalog }: { device: string; catalog: PlaceHarnesses }) {
  const harness = useThreads((state) => state.composerHarness)
  const name = useDeviceName(device)
  const order = useHarnessOrder()
  const chosen = useDeviceHarnesses((state) => state.chosen[chosenKey(device, harness)])
  const there = catalog.harnesses.find((each) => each.harness === harness)
  const model = modelThere(there, chosen?.model)
  const account = chosen?.account || (there?.accounts.length ?? 0) > 1 ? accountThere(there, chosen?.account) : undefined
  const label = model?.label ?? harnessLabel(harness)
  return (
    <Menu modal={false} onOpenChange={(open) => void (open && readDeviceHarnesses(device))}>
      <MenuTrigger asChild>
        <button
          type="button"
          data-model-picker
          data-device-model-picker={device}
          data-harness={harness}
          aria-label={`Model on ${name}: ${label}`}
          className={cn(
            "pressable no-drag flex h-7 max-w-[22rem] min-w-0 items-center gap-1.5 px-2",
            "text-ui font-medium text-foreground/85",
            "[transition:transform_var(--duration-press)_var(--ease-out),background-color_120ms_ease]",
            "hover:bg-fill-hover data-[state=open]:bg-fill-selected"
          )}
        >
          <HarnessIcon harness={harness} tinted={false} className="size-3.5 text-muted-foreground" />
          <span className="min-w-0 truncate">{label}</span>
          {account ? <span data-picker-account={account.name} className="min-w-0 max-w-[8rem] truncate font-normal text-faint">· {account.label}</span> : null}
          <ChevronDownIcon className="size-3 shrink-0 text-faint/70" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-[22rem]">
        <MenuLabel>Harnesses on {name}</MenuLabel>
        {ordered(catalog, order).map((each) => (
          <DeviceHarnessRow key={each.harness} device={device} name={name} there={each} active={each.harness === harness} />
        ))}
        {there && (there.accounts.length > 1 || chosen?.account) ? <DeviceAccountRow device={device} there={there} chosen={chosen?.account} /> : null}
      </MenuContent>
    </Menu>
  )
}

function DeviceHarnessRow({ device, name, there, active }: { device: string; name: string; there: PlaceHarness; active: boolean }) {
  const installing = useDeviceHarnesses((state) => state.installing[chosenKey(device, there.harness)] === true) || there.installing
  const chosen = useDeviceHarnesses((state) => state.chosen[chosenKey(device, there.harness)]?.model)
  const label = harnessLabel(there.harness)
  if (!there.installed) {
    // Not on that device: one press picks it and installs it there, as Settings › Harnesses would there.
    return (
      <MenuItem
        disabled={installing || !there.installable}
        data-device-harness={there.harness}
        data-device-harness-state="missing"
        onSelect={() => {
          setComposerHarness(there.harness)
          void installOnDevice(device, name, there.harness)
        }}
      >
        <HarnessIcon harness={there.harness} className="size-3.5" tinted={false} />
        <span className="flex-1 truncate text-foreground/70">{label}</span>
        <span className="text-label text-faint">{installing ? <Shimmer text="Installing…" /> : there.installable ? `Install on ${name}` : `Not on ${name}`}</span>
      </MenuItem>
    )
  }
  if (!there.ready) {
    // Its own sign-in, run there from here where the device can: one press picks it and opens its page here.
    return (
      <MenuItem
        data-device-harness={there.harness}
        data-device-harness-state="signed-out"
        title={there.why}
        onSelect={() => {
          setComposerHarness(there.harness)
          if (there.signIn) void signInOnDevice(device, name, there.harness)
        }}
      >
        <HarnessIcon harness={there.harness} className="size-3.5" tinted={false} />
        <span className="flex-1 truncate text-foreground/70">{label}</span>
        <span className="text-label text-faint">{there.signIn ? `Sign in on ${name}` : "Not signed in there"}</span>
        {active ? <CheckIcon className="size-3.5 shrink-0" /> : <span className="w-3.5 shrink-0" />}
      </MenuItem>
    )
  }
  const model = modelThere(there, chosen)
  return (
    <MenuSub>
      <MenuSubTrigger data-device-harness={there.harness} data-device-harness-state="ready" onClick={() => setComposerHarness(there.harness)}>
        <HarnessIcon harness={there.harness} className="size-3.5" />
        <span className={cn("truncate", active ? "font-medium text-foreground" : "text-foreground/90")}>{label}</span>
        <span className="min-w-0 flex-1 truncate text-right text-label text-faint">{model?.label ?? ""}</span>
      </MenuSubTrigger>
      <MenuSubContent className="w-[16rem]">
        <MenuLabel>{label} models on {name}</MenuLabel>
        {there.models.length === 0 ? (
          <MenuItem data-device-model="default" onSelect={() => {
            setComposerHarness(there.harness)
            chooseDeviceSetting(device, there.harness, "model")
          }}>
            <span className="flex-1 truncate">Its default</span>
          </MenuItem>
        ) : (
          there.models.map((each) => {
            const on = active && each.id === model?.id
            return (
              <MenuItem
                key={each.id}
                data-device-model={each.id}
                onSelect={() => {
                  setComposerHarness(there.harness)
                  chooseDeviceSetting(device, there.harness, "model", each.id)
                }}
              >
                <span className={cn("flex-1 truncate", on && "font-medium text-foreground")}>{each.label}</span>
                <CheckIcon className={cn("size-3.5 shrink-0", on ? "opacity-100" : "opacity-0")} />
              </MenuItem>
            )
          })
        )}
      </MenuSubContent>
    </MenuSub>
  )
}

function DeviceAccountRow({ device, there, chosen }: { device: string; there: PlaceHarness; chosen: string | undefined }) {
  const using = accountThere(there, chosen)
  return (
    <>
      <MenuSeparator />
      <MenuSub>
        <MenuSubTrigger data-account-picker data-device-accounts={there.harness}>
          <UserRoundIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate">Account</span>
          <span className="min-w-0 truncate text-label text-faint">{using?.label ?? "Not chosen"}</span>
        </MenuSubTrigger>
        <MenuSubContent className="w-[18rem]">
          <MenuLabel>{harnessLabel(there.harness)} accounts there</MenuLabel>
          {there.accounts.map((account) => (
            <MenuItem disabled={account.signedOut} key={account.name} data-device-account={account.name} onSelect={() => chooseDeviceSetting(device, there.harness, "account", account.name)}>
              <span className="min-w-0 flex-1 truncate">{account.label}</span>
              <CheckIcon className={cn("size-3.5 shrink-0", account.name === using?.name ? "opacity-100" : "opacity-0")} />
            </MenuItem>
          ))}
        </MenuSubContent>
      </MenuSub>
    </>
  )
}

const lineClass = "flex h-7 min-w-0 items-center gap-1.5 px-1 text-ui text-faint"
const actClass = "shrink-0 px-1.5 text-muted-foreground hover:text-foreground"

/**
 * Beside the place picker while another device is chosen: what keeps the composer's harness from starting there
 * (`placeHarnessBlock`), said before the send, with the one action that fixes it: Install on <device>, Sign in on
 * <device> (its sign-in's card over the line until it ends), Use <the nearest harness ready there>, or Run on this
 * Mac. Nothing while it can start there.
 */
export function DeviceHarnessLine() {
  const device = useRunPlace((state) => state.device)
  return device ? <DeviceHarnessLineOn device={device} /> : null
}

export function DeviceHarnessLineOn({ device, projectOnly }: { device: string; projectOnly?: boolean }) {
  const harness = useThreads((state) => state.composerHarness)
  const catalog = useDeviceHarnesses((state) => state.byDevice[device])
  const installing = useDeviceHarnesses((state) => state.installing[chosenKey(device, harness)] === true)
  const signingIn = useDeviceSignIn((state) => state.byKey[chosenKey(device, harness)]?.phase)
  const name = useDeviceName(device)
  const order = useHarnessOrder()
  useEffect(() => void readDeviceHarnesses(device), [device])
  const chosen = useDeviceHarnesses((state) => state.chosen[chosenKey(device, harness)])
  const block = catalog && placeHarnessBlock(catalog, harness, order, harnessLabel, name, chosen)
  if (!block || (projectOnly && block.kind === "here")) return null
  const words = placeHarnessWords(block, harnessLabel, name)
  const why = catalog.harnesses.find((each) => each.harness === harness)?.why
  return (
    <DeviceSignInAnchor device={device} harness={harness}>
      <span data-device-start="harness" data-device-harness-block={block.kind} className={lineClass}>
        <span data-collapse="2" className="truncate" title={why}>
          {block.line}
        </span>
        {installing ? (
          <Shimmer text="Installing…" className="shrink-0 px-1.5 text-label" />
        ) : signingIn === "starting" || signingIn === "waiting" ? (
          <Shimmer text="Signing in…" className="shrink-0 px-1.5 text-label" />
        ) : (
          <Action size="xs" className={actClass} data-device-start-act={block.kind} title={why} onClick={() => void placeHarnessFix(device, name, block)}>
            {words.action}
          </Action>
        )}
      </span>
    </DeviceSignInAnchor>
  )
}
