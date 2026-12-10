#!/usr/bin/env bash
# Selects the newest installed, non-beta Xcode of one major version on a GitHub macOS
# runner, and fails when the image has none. The iOS jobs never build with the image's
# default Xcode: App Store Connect requires a minimum SDK (ITMS-90725: from April 2027,
# the iOS 27 SDK, Xcode 27), and the default moves on the image's schedule, not ours.
# Failing here is the point: a build on an old SDK must not reach App Store Connect
# silently. The jobs run on the `xcode-27` runner label, the image GitHub ships Xcode 27
# on. To move to the next Xcode, change that label and the major version both jobs pass in.
#
# Usage: select-xcode.sh <major version>   e.g. select-xcode.sh 27
set -euo pipefail

MAJOR="${1:?usage: select-xcode.sh <major version>}"

candidates=$(ls -d /Applications/Xcode_"$MAJOR"*.app 2>/dev/null | grep -vi beta || true)
if [ -z "$candidates" ]; then
  echo "::error::No non-beta Xcode $MAJOR on this runner image. Installed:"
  ls -d /Applications/Xcode*.app 2>/dev/null || true
  exit 1
fi

selected=$(printf '%s\n' "$candidates" | sort -V | tail -n 1)
sudo xcode-select -s "$selected/Contents/Developer"
xcodebuild -version
echo "- Xcode: \`$(basename "$selected")\` ($(xcrun --sdk iphoneos --show-sdk-version | sed 's/^/iOS SDK /'))" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
