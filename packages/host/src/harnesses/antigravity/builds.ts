// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.28, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.28"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "b2be9e93f03b5656c4c103eb123dfeea8b56b8b684948f135e1d52edf174f62b5b63cdb24313171467a0968739cb83d3dbc5d55f3c82aa49b74d4601910d382d"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "6ea18914e1b86240a75d36913e2a3f9d7b791444c535ff7851a3ec50c60bdc7623d844056596b8144e10007db1162746bc529d2b68d50dcf50b2b92f42a08694"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "011437903a2f6ecd91e7ad84730a8601429ae143efdbd3ffe1878147674bd5d083a692d6af5324dd85bb81806d7e78deacf0b97b2cb24e5a75711699597ebc11"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "1e38c0ebd06af60180a5966bbae154679b96dd1532cb90e2ca812ca4b8f0ade8cee7d2fc81a8038424beadd3f557bfdc9b7f69db9ba9fe62806b169326f98d16"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "e254e14f5759f77d8eb3c9a8859c6d88378967989125d31f1d690408ee6798a6c63fe40e8c3b8168926f91b85a9a60bcd9dcb51c434dc7efb12cb0c1e00e1692"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "4ee87d3ad23b9da52b00c1dfbe0f11a2c45d28fa9cde671d07d98b92480ccbb4d44edda6820c855cb35e3cc97ec2929d0989448c953cf554f30987b69ac47ab3"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/windows-x64/cli_windows_x64.exe",
    "sha512": "ee581d1175b4555aa23b43bca2c34cf32f62762dd22579692d6447724ff8880e90a3efb10b16aec30e55db0d01b43401518fcaa3b464dea2af54d0daf799b4a1"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/windows-arm/cli_windows_arm64.exe",
    "sha512": "184b61445e9f1f5e6fa61b57b2608d55f5f95aaa620d35bdddd9923fef85e4bf975f480c53f100a1112b854b3fd8736c50aee1af5cf220c31e8112dc19da3b5e"
  }
} as const
