// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.32, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.32"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "deb377d78df310c2a03dfa93092bc56f20db4152a14d9eda9f81615334a2808f3869e27b4ddc63985dcabc23e88169f5b4a73db9aa26f9b93a3a3069dca09ec6"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "22b36c35b05a53ff6c1f5e3b9d078c9d8b868aba2d35130416baed8c66ec8d1105958cc2215453290f642bb080287da4a4858ba5ddcb94c114347c76b9212aa7"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "f6ad9a71eaedf44327e9923336b5997566d2c42a960871b7dc900b38fd6a8087b37f5d2a69d155ef885292c76de655cd70d0c4c29c9e0f5592bb7f6895125545"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "b70c88fcc428517080a2b3978b517a85bcbded6ce90d72feb7b377ee3561536fcb58a18e4a250cc853ca2ee06a338a592541c940ae51c905bf6beec41232ee16"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "91832081c5e07aaa699df01884afef7e86802e302499d9418197fb1c3efcdcc2b6eb6398d97cfef624701236bf3c92433b2934c7645dbfcb1e77cb7bbe29556f"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "78a311f74f2f0ed0f5e296329c885979d8ed9e2026cb95212b641c5d900d661cbcf29ef850c376da48d0dc611d282227fdd707119674a024ac240aad8d5f75c7"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-x64/cli_windows_x64.exe",
    "sha512": "4a5492fed2cf8ee1b1fd3918c8ea321652847832eacbe7140ae5a66f168303e5b9ed3da0383789e705b58c0048dd1f164839e26219a08e61e0c6670d16e3a3e9"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-arm/cli_windows_arm64.exe",
    "sha512": "0d7e18c84e965b38e6644856b315245d50f6f98c713ce5b951bfc21a4ea7a13580658351598da1b205d2c4b61deb1a4381c3970e73dcaadeacf2993c5714c93f"
  }
} as const
