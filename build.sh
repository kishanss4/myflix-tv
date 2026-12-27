#!/usr/bin/env bash
# Builds both apps with the SDK tools directly (no Gradle, works offline):
#   output/NetOutTV.apk      – Android TV app      (android/)
#   output/NetOutRemote.apk  – phone remote app    (phone-android/)
#   ./build.sh [tv|phone] [--config configs/<site>.yaml]     (default: both, configs/7movies.yaml)
# The TV app's site values come from the config; that step needs Python 3 with PyYAML.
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
KEYSTORE="$HERE/android/netout-release.keystore"
mkdir -p "$OUT"

# Windows (Git Bash): d8 / apksigner are .bat files, and the Windows JDK cannot read /d/... paths
# from @list files.
D8="$BT/d8"; [ -f "$D8" ] || D8="$BT/d8.bat"
APKSIGNER="$BT/apksigner"; [ -f "$APKSIGNER" ] || APKSIGNER="$BT/apksigner.bat"
native_paths() { if command -v cygpath >/dev/null 2>&1; then cygpath -m -f -; else cat; fi; }

if [ ! -f "$KEYSTORE" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" -alias netout -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass netout123 -keypass netout123 -dname "CN=NetOut TV, O=Personal, C=IN" >/dev/null 2>&1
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
  local RES="$SRC/res" RENAME=()
  if [ -d "$SRC/gen" ]; then # site build: icon, label and applicationId come from the config
    RES="$B/res-src"
    cp -r "$SRC/res" "$RES"
    rm -rf "$RES"/mipmap-*
    cp -r "$SITE_ICON"/mipmap-* "$SITE_ICON"/drawable-* "$RES/"
    cp "$SRC/gen/res/values/strings.xml" "$RES/values/strings.xml"
    RENAME=(--rename-manifest-package "$SITE_APP_ID")
  fi
  "$BT/aapt2" compile --dir "$RES" -o "$B/res/res.zip"

  echo "[2/6] link manifest + resources"
  "$BT/aapt2" link -o "$B/base.apk" -I "$PLATFORM" --manifest "$SRC/AndroidManifest.xml" \
    "${RENAME[@]}" --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 "$B/res/res.zip"

  echo "[3/6] javac"
  local SRCDIRS=("$SRC/src" "$B/gen")
  [ -d "$SRC/gen" ] && SRCDIRS+=("$SRC/gen/SiteConfig.java")
  find "${SRCDIRS[@]}" -name '*.java' | native_paths > "$B/sources.txt"
  "$JAVA_HOME/bin/javac" -source 8 -target 8 -encoding UTF-8 -Xlint:-options -nowarn \
    -bootclasspath "$PLATFORM:$BT/core-lambda-stubs.jar" -classpath "${CP#:}" \
    -d "$B/classes" @"$B/sources.txt"

  echo "[4/6] d8 (dex)"
  find "$B/classes" -name '*.class' | native_paths > "$B/classes.txt"
  "$D8" --release --min-api 24 --lib "$PLATFORM" --output "$B/dex" @"$B/classes.txt" "${JARS[@]}"

  echo "[5/6] package + align"
  cp "$B/base.apk" "$B/unaligned.apk"
  if command -v zip >/dev/null 2>&1; then (cd "$B/dex" && zip -q -j "$B/unaligned.apk" classes*.dex)
  else (cd "$B/dex" && "$JAVA_HOME/bin/jar" uf "$B/unaligned.apk" classes*.dex); fi
  # Assets are added here, not with aapt2 -A: on Windows aapt2 stores them as assets/tv\tv.js, which
  # Android cannot find.
  if [ -d "$SRC/assets" ] && [ -n "$(ls -A "$SRC/assets" 2>/dev/null)" ]; then
    mkdir -p "$B/stage" && cp -r "$SRC/assets" "$B/stage/"
    if [ -d "$SRC/gen/assets" ]; then cp -r "$SRC/gen/assets/." "$B/stage/assets/"; fi
    if command -v zip >/dev/null 2>&1; then (cd "$B/stage" && zip -q -r "$B/unaligned.apk" assets)
    else (cd "$B/stage" && "$JAVA_HOME/bin/jar" uf "$B/unaligned.apk" assets); fi
  fi
  "$BT/zipalign" -f -p 4 "$B/unaligned.apk" "$B/aligned.apk"

  echo "[6/6] sign"
  "$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias netout --ks-pass pass:netout123 --key-pass pass:netout123 \
    --v1-signing-enabled true --v2-signing-enabled true --v4-signing-enabled false --out "$OUT/$APK_NAME" "$B/aligned.apk"
  "$APKSIGNER" verify "$OUT/$APK_NAME"
  # every source asset must be in the APK under the exact path the app opens
  if [ -d "$SRC/assets" ]; then
    local listed; listed="$("$JAVA_HOME/bin/jar" tf "$OUT/$APK_NAME" | tr -d '\r')"
    (cd "$B/stage" && find assets -type f) | while read -r f; do
      grep -qxF "$f" <<<"$listed" || { echo "ERROR: $APK_NAME is missing $f" >&2; exit 1; }
    done
  fi
  ls -la "$OUT/$APK_NAME"
  echo "OK → $OUT/$APK_NAME"
}

WHAT="both"
CONFIG="configs/7movies.yaml"
while [ $# -gt 0 ]; do
  case "$1" in
    --config) CONFIG="${2:?--config needs a file}"; shift 2 ;;
    --config=*) CONFIG="${1#*=}"; shift ;;
    tv|phone|both) WHAT="$1"; shift ;;
    *) echo "usage: ./build.sh [tv|phone] [--config FILE]" >&2; exit 2 ;;
  esac
done
if [ "$WHAT" = "tv" ] || [ "$WHAT" = "both" ]; then
  # relative config and icon paths are relative to the repo
  case "$CONFIG" in /*|?:*) ;; *) CONFIG="$HERE/$CONFIG" ;; esac
  PY="${PYTHON:-python3}"
  command -v "$PY" >/dev/null 2>&1 && "$PY" -c "" >/dev/null 2>&1 || PY=python
  rm -rf "$HERE/android/gen"
  SITE_VARS="$("$PY" "$HERE/tools/gen_site_config.py" "$CONFIG" "$HERE/android/gen")"
  eval "${SITE_VARS//$'\r'/}"
  case "$SITE_ICON" in /*|?:*) ;; *) SITE_ICON="$HERE/$SITE_ICON" ;; esac
  build_apk "$HERE/android" NetOutTV.apk "$HERE/android/libs/zxing-core-3.5.3.jar"
fi
if [ "$WHAT" = "phone" ] || [ "$WHAT" = "both" ]; then
  build_apk "$HERE/phone-android" NetOutRemote.apk
fi
