import { cloudAccountStore } from "../../src/state/cloud-account"

/** The renderer knows which account owns a listing even before the owner answers. */
export function referenceAccount(account: string, device: string) {
  cloudAccountStore.set({ account: {
    cloud: "cloud.example.com",
    state: {
      status: "signed-in", connection: "connected", kept: "memory",
      account: { id: account, name: "Fixture", email: "fixture@example.com", image: null, entitlements: [] },
      device: { id: device, name: "Reader", kind: "desktop", platform: "Windows", appVersion: null,
        enrolledBy: "browser", createdAt: "2026-10-01T00:00:00Z", lastSeenAt: "2026-10-01T00:00:00Z" },
    },
  } })
}
