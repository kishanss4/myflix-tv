# Status (2026-12-27, branch feat/7movies, released as v1.2.0)

## Now (v1.2.0)
- Each app has its own logo, TV banner and picker tile, drawn by `tools/make_icons.mjs` from `configs/icons/<name>/brand.json`.
- All four sites open in the Android TV emulator at the right size; Vivarium, 7Movies and Cinejoy put focus on Play.
- 7Movies' fake "Are you over 18?" ad is blocked by address pattern (`AdBlocker.isAdLoader`), with a backup in `tv.js`.
- Simulator: NetOut and Cinejoy pass browsing and playback. 7Movies (Cloudflare) and Vivarium (Anubis) cannot be opened there.

## Next
1. Hear back from the real TV: video on each site, and Vivarium's player filling the screen (`fillScreen` in `tv.js`).
2. Phone search on NetOut and 7Movies.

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
