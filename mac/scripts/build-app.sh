#!/bin/bash
# CNC Slicer.app を作って zip にする
#   ./mac/scripts/build-app.sh [version]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${1:-0.1.0}"
OUT="${BUILD_DIR:-$ROOT/build}"
APP="$OUT/CNC Slicer.app"

cd "$ROOT"
npm run build
cd "$ROOT/mac"
swift build -c release --arch arm64 --arch x86_64
BIN="$(swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/CNCSlicer"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/CNCSlicer"
cp "$ROOT/dist/CNCSlicer.html" "$APP/Contents/Resources/"

# アイコン
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
swift "$ROOT/mac/scripts/make-icon.swift" "$OUT/icon1024.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$OUT/icon1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$OUT/icon1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

doc() { # ext name role
cat <<D
    <dict>
      <key>CFBundleTypeName</key><string>$2</string>
      <key>CFBundleTypeRole</key><string>$3</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>CFBundleTypeExtensions</key><array><string>$1</string></array>
    </dict>
D
}
cat > "$APP/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>CNC Slicer</string>
  <key>CFBundleDisplayName</key><string>CNC Slicer</string>
  <key>CFBundleIdentifier</key><string>io.github.kenpi1192.cncslicer</string>
  <key>CFBundleExecutable</key><string>CNCSlicer</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>CFBundleDevelopmentRegion</key><string>ja</string>
  <key>CFBundleDocumentTypes</key>
  <array>
$(doc dxf "DXF Drawing" Viewer)
$(doc svg "SVG Drawing" Viewer)
$(doc stl "STL Model" Viewer)
$(doc 3mf "3MF Model" Viewer)
$(doc cncproj "CNC Slicer Project" Editor)
  </array>
</dict>
</plist>
P

codesign --force --deep --sign - "$APP"
cd "$OUT"
rm -f "CNCSlicer-$VERSION-mac.zip"
ditto -c -k --keepParent "CNC Slicer.app" "CNCSlicer-$VERSION-mac.zip"
echo "==> $OUT/CNCSlicer-$VERSION-mac.zip"
