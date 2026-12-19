// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.6.1, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.6.1"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "d520f3b82986213f36b05220ce6fd4b249b4d41a5ac6b18de3db81631d79bbb6cf996550ebe74e7c46c638e11e9e01a3af05a9d95c375df4be956aac4c961e78"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "9c1679e9c8bee175a1bfea011b31df1621e3078a9f60e5d4b83a065f64af80f08617b9d40d98d50574a8d09345b6c1cb2ccf62a5f292ca009386ca8d7cb7215e"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "30b9f46b8d3574f6b264ea4599d98ef026e32b46e0bcb1605221d8e2796968adf7ab5e5fafefde73719bca5fc3cc481fdc2716061d0463c76961533e3ebcf2c0"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "285b61051acd1d6ff45caf837e7ec8c967fd19ebaae3f9f497f1e1518d90c7eed0cff59a5d210d59f52488655868e405f4fef4cd3d9c9908cd7288edf75cd474"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "3083fa3981831e7d5e232e789fbf10fe8fe890448f223b8a2910991846904cc463760535d1f854649ea95e12996116b435c086dc9cff0b0af5241516ed03cd3a"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "cb52ad3c4b7a4886b4b31c06b884843680d044aa182d27f45dc93a83e318f89adba92eb95f97747e4ec5e5b1f346fd96dd196a062ad6e297e5fc0ac9b6775134"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/windows-x64/cli_windows_x64.exe",
    "sha512": "1bc7d46da13a31c3520b108b31409274403a8dcb54266cd72e83e7415d5803d2542364e1880f0ddb51aa8de537a6e989bc4f0265a854c127e3ef2d5cfa31c410"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/windows-arm/cli_windows_arm64.exe",
    "sha512": "18eead16d6bb0a533528c36ac4f124551247a20ab1893fb993c63cd1c985f99912a349ffc662b8ed8922f8aeb857cd298a4d4ca98fd293113eb477be984d87c3"
  }
} as const
