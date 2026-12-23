#!/bin/bash
# Run via npm run package:mac. The staging area is deliberately empty on every build.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || { echo 'Build on an Apple silicon Mac.' >&2; exit 1; }
export COPYFILE_DISABLE=1
base="$PWD"
mkdir -p dist/runtime release
stage="$(mktemp -d "$base/dist/mac.XXXXXXXX")"
trap 'case "$stage" in "$base"/dist/mac.*) rm -rf -- "$stage" ;; esac' EXIT
app="$stage/image/KubeDeck.app"
contents="$app/Contents"
res="$contents/Resources"
mkdir -p "$res/dist/web/assets" "$contents/MacOS" "$contents/Helpers"
version="$(node -p 'require("./package.json").version')"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
name="KubeDeck-$version-macOS-arm64"
runtime="node-v24.24.0-darwin-arm64"
archive="$base/dist/runtime/$runtime.tar.gz"
digest="a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
if [ ! -f "$archive" ]; then
  curl --fail --show-error --location --proto '=https' --max-time 240 --output "$stage/runtime.tgz" \
    "https://nodejs.org/dist/v24.24.0/$runtime.tar.gz"
  printf '%s  %s\n' "$digest" "$stage/runtime.tgz" | shasum -a 256 -c -
  mv "$stage/runtime.tgz" "$archive"
fi
printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$stage" "$runtime/bin/node" "$runtime/LICENSE"
install -m 755 "$stage/$runtime/bin/node" "$contents/Helpers/node"
node scripts/notices.mjs "$res/THIRD-PARTY-NOTICES.txt" "$stage/$runtime/LICENSE"
install -m 644 LICENSE "$res/LICENSE.txt"
install -m 644 desktop/mac/Info.plist "$contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$version" "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
# Package only built artifacts. Never copy a checkout, arbitrary public files or user settings.
node_modules/.bin/esbuild server/index.ts --bundle --platform=node --target=node24 --format=cjs --outfile="$res/dist/server.cjs"
node scripts/stage-web.mjs "$res/dist/web"
swift desktop/mac/Icon.swift "$stage/KubeDeck.iconset"
iconutil -c icns "$stage/KubeDeck.iconset" -o "$res/KubeDeck.icns"
swiftc -swift-version 5 -target arm64-apple-macos14.0 -O -framework AppKit -framework WebKit \
  -module-cache-path "$base/dist/swift-cache" desktop/mac/Host.swift -o "$contents/MacOS/KubeDeck"
if [ -n "${KUBEDECK_SIGN_IDENTITY:-}" ]; then
  codesign --force --sign "$KUBEDECK_SIGN_IDENTITY" --options runtime --timestamp --entitlements desktop/mac/runtime.plist "$contents/Helpers/node"
  codesign --force --sign "$KUBEDECK_SIGN_IDENTITY" --options runtime --timestamp "$app"
else
  codesign --force --sign - --timestamp=none "$contents/Helpers/node"
  codesign --force --sign - --timestamp=none "$app"
fi
codesign --verify --deep --strict --verbose=2 "$app"
"$contents/MacOS/KubeDeck" --smoke-test
ln -s /Applications "$stage/image/Applications"
install -m 644 desktop/mac/Install.txt "$stage/image/Install.txt"
hdiutil create -quiet -volname "KubeDeck" -srcfolder "$stage/image" -fs HFS+ -format UDZO "$stage/$name.dmg"
if [ -n "${KUBEDECK_SIGN_IDENTITY:-}" ]; then
  codesign --sign "$KUBEDECK_SIGN_IDENTITY" --timestamp "$stage/$name.dmg"
fi
hdiutil verify -quiet "$stage/$name.dmg"
mv -f "$stage/$name.dmg" "release/$name.dmg"
(cd release && shasum -a 256 "$name.dmg" > "$name.dmg.sha256")
echo "Created release/$name.dmg"
