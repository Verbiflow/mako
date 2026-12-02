import { CloudIcon } from "lucide-react"
import { CLOUD_ACCESS_SETTINGS } from "@mako/host/contracts/cloud-access"
import { CloudAccessSection } from "@/components/settings/cloud-access-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: CLOUD_ACCESS_SETTINGS,
  title: "Cloud access",
  group: "Tools",
  icon: CloudIcon,
  keywords: [
    "cloud",
    "AWS",
    "Amazon",
    "IAM",
    "role",
    "assume role",
    "Google Cloud",
    "GCP",
    "workload identity",
    "Azure",
    "Entra",
    "Vault",
    "HashiCorp",
    "OIDC",
    "federation",
    "trust policy",
    "CloudFormation",
    "credentials",
    "keys",
    "account",
    "service account",
  ],
  rows: [
    { title: "Clouds", keywords: ["aws", "google cloud", "azure", "vault", "connect a cloud", "role"] },
    { title: "What your cloud sees", keywords: ["claims", "token", "trust policy", "issuer", "oidc"] },
  ],
  Component: CloudAccessSection,
} as const satisfies SettingsSection
