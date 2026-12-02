// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.22, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.22"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "0c48778d90b3e30b90d037e5049b359f4b74c90b63bf080d68f3362808a948aaf09e5476ad114b962c0135a5a6c91a1490228266bf406d5b5d3d0aee423e2f80"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "abc9a0c92e8df23b5635fb61bd08e947d0fa333f1cc5719e24e195b54f0fae769984c4ba41607dd6c9db5c92dda2c43725daaabdf2b0b7d6fd410c42cdd18e11"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "eeaee801572073a8fa8c1b9faaac62fd2d7e9b76e8b9bd27d5f14707cfa5c64ee8661e08e57ebba8a25efe0714c5fe9d029a29e0412c352eb6714c9699d1fb35"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "c42f8dbf045f4041634155bcc42ad8297cbe34bf6c3e08da87cb31d9b857556496dc6bb06c57ada81e6010457c750008bacd7a4d6d599b3c951870681a857f2b"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "7132d26c34b69040f63a5e73416c747a21426a7fc8b63ffd8b0c48c9b15aa01865a4e34087cbee3440f778e3c63e64fd0e9ff8a2aa7bf116c841f8eb37eda2dc"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "12e6f0980b8a60e7af070297667f97f0874340eb4c35593cc3a82229bcfe7ea7680c628aa3619ce71e4ec7c3877242dcdeda4a8c77675d61b437478994267314"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/windows-x64/cli_windows_x64.exe",
    "sha512": "635c1024383e3779f3590a0e4462bc9ff1585c2eec4d6090f60ae5652f3a3b72d176449fbb064ec303e8c5df8785f8c7296fa85744ec929af334075b55f9b824"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/windows-arm/cli_windows_arm64.exe",
    "sha512": "95f28846a86383372c2315832e38270ad51a998f38f01ba232bea42b075c221e114a825e4bd8b9f0a00b42ddf5d8117af4800a3b0190fb8ab58264f2fc74b676"
  }
} as const
