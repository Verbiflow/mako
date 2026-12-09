import type { AccountKindInfo } from "@/lib/types"

/**
 * Another way a harness signs an account in, as its form asks for it (`KindSignIn` in `provider-accounts.tsx`): each
 * field's label, what the form starts with, and whether Sign in waits for a field still empty. Apart from the
 * component, so `test-agent-settings.tsx` checks them without a window.
 */

type KindField = AccountKindInfo["fields"][number]

/** A field's label, an optional one saying so. */
export function kindFieldLabel(field: KindField): string {
  return field.optional ? `${field.label} (optional)` : field.label
}

/** What the form starts with: each field's own value (Agent Platform's location, `global`), else empty. */
export function kindStartValues(kind: AccountKindInfo): Record<string, string> {
  return Object.fromEntries(kind.fields.map((field) => [field.id, field.value ?? ""]))
}

/** Whether a field the kind needs is still empty, so Sign in waits for it. */
export function kindMissing(kind: AccountKindInfo, values: Readonly<Record<string, string>>): boolean {
  return kind.fields.some((field) => !field.optional && !values[field.id]?.trim())
}
