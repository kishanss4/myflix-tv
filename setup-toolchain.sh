#!/usr/bin/env bash
# Downloads the build toolchain into toolchain/ (≈ 800 MB): JDK 17 (Temurin) + Android SDK
# command-line tools, platform 34, build-tools 34, platform-tools. Needed once per machine before ./build.sh.
# Linux x64. Run:  ./setup-toolchain.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TC="$HERE/toolchain"
mkdir -p "$TC"
cd "$TC"

if [ ! -x jdk/bin/java ]; then
  echo "[1/3] JDK 17"
  curl -fL -o jdk17.tar.gz "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
  mkdir -p jdk && tar xzf jdk17.tar.gz -C jdk --strip-components=1 && rm jdk17.tar.gz
fi
export JAVA_HOME="$TC/jdk"
export PATH="$JAVA_HOME/bin:$PATH"

if [ ! -x android-sdk/cmdline-tools/latest/bin/sdkmanager ]; then
  echo "[2/3] Android command-line tools"
  CLT=$(curl -fsL https://dl.google.com/android/repository/repository2-3.xml | grep -oE 'commandlinetools-linux-[0-9]+_latest.zip' | sort -u | tail -1)
  curl -fL -o clt.zip "https://dl.google.com/android/repository/$CLT"
  mkdir -p android-sdk/cmdline-tools
  unzip -q clt.zip -d android-sdk/cmdline-tools && mv android-sdk/cmdline-tools/cmdline-tools android-sdk/cmdline-tools/latest && rm clt.zip
fi

echo "[3/3] SDK packages (platform 34, build-tools 34, platform-tools)"
export ANDROID_HOME="$TC/android-sdk" ANDROID_USER_HOME="$TC/android-user"
yes | android-sdk/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null 2>&1 || true
android-sdk/cmdline-tools/latest/bin/sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
echo "Toolchain ready in $TC. Now run ./build.sh"
