#!/usr/bin/env bash
# Stage a reviewed Git tree for Xplore Releases. Does not tag, upload, or touch the running server.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 1 ]] || { echo "Usage: $0 <reviewed-git-ref>" >&2; exit 1; }
tree="$(git rev-parse --verify --end-of-options "$1^{tree}")"
[[ -f android/build/debug.keystore ]] || { echo 'The existing Android signing identity is required.' >&2; exit 1; }
mkdir -p .tmp release
work="$(mktemp -d "$PWD/.tmp/xplore.XXXXXXXX")"
src="$work/src"
mkdir "$src" "$work/assets"
git archive --format=tar "$tree" > "$work/source.tar"
tar -xf "$work/source.tar" -C "$src"
if [[ -e "$src/config/sites.local.json" || -e "$src/.env" || -e "$src/dist" || -e "$src/dist-server" || -e "$src/android/build" ]]; then
  echo 'Unexpected local settings or build artifacts in release source' >&2
  exit 1
fi
version="$(cd "$src" && node -p "require('./package.json').version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+-xplore\.[0-9]+$ ]]
out="$PWD/release/v$version"
[[ ! -e "$out" ]] || { echo "Release directory already exists: $out" >&2; exit 1; }
web="CloudCLI-$version-web.tar.gz"
# Keep the server and APK builds separate. Never make signing material available to npm install scripts.
(
  cd "$src"
  HUSKY=0 ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
  node --test scripts/release/desktopUpdates.test.js
  npm run typecheck
  VITE_BASE_PATH=/ npm run build
  test -f dist/index.html
  test -f dist-server/server/index.js
  test ! -e dist/assets/android-updates
  tar -rf "$work/source.tar" dist dist-server
)
gzip -c "$work/source.tar" > "$work/assets/$web"
mkdir -p "$work/native/android/build"
git archive "$tree" android/app android/build-debug.sh | tar -xf - -C "$work/native"
if [[ -d android/build/dependencies ]]; then
  cp -R android/build/dependencies "$work/native/android/build/"
fi
ln -s "$PWD/android/build/debug.keystore" "$work/native/android/build/debug.keystore"
bash "$work/native/android/build-debug.sh"
apk="$work/native/release/android/cloudcli-debug.apk"
tools="${ANDROID_BUILD_TOOLS:-${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Android/Sdk}}/build-tools/34.0.0}"
"${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar "$tools/lib/apksigner.jar" verify --print-certs "$apk" > "$work/signature.txt"
grep -Fxq 'Signer #1 certificate SHA-256 digest: 73a71682330c446e4fa24e07239b69ff5bc0054cf84a938fa3c62822ca92ae92' "$work/signature.txt"
"${AAPT:-$tools/aapt}" dump badging "$apk" > "$work/badging.txt"
name="$(sed -nE "s/^package: name='ai.cloudcli.mobile' versionCode='([0-9]+)' versionName='([0-9.]+)'.*/CloudCLI-Android-\2-\1.apk/p" "$work/badging.txt")"
[[ "$name" =~ ^CloudCLI-Android-[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]{0,8}\.apk$ ]]
cp "$apk" "$work/assets/$name"
(cd "$work/assets" && sha256sum "$web" "$name" > SHA256SUMS && sha256sum -c SHA256SUMS)
mkdir "$out"
mv "$work/assets/"* "$out/"
echo "Review $out before publishing (source tree $tree). Build directory: $work"
