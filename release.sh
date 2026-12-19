#!/usr/bin/env bash
# Test, then export signed TV APKs to output/release/.
#   ./release.sh [--skip-test <site>]... [configs/<name>.yaml ...]     (default: every config)
# An APK is exported only if tools/scenario_smoke.mjs passes for every site in it. --skip-test
# exports without testing that site and marks the file name -UNTESTED.
# Needs Node + the packages in tools/ (npm install), and Python 3 with PyYAML.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

SKIP=" " CONFIGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-test) SKIP="$SKIP${2:?--skip-test needs a site name} "; shift 2 ;;
    -*) echo "usage: ./release.sh [--skip-test <site>]... [config.yaml ...]" >&2; exit 2 ;;
    *) CONFIGS+=("$1"); shift ;;
  esac
done
[ ${#CONFIGS[@]} -gt 0 ] || CONFIGS=(configs/*.yaml)

PY="${PYTHON:-python3}"
command -v "$PY" >/dev/null 2>&1 && "$PY" -c "" >/dev/null 2>&1 || PY=python

# the site configs inside one config: itself, or a bundle's sites[]
sites_of() {
  "$PY" -c 'import os,sys,yaml
p = sys.argv[1]; c = yaml.safe_load(open(p, encoding="utf-8"))
for s in [os.path.join(os.path.dirname(p), e["config"]) for e in c["sites"]] if "sites" in c else [p]:
    print(s.replace(os.sep, "/"))' "$1" | tr -d '\r'
}

VERSION="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' android/AndroidManifest.xml)"
OUT="output/release"
mkdir -p "$OUT"
PASSED=" " FAILED=" " SUMMARY="" STATUS=0

for cfg in "${CONFIGS[@]}"; do
  name="$(basename "$cfg" .yaml)"
  rm -f "$OUT/$name-tv-"*.apk # never leave an older export looking current
  sites="$(sites_of "$cfg")" || { STATUS=1; SUMMARY+="  $name: unreadable config"$'\n'; continue; }
  suffix="" ok=1
  for file in $sites; do
    site="$(basename "$file" .yaml)"
    if [[ "$SKIP" == *" $site "* ]]; then suffix="-UNTESTED"; continue; fi
    if [[ "$PASSED$FAILED" != *" $site "* ]]; then
      if SITE_CONFIG="$HERE/$file" node tools/scenario_smoke.mjs; then PASSED="$PASSED$site "; else FAILED="$FAILED$site "; fi
    fi
    [[ "$FAILED" == *" $site "* ]] && ok=0
  done
  apk="$OUT/$name-tv-$VERSION$suffix.apk"
  if [ "$ok" = 1 ] && ./build.sh tv --config "$cfg" && cp output/NetOutTV.apk "$apk"; then
    SUMMARY+="  $name: $apk"$'\n'
  else
    SUMMARY+="  $name: NOT EXPORTED (test or build failed)"$'\n'; STATUS=1
  fi
done

printf '\n== release\n%s' "$SUMMARY"
exit $STATUS
