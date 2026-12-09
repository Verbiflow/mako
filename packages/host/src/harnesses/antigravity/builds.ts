// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.26, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.26"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "b284b807fe754bd6bf8902077bf1584cce979553663759337aa2c7e6519ffc5032f004c7a4e87bc63d18e7f885fb8fc5befb720801a12210cdda9c236c0ec162"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "085a65a46b46aa2e37ce1683c3265b3274f1e115a0c0e10b36ba5dcbaafb436156168df7604333de003906ef58b0c0e1bcf73c375347d4d79962fba569af3802"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "329e6075826b130477140cc53d19c51dc92336d417283902d33414a0bef4e3fbc9c504c93d8c3174ed5e2449d9378edffefbaeaca0c0a1c40a4b2fb74fb7fe81"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "e4c21ab9f2d4e201f987eac13a57a984874d5ac5baea8f8aed7a976bd218f1a691c6cb6ac67aa9316f1653c4da83bc1df2d44748d00b4748cfe507ee5f0c7f4a"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "5a4431a730ec72f8bd6e049bc921ca34d310eb6c785f0796c64c08e210cd529c9c6fedee9386653e2dc1820e819341988473114ccc4b597f2159907d00435cb6"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "8e4fed4ceacc980cdaeafbaa94783073e5a6ce6e7e82dde276c03b35f5c7c7b853b19b88d9ec733c216c0f55968377fbb5becbb10a8f6bbad1d5c48e77e373a1"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/windows-x64/cli_windows_x64.exe",
    "sha512": "9cfbf2253b0f7dd4d9bf8b9e8cef9f7d3b62726a567bc7af151baa85616130b8c8673dbe8a3e45119eecd69978ba2ef98a4bec84d1286b088b9ac3f72cc99745"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/windows-arm/cli_windows_arm64.exe",
    "sha512": "0bc3525fb076d743a11e9a9a60eb2aabdd95d969ea819590908e0caec48f03e36fe3142b1ea04340c6430728fb74113d03da6a2cd80e7c519210d4413ae81fc1"
  }
} as const
