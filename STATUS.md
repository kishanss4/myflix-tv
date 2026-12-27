# Status (saved 2026-12-20, branch feat/7movies, not pushed)

## Now
- NetOut (original site) is back as `configs/netout.yaml` at https://netout-app.pages.dev/home, first in the picker; smoke test passes.
- 7movies.la now shows a Cloudflare human check, so the test browser can't load it: exported as UNTESTED (it passed before the check).
- One TV app with a site picker (`configs/all.yaml`) and one app per site.
- **Fixed: every APK built on Windows before this was broken** (assets stored as `tv\tv.js`, so no TV layer,
  phone remote page or ad list). `build.sh` now adds assets itself and fails if one is missing.
- Android TV emulator: picker works; vivarium loads in the app, plays a film, lays out at 1280 px.
- Browser simulator: 7movies and cinejoy passed smoke + playback, **before** the latest `tv.js` changes.

## In progress (vivarium; written, not yet confirmed in the app)
- First focus should land on Play (`configs/vivarium.yaml` preferred + re-check at boot in `tv.js`).
- A windowed in-page player should fill the screen (`fillScreen` in `tv.js`, `[data-tv-fill]` in `tv.css`).

## Next
1. In the emulator: confirm the two items above, then OK pause/resume, left/right seek, Back, rows, search.
2. Same emulator pass for 7movies and cinejoy (never run on Android).
3. `./release.sh --skip-test vivarium`, then install on the TV.

## Waiting on the user
- Try the APK on the real TV (USB stick).
- Back up `android/netout-release.keystore` (not in git; needed to update installed apps).

## Run and test
- Build: `./build.sh tv --config configs/all.yaml`; release: `./release.sh --skip-test vivarium`
- Simulator: `SITE_CONFIG=configs/<site>.yaml node tools/scenario_smoke.mjs` (or `scenario_playback.mjs`)
- Emulator (AVD `tv34` in `toolchain/avd`; run the backend, the launcher detaches):
  `ANDROID_SDK_ROOT`, `ANDROID_AVD_HOME=toolchain/avd`, PATH + `emulator/lib64`, `emulator/lib64/qt/lib`, then
  `emulator/qemu/windows-x86_64/qemu-system-x86_64-headless.exe -avd tv34 -no-window -no-audio -no-snapshot -gpu swiftshader_indirect -memory 3072`
- Drive it: `source tests/tv.sh` (git-ignored): `fresh` (install + open vivarium), `key ok`, `f` (state), `shot name`.
- WebView inspection needs a temporary `WebView.setWebContentsDebuggingEnabled(true)`; never commit it.

## Watch out
- The emulator can segfault during video, and may show black video. First boot can trigger a not-responding dialog.
- Do not use automation tricks to get past vivarium's bot check; test it in the app.
- Edge SmartScreen flags `netout.pages.dev` as harmful.
- Phone "Play on TV" only opens the title page on these sites; phone search does not work on 7movies or vivarium.
- `setup-toolchain.sh` and `tools/package-lock.json` have the user's own uncommitted edits: leave them.
