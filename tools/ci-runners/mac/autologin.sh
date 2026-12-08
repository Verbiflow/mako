#!/bin/bash
# ec2-user logs in to a desktop at every start, with no screen lock or sleep: the UI suites' windows need a screen, and a
# Mac EC2 instance boots to its login window. Run as root; the password is random and kept nowhere but the Mac itself.
set -euo pipefail
user=ec2-user
pw=$(openssl rand -hex 12)
dscl . -passwd "/Users/$user" "$pw"
# /etc/kcpassword: the password XORed with macOS's fixed key, padded with zeros to a multiple of 12.
PW="$pw" /usr/bin/python3 -c '
import os
key = [0x7D, 0x89, 0x52, 0x23, 0xD2, 0xBC, 0xDD, 0xEA, 0xA3, 0xB9, 0x1F]
p = os.environ["PW"].encode()
p += b"\0" * (12 - len(p) % 12)
open("/etc/kcpassword", "wb").write(bytes(b ^ key[i % len(key)] for i, b in enumerate(p)))
'
unset pw
chmod 600 /etc/kcpassword
defaults write /Library/Preferences/com.apple.loginwindow autoLoginUser ec2-user
pmset -a sleep 0 displaysleep 0 disksleep 0
defaults write /Library/Preferences/com.apple.screensaver loginWindowIdleTime 0
sudo -u ec2-user defaults -currentHost write com.apple.screensaver idleTime 0
shutdown -r +1
