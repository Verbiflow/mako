// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.27, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.27"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "3a6b3b50c27d2977439518818bfedb18f76df7248be7b0a9fe8cfdc2fd70e1fdd761be1fff08ef58311f9b90484ae80cf169d00a4925ecbdd8307875423b1ff2"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "bb9490c4279769d4e5a0c9e8719ef16e77a40815bc42f5ea5a7f67c6b93148d39c8e8ced5faacdd225532967f7b42bf6363dd525b9974a443bd0d30f5e75289a"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "10e4b681c388e020d56f25e07c1838d5dee2a23a57b2cd36bc354c02a58d212b6cbc3b0b7e713c8acd697ac1e74317abbd60aeebb6351ae21c3a158c7ecef8be"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "a3fd0c0844122e9c49471dca97064a34767291243466465be87ade0a258c2f3f36b206b3d0b3c4d281464a8541f56f8675c179952bb258b75d018b95e4d2bf23"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "636f1ac4050ea1a3b6c322fa74b758805c35323e5c17d652820916d1c1e249925fea0f5a84a43a238db6cf0b5a5114462d6925ed7281a601508cfb1703d130fb"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "f5eb581d81cebb247c7a5aefb8d6cdb1db75cb2e5a44aa438697486a1df95e919716dccd681978cbff3ecf6e401651c3decd2587cdddce1090207f609d1e66ab"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/windows-x64/cli_windows_x64.exe",
    "sha512": "de9b1eb9e7d32996152a3432ad3a6eadce4ca29ee60356e002a6d16849ffc15976bc8b3455d2289b2b661ec31c35e7ad7efb8cd58ecd495df73499493cdd0b39"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/windows-arm/cli_windows_arm64.exe",
    "sha512": "e0b2ab6f9dfaf4fbdf114d0a8eec1ec22789d9f7f275b752da92864b14d450987e6b7f5267474b8548e8e89f6dcd415412665ff96f396e78c79ab4e8fc70ee79"
  }
} as const
