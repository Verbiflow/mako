// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.21, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.21"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "57774b4dfe6450f0be611f108fb5321d821291631fcee9372f4630d373426a41085b22883c4b33540f28e9b666b64a4dc21b45f42059223ec373e5ed1ef288fe"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "1127942c313690d61522fcb7f23d33b4763e04a6ec0bfae3a79a1fb00bdc529f11b82223f74b4edc57a870381ccc295258a0f352a0b3d1adb6685644b43f9e8e"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "bc704c0539f15dcf6f9b0661a68a2a5c18d63ef5e87061b677200e0c2f44cb93ab8920fd3db609cd54b061559620734955112fdc64900ddaa7c48ad621dc06ae"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "1a8bba2c2a1397b614be1df2101c5dad3f238a56332831ff464079ddafa1e893f6b5a68fb05a0f316e50ae4b5297acba93c1ddef230bcfe1192d23c14c49623d"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "877aa7aca73fe55e247fe3706714f6c4e67b4491502a344e71255df059b317374bb903b3480d4f82a137ba1bea3b9dd21584f076daf919d07faa4ab69e5881f6"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "790bdeecc30d3fe9df1bf3074ad19c7342bb45fbe0e327730785925ec7711eda79c1e8938afebe379c1e0ca9f3308fb5e39d046beec56e467c16339e16bc6858"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/windows-x64/cli_windows_x64.exe",
    "sha512": "39731149b54eec4c838e4786edcf3461b33ab686a76485acae328b06f4fadf1c9f95b82c8f7711b7c00b14768e8b411a30ade029e432e89925fce5f1d8720e91"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800/windows-arm/cli_windows_arm64.exe",
    "sha512": "aa3fac4a1693144ec90f98e771ed993d8781f3fd902ec97b299386d02a6212aeb9b7ad20021bbaf316c73d24959695b572fa236ef28590503cd87a2bb76d5308"
  }
} as const
