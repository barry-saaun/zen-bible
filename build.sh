#!/bin/sh
# Builds "Zen Bible.app" next to this script. Needs only the Xcode command line tools.
set -e

cd "$(dirname "$0")"
APP="Zen Bible.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -swift-version 5 main.swift -o "$APP/Contents/MacOS/ZenBible"
cp index.html bible-html.js AppIcon.icns "$APP/Contents/Resources/"

cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>ZenBible</string>
  <key>CFBundleIdentifier</key><string>dev.local.zenbible</string>
  <key>CFBundleName</key><string>Zen Bible</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>LSMinimumSystemVersion</key><string>13.3</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
EOF

codesign --force --sign - "$APP"

rm -rf "/Applications/$APP"
ditto "$APP" "/Applications/$APP"
du -sh "/Applications/$APP"
