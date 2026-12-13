#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! xcodebuild -version; then
  echo "Select a full Xcode installation in Xcode Settings → Locations before building." >&2
  exit 1
fi

npm run ios:prepare

version=$(node -p "require('./package.json').version")
build_number=${GITHUB_RUN_NUMBER:-1}
mkdir -p build
output="$PWD/build/Note-App-$version-iOS-unsigned.ipa"
staging=$(mktemp -d "${TMPDIR:-/tmp}/note-app-ios.XXXXXX")
trap 'rm -rf "$staging"' EXIT

xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$staging/App.xcarchive" \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$build_number" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= archive

app="$staging/App.xcarchive/Products/Applications/App.app"
test -f "$app/Info.plist"
test -f "$app/public/index.html"
test -f "$app/public/api.js"
mkdir "$staging/Payload"
mv "$app" "$staging/Payload/"
(cd "$staging" && zip -qry Note-App.ipa Payload)
mv "$staging/Note-App.ipa" "$output"
printf '\nUnsigned iOS package: %s\n' "$output"
