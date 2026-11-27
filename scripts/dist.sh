#!/bin/bash
# Compila DriveDock.app, la firma ad-hoc e crea il DMG in dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
VER=$(node -p "require('./package.json').version")
rm -rf dist/mac-arm64
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir --arm64
codesign --force --deep -s - dist/mac-arm64/DriveDock.app
STAGE=$(mktemp -d)
cp -R dist/mac-arm64/DriveDock.app "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f dist/DriveDock-*.dmg
hdiutil create -volname "DriveDock" -srcfolder "$STAGE" -ov -format UDZO "dist/DriveDock-$VER-arm64.dmg"
rm -rf "$STAGE"
echo "Creato dist/DriveDock-$VER-arm64.dmg"
