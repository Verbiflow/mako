// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.6.0, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.6.0"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "26c6467ccb35f97d8b23b42fd4aa2afe65d9dfa908126bfb7b8e3ef5f5b20ed4c19baa471a9c078c8ea9cf4f680b91fa5aa61414b825dcbe81e955054b3e6a4d"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "c0e86507afb1d1e5d7bfafbda5d64c234c4aa93373b59c071c0d04555519616b1afc780436ad3fc7313a479a79f39b7cb466c57d4f2a12bf5a6ac5949e44e7a4"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "213ec4765c6d34a570a65755ab67ffb3f64888be7481e2359873aaaa828a99bda23e8b982375a560d05026b52fa12a4750e791b129b78659a35a4fc0669ca843"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "ca6f71b519e4d00c010dc15895c49eddf51cd7701cd2a8c2629b2fa29d5e5f383600988d18f240531cf4318561315e2f133e51cb92d6e7b28043a152de8a4564"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "4d24a41fa3bad8db9d303969db2004d6bd5bc9392747c27d8fe739f048fc59ffade4c66ab97ae84814b07de8d66ebd1cf97a07b1e084655532da2487ae6c3fbc"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "b765827e9b8c57d50504959c69c263db94e11baa0f7be08c4cef823522a238a2e203de03130d7cfb53a31f4756c3cdb45d0d7440cfcdb8339bbbff698412e029"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/windows-x64/cli_windows_x64.exe",
    "sha512": "46ee993d922181586014b1a216a3463fd7fab42e6d13403bd3a6211472284ba4ecf61bb6c7d26aa3fa1c5f885a2fcfb1e5c27e6886800a86a5ca782d3881d130"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/windows-arm/cli_windows_arm64.exe",
    "sha512": "134d9edf4015079a233dd36b50b676b82a331d3abd8d97b7afdb98b830b9f85541ae1fd026d55d442e48872f122a3aed4ca6a831febab636ae8a95ca3e721a22"
  }
} as const
