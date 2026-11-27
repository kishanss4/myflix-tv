#!/usr/bin/env bash
# Builds both apps with the SDK tools directly (no Gradle, works offline):
#   output/CineJoyTV.apk      – Android TV app      (android/)
#   output/CineJoyRemote.apk  – phone remote app    (phone-android/)
#   ./build.sh [tv|phone]     (default: both)
# Toolchain lives in toolchain/ (JDK 17 + Android SDK build-tools 34 / platform 34).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TC="$HERE/toolchain"
export JAVA_HOME="$TC/jdk"
export PATH="$JAVA_HOME/bin:$PATH"
SDK="$TC/android-sdk"
BT="$SDK/build-tools/34.0.0"
PLATFORM="$SDK/platforms/android-34/android.jar"
OUT="$HERE/output"
KEYSTORE="$HERE/android/CINEJOY-release.keystore"
mkdir -p "$OUT"

if [ ! -f "$KEYSTORE" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" -alias CINEJOY -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass CINEJOY123 -keypass CINEJOY123 -dname "CN=CineJoy TV, O=Personal, C=IN" >/dev/null 2>&1
fi

# build_apk <source dir> <apk name> [extra jars...]
build_apk() {
  local SRC="$1" APK_NAME="$2"; shift 2
  local JARS=("$@")
  local B="$HERE/build/$(basename "$SRC")"
  local CP=""
  for j in "${JARS[@]}"; do CP="$CP:$j"; done
  echo "=== $APK_NAME"
  rm -rf "$B" && mkdir -p "$B/res" "$B/gen" "$B/classes" "$B/dex"

  echo "[1/6] compile resources"
  "$BT/aapt2" compile --dir "$SRC/res" -o "$B/res/res.zip"

  echo "[2/6] link manifest + resources + assets"
  local ASSETS=()
  if [ -d "$SRC/assets" ] && [ -n "$(ls -A "$SRC/assets" 2>/dev/null)" ]; then ASSETS=(-A "$SRC/assets"); fi
  "$BT/aapt2" link -o "$B/base.apk" -I "$PLATFORM" --manifest "$SRC/AndroidManifest.xml" \
    "${ASSETS[@]}" --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 "$B/res/res.zip"

  echo "[3/6] javac"
  find "$SRC/src" "$B/gen" -name '*.java' > "$B/sources.txt"
  "$JAVA_HOME/bin/javac" -source 8 -target 8 -encoding UTF-8 -Xlint:-options -nowarn \
    -bootclasspath "$PLATFORM:$BT/core-lambda-stubs.jar" -classpath "${CP#:}" \
    -d "$B/classes" @"$B/sources.txt"

  echo "[4/6] d8 (dex)"
  find "$B/classes" -name '*.class' > "$B/classes.txt"
  "$BT/d8" --release --min-api 24 --lib "$PLATFORM" --output "$B/dex" @"$B/classes.txt" "${JARS[@]}"

  echo "[5/6] package + align"
  cp "$B/base.apk" "$B/unaligned.apk"
  (cd "$B/dex" && zip -q -j "$B/unaligned.apk" classes*.dex)
  "$BT/zipalign" -f -p 4 "$B/unaligned.apk" "$B/aligned.apk"

  echo "[6/6] sign"
  "$BT/apksigner" sign --ks "$KEYSTORE" --ks-key-alias CINEJOY --ks-pass pass:CINEJOY123 --key-pass pass:CINEJOY123 \
    --v1-signing-enabled true --v2-signing-enabled true --v4-signing-enabled false --out "$OUT/$APK_NAME" "$B/aligned.apk"
  "$BT/apksigner" verify "$OUT/$APK_NAME"
  ls -la "$OUT/$APK_NAME"
  echo "OK → $OUT/$APK_NAME"
}

WHAT="${1:-both}"
if [ "$WHAT" = "tv" ] || [ "$WHAT" = "both" ]; then
  build_apk "$HERE/android" CineJoyTV.apk "$HERE/android/libs/zxing-core-3.5.3.jar"
fi
if [ "$WHAT" = "phone" ] || [ "$WHAT" = "both" ]; then
  build_apk "$HERE/phone-android" CineJoyRemote.apk
fi
