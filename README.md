# NetOut TV

An Android TV app that turns **https://netout.pages.dev/home** into a TV app like Netflix or Prime Video, plus a phone
app to search, play and control it. Built for the **Tata Play Binge+** box; works on any Android TV / Google TV device
and any Android phone (Android 7.0+).

| APK | Install on | What it is |
|---|---|---|
| `output/NetOutTV.apk` | the TV box | the NetOut TV app (v1.1.0) |
| `output/NetOutRemote.apk` | your Android phone | **NetOut Remote**: finds the TV by itself, search & play, playback controls |

What the TV app adds on top of the website:
- **Fits the TV exactly:** full screen, no zooming, no cut-off edges, and the full desktop layout instead of the phone one.
- **Remote navigation like a TV app:** a white focus ring, rows that scroll and remember your position, and Back that
  behaves sensibly.
- **On-screen TV keyboard** for search, like Netflix, with live results while you type.
- **Remote control inside the video player:** play/pause, seek, and the player's own menus (server, audio language,
  subtitles, quality, episodes, skip intro).
- **Pointer mode:** an on-screen mouse pointer driven by the D-pad, for anything awkward.
- **Phone control:** search on the phone → *Play on TV*; change **quality, server, audio language, subtitles, speed**,
  pause, seek, volume, *Skip intro*, *Next episode* from the phone.
- **Ad and pop-up blocker:** ~81,700 ad, tracker and malware domains; pop-ups, pop-unders and redirects are blocked.
- **Fast:** instant start from a saved copy of the page, early connections, light remote handling. See
  [Performance](#performance).

---

## 1. Install

**TV:**
1. Copy `output/NetOutTV.apk` to a USB drive, or send it with the *Send Files to TV* app.
2. On the Binge+ box, open the file with a file manager and choose **Install**. If asked, allow
   *Install unknown apps* for that file manager.
3. **NetOut** appears in the Apps row with its banner. Open it like any other app.
4. If the app shows **"Update Android System WebView"**, open the Play Store, update *Android System WebView*, and
   reopen NetOut. The site needs a modern web engine (version 85 or newer).

To update, install the new APK over the old one. Your profile, My List and watch progress are kept.

**Phone:** copy `output/NetOutRemote.apk` to the phone (WhatsApp to yourself, USB, Drive, …), open it and allow
*Install unknown apps* when asked.

## 2. Using the TV remote

| Where | Button | What it does |
|---|---|---|
| Browsing | ◀ ▶ ▲ ▼ | Move the white focus ring. Rows scroll automatically and remember where you were |
| | OK | Open / select |
| | Back | Close the open title or search → jump to the top → press twice on Home to exit |
| | **Hold OK** | **Pointer mode** on/off (see below) |
| | **Hold Back** or **Menu** | Side menu: phone-remote QR code, pointer mode, trailers, ad blocker, Home, reload, exit |
| **Search** | OK on 🔍 or on the search box | Opens the **TV keyboard** (below) |
| Season list | OK | Opens a TV-friendly list; ▲ ▼ to choose, OK to confirm |
| **Player** | OK or ⏯ | Play / pause (a small "Paused / Play" label confirms it) |
| | ◀ ▶ | Seek −10 s / +10 s. Hold to keep seeking. ⏪ ⏩ seek 30 s |
| | ▲ ▼ | Show the player's controls and move through them: **Server / Quality, Audio & Subtitles, Episodes, Next episode, Skip intro, Fullscreen** |
| | Back | First closes an open player menu, then leaves the player |

**TV keyboard:** move with the arrows, OK types the letter. Results appear live above the keyboard. **Search** shows the
results page with the first result focused. **Back** closes the keyboard. **TV keyboard / voice** switches to the TV's
own keyboard (useful for voice typing). You can also type from the phone.

**Pointer mode** (hold OK): an arrow pointer appears. The arrows move it (it speeds up the longer you hold), OK clicks,
and pushing against the top or bottom edge scrolls. Press Back or hold OK again to return to normal navigation. Use it
for anything the focus ring can't reach.

**Servers:** the player chooses its server automatically, as on the website. If a server is down it moves to the next
one by itself. If every server fails, the site shows "This title isn't available" with a *Try again* button. You can
still pick a server manually under *Quality / Server* (on the TV or from the phone).

## 3. Phone: NetOut Remote app

1. Phone on the **same Wi-Fi** as the TV (not mobile data, not a guest network). NetOut open on the TV.
2. Open **NetOut Remote** on the phone. It finds the TV by itself (usually within a second or two) and connects.
   Next time it reconnects straight away.
   - Several TVs → tap the one you want. Nothing found → hold **Back** on the TV remote; the menu shows the TV's address
     (e.g. `192.168.1.20:8080`). Type it into the app's address box.
   - To switch TVs later, tap the green status at the top right.
3. The phone's **volume buttons change the TV volume** while the app is open.

The same remote also works without the app: scan the QR code in the TV menu (hold Back), or open the TV's address in
the phone browser.

**Search tab:** type a movie or show and tap a poster.
- **▶ Play on TV** starts it on the TV and opens the Playing tab. For a series, pick a season and tap ▶ next to an
  episode.
- **Open on TV** opens the title's page on the TV without playing.
- **Show on TV ›** shows the same search results on the TV.

**Playing tab** (red dot = something is playing on the TV):
- Title, position, **seek bar**, ⟲ 10 / ⏯ / ⟳ 10, TV volume − / mute / +
- **Skip intro** / **Next episode** buttons, whenever the player shows them
- **Quality, Server, Audio, Subtitles, Speed:** the player's real options, current one highlighted. Tap to switch.
  Reading the options opens the player's menu on the TV for about a second.

**Remote tab:**
- D-pad + OK, Back / Home / Menu, TV volume, ⏪ ⏯ ⏩
- **Type on TV:** fills the TV's search box (or the TV keyboard if it's open)
- **Touchpad:** drag to move the TV pointer, tap to click, two fingers to scroll
- **Settings:** ad blocker on/off, autoplay trailers on/off, reload the TV page, and counts of blocked ads and pop-ups

Only devices on your home network can connect to the TV.

## 4. Troubleshooting

| Problem | Fix |
|---|---|
| Phone app finds no TV | NetOut must be open on the TV, same Wi-Fi. Some routers block discovery: hold Back on the TV and type the address shown into the app |
| Phone page won't open | Phone and TV must be on the same Wi-Fi. Turn off mobile data. Guest networks and routers with "AP / client isolation" block it; use the main network or turn isolation off. The NetOut app must be open on the TV |
| Phone page worked yesterday, not today | The router gave the TV a new address. Hold Back on the TV and use the new QR code |
| "Update Android System WebView" message | Update *Android System WebView* in the Play Store, then reopen NetOut |
| "Can't reach NetOut" | No internet on the TV. It retries by itself when the connection returns, or press *Retry* |
| A title says "This title isn't available" | No server currently has it (the site's own message). Try *Try again* later, or another title |
| Playing tab shows no Audio list | That title's stream has only one audio track (the player itself says so) |
| Something on the page can't be selected | Hold OK for pointer mode, or use the phone touchpad |
| Video keeps buffering | The app recovers stalls by itself (see [Smooth playback](#smooth-playback-no-buffering-after-a-few-minutes)). If it persists, pick 720p or another server in the Playing tab, or use a cable / 5 GHz Wi-Fi |
| Video page looks stuck | Hold Back → *Reload* |

## 5. How it works

```
 Phone browser ──HTTP (LAN, port 8080)──►  RemoteServer ─┐
                                                          ▼
 TV remote ──keys──► MainActivity ──evaluateJavascript──► tv.js (TV layer, inside the page)
                        │   ▲                               │  focus ring, rows, Back logic, deep links
                        │   └──── state (TVNative bridge) ──┘
                        ▼
                     WebView ──every request──► PageInterceptor
                                                 ├─ ad / tracker domain?  → blocked (AdBlocker)
                                                 ├─ netout page HTML      → viewport pinned to 1280 px + tv.js/tv.css injected
                                                 ├─ player iframe HTML    → tv.js injected in "player mode"
                                                 ├─ /t/p/original images  → TV-sized w1280 / w500 versions
                                                 └─ service worker        → disabled
```

- **Screen fit:** the page is always laid out at 1280 CSS px (the site's full desktop layout) and scaled to the TV's
  width. It looks the same on 720p, 1080p and 4K boxes, and the TV's font-size setting can't break it.
- **TV layer (`tv.js`):** runs before the site's own code. It finds everything selectable (including plain clickable
  `<div>`s), moves focus in the pressed direction, keeps focus inside whatever overlay is on top, puts focus on **Play**
  when a title opens, and returns focus to the card you came from when it closes.
- **Player mode:** the same script is injected into the video-player iframes (vidrift, vidout, …). The app sends keys to
  it by message: OK/◀/▶ control the video directly, and ▲/▼ navigate the player's own buttons and menus. Players without
  the layer get the standard keyboard shortcuts as a fallback.
- **TV keyboard:** drawn by the TV layer itself, so it works the same on every box. It types into the site's search
  box with real input events, so the site's own live search runs.
- **Phone player controls:** the player-mode script reads the player's own menus generically (a heading such as Audio /
  Subtitles / Quality / Server followed by options; the current option is marked active or bold). It selects by clicking
  the option inside the player, so it works with the player's own logic, not around it. Live position and *Skip intro* /
  *Next episode* buttons are reported every second.
- **Phone app:** the TV app announces itself on the network (mDNS, `_netouttv._tcp`). The phone app looks for it, and
  also scans its own subnet on ports 8080-8083 for routers that block mDNS, then shows the remote that the TV serves.
- **Phone actions:** "Play on TV" opens the title with the site's own `openModal()` and then presses its Play button
  (movies) or calls its `playEpisode()` (series). It never bypasses the site.
- **Pop-ups:** `window.open`, new windows and main-page redirects to other sites are refused. A short toast shows when a
  redirect was blocked.

## Smooth playback (no buffering after a few minutes)

**The problem:** both video players use the hls.js streaming library, which by default keeps *every second already
watched* in memory (`backBufferLength: Infinity`). On a TV box that memory limit is reached after ~7–8 minutes; from
then on the player can't add new video and buffers forever. Going back and resuming "fixed" it only because a fresh
player starts with empty memory.

**The fix (inside the app, no change to the players):** the TV layer loads before the player's code and gives every
stream TV-friendly settings:

| | before | now |
|---|---|---|
| already-watched video kept in memory | all of it | last 20 s |
| buffered ahead | up to 60 MB | 60–90 s, max 40 MB |
| switching up to a higher quality | normal | only with clear headroom (fewer stalls on Wi-Fi) |

Measured over ~8 minutes of playback: memory held stays flat at ~110–120 s of video. Before, it grew to 435–585 s
and hit the limit at minute 4–5.

**Automatic recovery** if a stream still gets stuck (bad Wi-Fi, server hiccup), escalating step by step:

1. 4 s stuck: jump the small gap in the stream / restart loading.
2. 9 s: the player's own error recovery ("Reconnecting…").
3. 16 s: reload the player and **resume at the same second**, automatically ("Reloading stream…"). This is what you used
   to do by hand. At most twice per 5 minutes, so a dead stream doesn't loop.

While a video plays, the website behind it is no longer drawn, and the WebView stops pre-rendering page tiles, so the
box's memory and GPU go to the video.

Tip: on a weak Wi-Fi signal, choose **720p** in the Playing tab of the phone app (or in the player's Quality menu), or
connect the box with a network cable / 5 GHz Wi-Fi.

## Performance

Things the app does that the TV browser doesn't:
- **Instant start:** the last copy of the site's page is kept on the box and shown immediately at launch, while a
  fresh copy downloads in the background for next time (*Reload* always fetches fresh).
- **Early connections** to the image, catalogue and player servers, so the first posters and the player start sooner.
- Full-resolution TMDB backdrops (`/t/p/original`, often 3–4K) are replaced by `w1280` (posters and logos `w500`). This
  is the biggest cause of stutter on TV boxes.
- Autoplaying YouTube trailers in the title page are **off** by default (toggle in the menu or phone settings).
- Blur effects (`backdrop-filter`, `filter: blur`), which are very expensive on TV GPUs, are replaced with flat panels.
- Analytics and ad scripts are never downloaded.
- Images are cached on the device (120 MB HTTP cache), and the WebView renders off-screen tiles ahead of scrolling.
- Remote presses are cheap: only items near the focus are examined, page structure is cached and refreshed only when
  the page really changes, and the focus ring moves once per press straight to its final spot as a GPU animation.
  Nothing runs per frame while scrolling. Measured at 4× CPU throttle: ~70 ms per press vs ~175 ms in the first
  version (about 15–20 ms on normal hardware).
- The screen stays awake while a video plays (no screensaver mid-movie). If the web engine crashes on a low-memory box,
  it is rebuilt and the page reloaded instead of the app closing.

## Testing

`tools/tvsim.mjs` reproduces the app's page pipeline in Chrome at the TV's exact size (1280 CSS px × 1.5 = 1920×1080):
same HTML rewrite, same `tv.js` / `tv.css`, same player-frame injection, same ad and pop-up blocking. Tests drive it
**only with remote keys and phone commands**:

| Script | Covers |
|---|---|
| `tools/scenario_playback.mjs` | Any site config: a film plays, remote pause / resume / seek, phone info, Back |
| `tools/scenario_nav.mjs` | Boot focus, rows and row memory, title page focus, Back, header |
| `tools/scenario_play.mjs` | Play → player → Back, phone "play episode", season picker, search |
| `tools/scenario_player.mjs` | Inside the player: pause/resume, seek, controls, Audio & Subtitles menu, Back order |
| `tools/scenario_switch.mjs` | Changing audio language and subtitles, switching server, by remote only |
| `tools/scenario_failover.mjs` | Default automatic server choice and fallback when servers are unreachable |
| `tools/soak.mjs` | Continuous random browse / play / search / phone / header cycles, checking invariants after every step |
| `tools/phone_test.mjs` | Phone remote UI at phone size against a mock TV, checking the exact commands sent |
| `tools/scenario_kbd_player.mjs` | TV keyboard typing with the D-pad; phone player API: options, audio and quality switch, pause, seek |
| `tools/phone_e2e.mjs` | Phone UI driving the simulated TV end to end: search → play episode → Playing tab → options → pause / seek |
| `tools/buffer_test.mjs` | ~8 minutes of playback (sped up): how much video the player keeps in memory over time |
| `tools/stall_recovery_test.mjs` | Cuts the stream mid-movie and checks the app recovers and resumes by itself |
| `tools/bench.mjs`, `ab_keys.mjs`, `cpuprofile_keys.mjs`, `diag_hls.mjs` | Performance: frame rate, cost per remote key press, CPU profile, players' hls.js settings |

Results and screenshots go to `tests/` (git-ignored; soak report: `tests/soak/soak_report.json`).

Run them from `app-test/`, e.g. `node tools/soak.mjs 8`, or with npm from `tools/` (`npm run soak`, `npm run test:player`,
…). They need Node 18+ and Google Chrome; the first time, run `cd tools && npm install`.

## Build

```
./build.sh          →  output/NetOutTV.apk + output/NetOutRemote.apk
./build.sh tv       →  only the TV app
./build.sh phone    →  only the phone app
```
The build calls the Android SDK tools directly (aapt2 → javac → d8 → zipalign → apksigner). No Gradle and no internet
needed. The toolchain (JDK 17, SDK 34, ~800 MB) lives in `toolchain/`. On a new machine, create it once with
`./setup-toolchain.sh` (Linux x64).

Both APKs are signed with `android/netout-release.keystore` (alias `netout`, password `netout123`).
**Back this file up somewhere private.** It's excluded from git on purpose (a signing key doesn't belong in a
repository), but Android only installs an update over the existing app if it's signed with the same key. Without it,
`./build.sh` creates a new key, and you'd have to uninstall the old app first.

## Git

The project is ready to push. `.gitignore` excludes:
- `toolchain/`: re-create it with `./setup-toolchain.sh`
- `build/` and `output/*.apk`: rebuild with `./build.sh`; attach APKs to a GitHub Release instead of committing them
- `*.keystore`: see above
- `tools/node_modules/` and `tests/`: re-create with `npm install` and the test scripts

```
cd app-test
git init && git add . && git commit -m "NetOut TV + NetOut Remote"
git remote add origin <your repo URL> && git push -u origin main
```

## Project layout

```
app-test/
├─ output/NetOutTV.apk         the TV app        (build output, git-ignored)
├─ output/NetOutRemote.apk     the phone app     (build output, git-ignored)
├─ build.sh                    builds both APKs
├─ setup-toolchain.sh          downloads JDK 17 + Android SDK into toolchain/
├─ .gitignore
├─ android/
│  ├─ AndroidManifest.xml      TV launcher entry, banner, permissions (internet only)
│  ├─ src/com/netout/tv/
│  │  ├─ MainActivity.java     WebView, remote keys, player keys, pointer mode, side menu + QR, phone commands, error/crash recovery
│  │  ├─ PageInterceptor.java  page rewrite (screen fit + TV layer), player-frame injection, image downsizing
│  │  ├─ AdBlocker.java        domain blocklist with an allow-list for everything the site needs
│  │  ├─ RemoteServer.java     phone-remote HTTP server (LAN only)
│  │  └─ CursorView.java       on-screen pointer
│  ├─ assets/tv/               tv.js, tv.css: the TV layer
│  ├─ assets/phone/            phone remote web app (index.html, app.js, app.css)
│  ├─ assets/adblock/          hosts.txt (StevenBlack unified)
│  ├─ res/                     icon, TV banner, theme
│  └─ libs/                    ZXing core (QR code)
├─ phone-android/              phone app source: MainActivity (connect screen, remote, volume keys), Discovery (mDNS + subnet scan)
├─ configs/                    one <site>.yaml per site (+ launcher icons); ./build.sh --config picks it
├─ tools/                      TV simulator, test scenarios and performance tools (Playwright)
├─ tests/                      screenshots and test reports (generated, git-ignored)
└─ toolchain/                  JDK + Android SDK (local only, git-ignored)
```

## Sites and releases

| Config | APK | Notes |
|---|---|---|
| `configs/7movies.yaml`, `configs/cinejoy.yaml`, `configs/vivarium.yaml` | one app per site | |
| `configs/all.yaml` | one app with a "Choose a site" screen (MENU → Switch site) | |

```bash
./release.sh                          # smoke-test each site, then export to output/release/
./release.sh --skip-test vivarium     # for a site the test browser cannot load; file is marked -UNTESTED
SITE_CONFIG=configs/cinejoy.yaml node tools/scenario_smoke.mjs   # just the test
```

The other `tools/scenario_*.mjs` scripts were written for the original site's pages.

## Customising

| Want to… | Change |
|---|---|
| Change an app's logo | Edit `configs/icons/<name>/`, run `node tools/make_icons.mjs <name>`, then build |
| Build for another site | Copy `configs/7movies.yaml`, add `configs/icons/<site>/brand.json`, run `node tools/make_icons.mjs <site>`, then `./build.sh tv --config configs/<site>.yaml` (needs Python 3 + PyYAML) |
| Block another ad domain | Add it to `block_extra` in the site config, then `./build.sh` |
| Allow a domain the blocker breaks | Add it to `allow` in the site config |
| Change the layout width (bigger or smaller UI) | `LAYOUT_WIDTH` in `PageInterceptor.java` (1280 = default; below ~960 the site switches to its phone layout) |
| Change the phone-remote port | `FIRST_PORT` in `RemoteServer.java` (if it's busy, the next free port up to +11 is used) |
| Trailers on by default | default of `prefs.getBoolean("trailers", false)` in `MainActivity.java` |

## Notes

- The content, its availability and the video servers come from the website and its players; the app doesn't change
  them.
- If the site changes its design, navigation keeps working because it detects clickable elements generically. Only the
  phone's "Play on TV" depends on the site's `openModal()` / `playEpisode()` functions.
