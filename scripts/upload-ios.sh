#!/bin/bash
# Builds the iPhone app and uploads it to App Store Connect (TestFlight).
# It doesn't submit anything for review. Run it from anywhere: scripts/upload-ios.sh
set -u
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
cd "$(dirname "$0")/../safari/AI Blocker Pro" || exit 1

OUT="$(mktemp -d)"
ARCHIVE="$OUT/AIBlocker.xcarchive"

fail() {
  echo
  echo "STOPPED: $1. Copy everything from here down and send it:"
  grep -E "error:|error |Error Domain|ITMS|failed" "$2" | sort -u | tail -20
  echo "Full log: $2"
  exit 1
}

echo "1 of 2: Building. This takes a few minutes..."
xcodebuild archive -project "AI Blocker Pro.xcodeproj" -scheme "AI Blocker Pro (iOS)" \
  -destination "generic/platform=iOS" -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates > "$OUT/build.log" 2>&1 || fail "the build failed" "$OUT/build.log"

info() { /usr/libexec/PlistBuddy -c "Print :ApplicationProperties:$1" "$ARCHIVE/Info.plist"; }
echo "   Built version $(info CFBundleShortVersionString) ($(info CFBundleVersion))"

cat > "$OUT/options.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>GM77J26D38</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
P

echo "2 of 2: Uploading to Apple..."
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/options.plist" \
  -exportPath "$OUT/export" -allowProvisioningUpdates > "$OUT/upload.log" 2>&1 || fail "the upload failed" "$OUT/upload.log"

echo
echo "DONE. Apple has the build. It shows up in TestFlight after processing."
