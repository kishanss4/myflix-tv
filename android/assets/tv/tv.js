/*
 * NetOut TV layer.
 * Injected as the very first <script> of every site page by the Android app
 * (PageInterceptor), so it runs before any of the site's own code.
 *
 * Responsibilities
 *  - D-pad spatial navigation with a visible focus ring (Netflix-style rows that remember position)
 *  - Back handling (close overlays / modal / player) that native code asks about
 *  - Deep actions used by the phone remote: open a title, play a movie / episode, search, type text
 *  - Popup / install-banner / service-worker suppression and a few perf tweaks for weak TV GPUs
 *  - Reporting page state (path, player active, text input focused) to native code
 *
 * Native → JS : window.__tv.<method>(...) via evaluateJavascript
 * JS → native : window.TVNative.<method>(token, arg)  (token stops 3rd-party iframes using the bridge)
 */
(function () {
  'use strict';
  if (window.__tv) return;

  var CFG = window.__TV_CFG || {};
  var NATIVE = window.TVNative || null;
  // The same script is injected into video-player iframes; there it runs in "player frame" mode.
  var IS_FRAME = window.top !== window;
  // Site values from configs/<site>.yaml (see tools/gen_site_config.py).
  var SITE = CFG.site || {}, S = SITE.selectors || {}, R = SITE.routes || {}, PLAY = SITE.play || {};

  /* ------------------------------------------------------------------ */
  /* 0. Streaming tuning for TV boxes (player frames only)               */
  /* ------------------------------------------------------------------ */
  // Players load hls.js as a global after this script. We wrap the constructor so every stream uses
  // TV-friendly buffering: by default hls.js keeps EVERYTHING already watched in memory
  // (backBufferLength: Infinity); on a TV box that fills the media memory limit after a while and the
  // video starts to stall ("go back and resume" fixes it because that empties the buffer).
  var hlsInstances = [];
  var TV_HLS = {
    backBufferLength: 20,          // keep only the last 20 s already watched
    maxBufferLength: 60,           // aim for 60 s ahead …
    maxMaxBufferLength: 90,        // … never more than 90 s …
    maxBufferSize: 40 * 1000 * 1000, // … or 40 MB
    abrBandWidthFactor: 0.9,       // slightly conservative bandwidth estimate
    abrBandWidthUpFactor: 0.6,     // switch UP in quality only with clear headroom
    highBufferWatchdogPeriod: 2,   // detect + nudge over small gaps sooner
    nudgeMaxRetry: 8
  };
  function tuneHlsConfig(c) {
    c = c || {};
    var o = {}, k;
    for (k in c) if (Object.prototype.hasOwnProperty.call(c, k)) o[k] = c[k];
    var back = typeof c.backBufferLength === 'number' && c.backBufferLength >= 0 ? c.backBufferLength : Infinity;
    o.backBufferLength = Math.min(back, TV_HLS.backBufferLength);
    o.maxBufferLength = Math.min(Math.max(c.maxBufferLength || 30, 30), TV_HLS.maxBufferLength);
    o.maxMaxBufferLength = Math.min(c.maxMaxBufferLength || 600, TV_HLS.maxMaxBufferLength);
    o.maxBufferSize = Math.min(c.maxBufferSize || 60e6, TV_HLS.maxBufferSize);
    ['abrBandWidthFactor', 'abrBandWidthUpFactor', 'highBufferWatchdogPeriod', 'nudgeMaxRetry'].forEach(function (key) {
      if (c[key] == null) o[key] = TV_HLS[key];
    });
    return o;
  }
  if (IS_FRAME && typeof Proxy === 'function' && typeof Reflect === 'object') {
    var hlsWrapped = new WeakSet(), hlsCurrent;
    var wrapHls = function (H) {
      if (!H || typeof H !== 'function' || hlsWrapped.has(H)) return H;
      try { var tuned = tuneHlsConfig(H.DefaultConfig); for (var k in tuned) H.DefaultConfig[k] = tuned[k]; } catch (e) { /* ignore */ }
      var P = new Proxy(H, {
        construct: function (target, args, newTarget) {
          var a = Array.prototype.slice.call(args);
          a[0] = tuneHlsConfig(a[0]);
          var inst = Reflect.construct(target, a, newTarget);
          hlsInstances.push(inst);
          if (hlsInstances.length > 4) hlsInstances.shift();
          return inst;
        }
      });
      hlsWrapped.add(P);
      return P;
    };
    try {
      if (window.Hls) hlsCurrent = wrapHls(window.Hls);
      Object.defineProperty(window, 'Hls', {
        configurable: true, enumerable: true,
        get: function () { return hlsCurrent; },
        set: function (H) { hlsCurrent = wrapHls(H); }
      });
    } catch (e) { /* page defined Hls non-configurably: keep the stall watchdog only */ }
  }

  function nat(method, arg) {
    if (IS_FRAME) return null; // player frames never talk to native directly
    try {
      if (NATIVE && typeof NATIVE[method] === 'function') {
        return NATIVE[method](CFG.token || '', arg == null ? '' : (typeof arg === 'string' ? arg : JSON.stringify(arg)));
      }
    } catch (e) { /* bridge unavailable */ }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 1. Early patches (run before the site's scripts)                    */
  /* ------------------------------------------------------------------ */

  // Report "installed app" display mode → the site skips its "Install the app" popup.
  if (!IS_FRAME) try {
    var origMM = window.matchMedia.bind(window);
    window.matchMedia = function (q) {
      if (/display-mode\s*:\s*(standalone|fullscreen)/i.test(String(q))) {
        var m = origMM('all');
        try {
          Object.defineProperty(m, 'matches', { value: true });
          Object.defineProperty(m, 'media', { value: String(q) });
        } catch (e) { /* ignore */ }
        return m;
      }
      return origMM(q);
    };
  } catch (e) { /* ignore */ }

  // No service worker inside the app: it could serve cached HTML that bypasses the TV layer.
  if (!IS_FRAME) try {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.register = function () { return new Promise(function () {}); };
      if (navigator.serviceWorker.getRegistrations) {
        navigator.serviceWorker.getRegistrations().then(function (rs) {
          rs.forEach(function (r) { r.unregister(); });
        }).catch(function () {});
      }
    }
  } catch (e) { /* ignore */ }

  // Popups / pop-unders: never open new windows (native onCreateWindow blocks iframes too).
  var blockedPopups = 0;
  window.open = function (u) {
    blockedPopups++;
    nat('blocked', String(u || ''));
    return null;
  };

  // Remember every element that gets a click-ish handler, so we can navigate to
  // plain <div>s the site made clickable via addEventListener / el.onclick = ...
  var clickables = new Set();
  var CLICK_TYPES = { click: 1, mousedown: 1, mouseup: 1, pointerdown: 1, pointerup: 1, touchstart: 1, touchend: 1 };
  try {
    var origAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      if (CLICK_TYPES[type] === 1 && this && this.nodeType === 1 &&
          this !== document.documentElement && this !== document.body) {
        clickables.add(this);
      }
      return origAdd.call(this, type, fn, opts);
    };
    var dOnclick = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'onclick');
    if (dOnclick && dOnclick.set) {
      Object.defineProperty(HTMLElement.prototype, 'onclick', {
        configurable: true, enumerable: dOnclick.enumerable, get: dOnclick.get,
        set: function (v) { if (v) clickables.add(this); dOnclick.set.call(this, v); }
      });
    }
  } catch (e) { /* ignore */ }

  // Notify native about SPA route changes.
  // Ad scripts attach their boxes (fake age checks, fake alerts) to <html>, outside <body>, above everything.
  if (!IS_FRAME) new MutationObserver(function () {
    var kids = document.documentElement.children;
    for (var i = kids.length - 1; i >= 0; i--) {
      var k = kids[i];
      if (k === document.head || k === document.body || !k.style || k.classList.contains('tv-ui')) continue;
      if (+getComputedStyle(k).zIndex > 2000000000 && (k.shadowRoot || k.querySelector('iframe'))) k.remove();
    }
  }).observe(document.documentElement, { childList: true });

  // Keep the app's 1280 px layout. Some sites add their own viewport tag after loading, and a page the WebView
  // loaded by itself (after a redirect or bot check) never got the app's tag at all.
  if (!IS_FRAME && CFG.viewport) try {
    var pinViewport = function () {
      var all = document.querySelectorAll('meta[name="viewport"]');
      if (!all.length && document.head) {
        var m = document.createElement('meta');
        m.name = 'viewport'; m.content = CFG.viewport;
        document.head.appendChild(m);
      }
      for (var i = 0; i < all.length; i++) if (all[i].content !== CFG.viewport) all[i].content = CFG.viewport;
    };
    pinViewport();
    new MutationObserver(pinViewport).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content'] });
  } catch (e) { /* ignore */ }

  if (!IS_FRAME && SITE.spa) ['pushState', 'replaceState'].forEach(function (name) {
    var orig = history[name];
    history[name] = function () {
      var r = orig.apply(this, arguments);
      setTimeout(onRouteChange, 0);
      return r;
    };
  });
  if (!IS_FRAME && SITE.spa) window.addEventListener('popstate', function () { setTimeout(onRouteChange, 0); });

  /* ------------------------------------------------------------------ */
  /* 2. Helpers                                                          */
  /* ------------------------------------------------------------------ */

  // What counts as "something you can select with the remote".
  var SEL = (S.focusable || []).join(',');
  // Things the remote should skip (row arrows are replaced by focus scrolling, hover popups, hidden modals).
  var EXCLUDE = (S.exclude || []).join(',');
  var PREFERRED = S.preferred || [];
  var TEXT_TYPES = /^(text|search|email|url|tel|number|password)$/i;

  function isText(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') return TEXT_TYPES.test(el.type || 'text');
    return el.isContentEditable === true;
  }

  function visible(el, r) {
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom < -4000 || r.top > innerHeight + 8000) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
    }
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0;
  }

  // Element can never be seen by the user: fully outside a non-scrollable clipping ancestor,
  // or inside a fixed layer that is parked off-screen (closed modals / slide-out menus use transforms).
  function offViewport(r) { return r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth; }
  function clippedAway(el, r, cache) {
    if (getComputedStyle(el).position === 'fixed' && offViewport(r)) return true;
    for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      var info = cache.get(p);
      if (!info) {
        var cs = getComputedStyle(p);
        var ox = cs.overflowX, oy = cs.overflowY;
        info = {
          clipX: (ox === 'hidden' || ox === 'clip'),
          clipY: (oy === 'hidden' || oy === 'clip'),
          fixed: cs.position === 'fixed'
        };
        if (info.clipX || info.clipY) info.r = p.getBoundingClientRect();
        cache.set(p, info);
      }
      if (info.clipX && (r.right <= info.r.left + 2 || r.left >= info.r.right - 2)) return true;
      if (info.clipY && (r.bottom <= info.r.top + 2 || r.top >= info.r.bottom - 2)) return true;
      if (info.fixed) return offViewport(r);
    }
    return false;
  }

  function isScrollable(p, axis) {
    var cs = getComputedStyle(p);
    var o = axis === 'x' ? cs.overflowX : cs.overflowY;
    if (o !== 'auto' && o !== 'scroll') return false;
    return axis === 'x' ? p.scrollWidth > p.clientWidth + 2 : p.scrollHeight > p.clientHeight + 2;
  }
  // Scroller lookups walk ancestors with getComputedStyle: memoise them for the current key press.
  var pressId = 0;
  var hsMemo = new WeakMap(), vsMemo = new WeakMap();
  function memoScroller(memo, el, axis) {
    var m = memo.get(el);
    if (m && m.id === pressId) return m.v;
    var v = null;
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (isScrollable(p, axis)) { v = p; break; }
    }
    memo.set(el, { id: pressId, v: v });
    return v;
  }
  function hScroller(el) { return memoScroller(hsMemo, el, 'x'); }
  function vScroller(el) { return memoScroller(vsMemo, el, 'y'); }
  var fixedMemo = new WeakMap();
  function inFixed(el) {
    var m = fixedMemo.get(el);
    if (m && m.id === pressId) return m.v;
    var v = inFixedRaw(el);
    fixedMemo.set(el, { id: pressId, v: v });
    return v;
  }
  function inFixedRaw(el) {
    for (var p = el; p && p !== document.body; p = p.parentElement) {
      var pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') return p;
    }
    return null;
  }

  // The fixed overlay currently on top (modal, player, profile picker, search panel…), or null.
  // Memoised briefly: one key press asks several times, the answer can't change in between.
  // Cached until the page actually changes (see onMutations) or a timed re-check forces it.
  var tlCache = { valid: false, v: null };
  function invalidateLayer() { pressId++; }          // new key press: fresh scroller memos
  function forceLayer() { tlCache.valid = false; pressId++; } // after actions / animations
  function topLayer() {
    flushMutations();
    if (tlCache.valid && !layerDirty) return tlCache.v;
    layerDirty = false;
    DBG.layerRecalcs++;
    var v = topLayerRaw();
    tlCache = { valid: true, v: v };
    return v;
  }
  function topLayerRaw() {
    var pts = [[0.5, 0.5], [0.5, 0.3]];
    var vpArea = innerWidth * innerHeight;
    for (var i = 0; i < pts.length; i++) {
      var el = document.elementFromPoint(innerWidth * pts[i][0], innerHeight * pts[i][1]);
      var best = null;
      for (var n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        if (n.classList && n.classList.contains('tv-ui')) { best = null; break; }
        if (getComputedStyle(n).position === 'fixed') {
          var r = n.getBoundingClientRect();
          if (r.width * r.height > 0.35 * vpArea) best = n; // keep the outermost big fixed layer
        }
      }
      if (best) return best;
    }
    return null;
  }

  var headerCache = { t: 0, v: 0 };
  function headerBottom() {
    var now = Date.now();
    if (now - headerCache.t < 800) return headerCache.v;
    var v = 0;
    var el = document.elementFromPoint(innerWidth / 2, 3);
    var f = el && inFixed(el);
    if (f) {
      var r = f.getBoundingClientRect();
      if (r.height < innerHeight * 0.3 && r.top <= 2) v = r.bottom;
    }
    headerCache = { t: now, v: v };
    return v;
  }

  /* ------------------------------------------------------------------ */
  /* 3. Candidate gathering                                              */
  /* ------------------------------------------------------------------ */

  // DOM change tracking:
  //  domDirty   → the querySelectorAll(SEL) result must be refreshed
  //  layerDirty → the "which overlay is on top" answer must be recomputed
  // Our own focus-ring / class changes are ignored so navigating never invalidates anything.
  var selCache = { root: null, list: [] }, domDirty = true, layerDirty = true;
  var DBG = { reasons: {}, layerRecalcs: 0 };
  var SEL_ATTRS = { onclick: 1, tabindex: 1, role: 1, href: 1, disabled: 1 };
  function onMutations(recs) {
    for (var i = 0; i < recs.length; i++) {
      var m = recs[i], t = m.target;
      if (m.type === 'childList') {
        var own = true;
        for (var j = 0; j < m.addedNodes.length && own; j++) own = !!(m.addedNodes[j].classList && m.addedNodes[j].classList.contains('tv-ui'));
        for (var k = 0; k < m.removedNodes.length && own; k++) own = !!(m.removedNodes[k].classList && m.removedNodes[k].classList.contains('tv-ui'));
        if (own && (m.addedNodes.length || m.removedNodes.length)) continue;
        if (!layerDirty) DBG.reasons['childList ' + (t.id || t.className || t.tagName)] = (DBG.reasons['childList ' + (t.id || t.className || t.tagName)] || 0) + 1;
        domDirty = layerDirty = true;
        continue;
      }
      if (t.classList && t.classList.contains('tv-ui')) continue;
      if (SEL_ATTRS[m.attributeName]) domDirty = true;
      if (m.attributeName === 'class') {
        var a = (m.oldValue || '').replace(/\btvf(-in)?\b/g, '').trim(), b = String(t.className || '').replace(/\btvf(-in)?\b/g, '').trim();
        if (a === b) continue; // only our focus classes changed
      }
      if (!layerDirty) DBG.reasons[m.attributeName + ' ' + (t.id || (typeof t.className === 'string' ? t.className.split(' ')[0] : '') || t.tagName)] = (DBG.reasons[m.attributeName + ' ' + (t.id || (typeof t.className === 'string' ? t.className.split(' ')[0] : '') || t.tagName)] || 0) + 1;
      layerDirty = true;
    }
  }
  var mutObs = null;
  try {
    mutObs = new MutationObserver(onMutations);
    mutObs.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeOldValue: true,
      attributeFilter: ['onclick', 'tabindex', 'role', 'href', 'disabled', 'class', 'style', 'hidden', 'open']
    });
  } catch (e) { /* ignore */ }
  function flushMutations() { if (mutObs) onMutations(mutObs.takeRecords()); }

  // Something else is drawn on top of the element's centre (a dialog / menu opened over it).
  function occluded(el, r) {
    if (offViewport(r)) return false; // can't hit-test off-screen items; they're reached by scrolling
    var x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
    var y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
    var hit = document.elementFromPoint(x, y);
    return !!(hit && hit !== el && !el.contains(hit) && !hit.contains(el));
  }

  // near = {r, dir}: only look at candidates that could be the answer for this key press.
  function gather(scope, near) {
    var root = scope || document.body;
    if (!root) return [];
    var set = new Set();
    flushMutations();
    var q = selCache.root === root && !domDirty ? selCache.list : (selCache = { root: root, list: root.querySelectorAll(SEL) }).list;
    domDirty = false;
    for (var i = 0; i < q.length; i++) set.add(q[i]);
    clickables.forEach(function (el) {
      if (!el.isConnected) { clickables.delete(el); return; }
      if (!scope || scope.contains(el)) set.add(el);
    });

    var maxArea = innerWidth * innerHeight * 0.5;
    var clipCache = new Map();
    var items = [];
    var band = near ? near.r : null, vh = innerHeight;
    set.forEach(function (el) {
      if (el.nodeType !== 1 || el.tagName === 'IFRAME' || el.tagName === 'BODY') return;
      var r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      if (band) {
        if (near.dir === 'left' || near.dir === 'right') {
          if (r.bottom < band.top - band.height || r.top > band.bottom + band.height) return;
        } else if (r.bottom < band.top - 1.6 * vh || r.top > band.bottom + 1.6 * vh) return;
      }
      try { if (el.matches(EXCLUDE)) return; } catch (e) { return; }
      if (!visible(el, r)) return;
      if (r.width * r.height > maxArea && !isText(el) && el.tagName !== 'SELECT') return;
      if (clippedAway(el, r, clipCache)) return;
      // Players don't scroll: off-screen items are hidden menus parked outside the frame.
      if (IS_FRAME && (offViewport(r) || occluded(el, r))) return;
      items.push({ el: el, r: r });
    });

    // Prefer the innermost element: drop wrappers that contain other candidates.
    var byEl = new Map();
    items.forEach(function (it) { byEl.set(it.el, it); });
    items.forEach(function (it) {
      var area = it.r.width * it.r.height;
      for (var p = it.el.parentElement, d = 0; p && d < 14; p = p.parentElement, d++) {
        var a = byEl.get(p);
        if (a) { a.kids = (a.kids || 0) + 1; a.kidArea = Math.max(a.kidArea || 0, area); }
      }
    });
    return items.filter(function (it) {
      if (!it.kids) return true;
      if (it.kids >= 2) return false;
      return it.kidArea < 0.5 * it.r.width * it.r.height;
    });
  }

  /* ------------------------------------------------------------------ */
  /* 4. Direction picking                                                */
  /* ------------------------------------------------------------------ */

  var rowMemory = new WeakMap(); // row scroller → last focused element inside it

  function pick(cur, cr, dir, items) {
    var horiz = dir === 'left' || dir === 'right';
    var ccx = cr.left + cr.width / 2, ccy = cr.top + cr.height / 2;
    var best = null, bestS = Infinity, bestLoose = null, bestLooseS = Infinity;
    for (var i = 0; i < items.length; i++) {
      var it = items[i], r = it.r, el = it.el;
      if (el === cur || el.contains(cur) || cur.contains(el)) continue;
      var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      var primary, overlap, orthC;
      if (horiz) {
        if (dir === 'right') { if (!(cx > ccx + 2 && r.right > cr.right - 1)) continue; primary = Math.max(0, r.left - cr.right); }
        else { if (!(cx < ccx - 2 && r.left < cr.left + 1)) continue; primary = Math.max(0, cr.left - r.right); }
        overlap = Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top);
        orthC = Math.abs(cy - ccy);
        if (overlap > Math.min(r.height, cr.height) * 0.25) {
          var s = primary + orthC * 0.4;
          if (s < bestS) { bestS = s; best = it; }
        } else {
          var gap = Math.max(0, -overlap);
          var sl = primary + gap * 3 + orthC * 0.5;
          if (gap < cr.height && sl < bestLooseS) { bestLooseS = sl; bestLoose = it; }
        }
      } else {
        if (dir === 'down') { if (!(cy > ccy + 2 && r.bottom > cr.bottom - 1)) continue; primary = Math.max(0, r.top - cr.bottom); }
        else { if (!(cy < ccy - 2 && r.top < cr.top + 1)) continue; primary = Math.max(0, cr.top - r.bottom); }
        overlap = Math.min(r.right, cr.right) - Math.max(r.left, cr.left);
        orthC = Math.abs(cx - ccx);
        var gapX = overlap > 0 ? 0 : -overlap;
        var sv = primary * 1.0 + gapX * 1.5 + orthC * 0.35;
        if (sv < bestS) { bestS = sv; best = it; }
      }
    }
    if (!best) best = bestLoose;
    if (!best) return null;

    // Entering a different row vertically → restore the item last focused in that row (if still on screen).
    if (!horiz) {
      var row = hScroller(best.el);
      if (row && row !== hScroller(cur)) {
        var mem = rowMemory.get(row);
        if (mem && mem !== best.el && mem.isConnected) {
          for (var j = 0; j < items.length; j++) {
            if (items[j].el === mem) {
              var mr = items[j].r;
              if (mr.right > 0 && mr.left < innerWidth) return items[j];
              break;
            }
          }
        }
      }
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* 5. Focus, scrolling, activation                                     */
  /* ------------------------------------------------------------------ */

  var cur = null;
  var cursorMode = false;
  var baseFocus = null;      // last focus on the page itself (restored when an overlay closes)
  var userMoved = false;     // user pressed a direction since the last action
  var scopeAtAction = null;  // overlay that was on top when the last action happened

  // One ring element drawn above everything: never clipped by rows, never covered by images,
  // and it glides between items like a native TV UI.
  var ring = null, ringUntil = 0, ringRaf = 0;
  function ringEl() {
    if (ring && ring.isConnected) return ring;
    ring = document.createElement('div');
    ring.className = 'tv-ui tv-ring';
    document.documentElement.appendChild(ring);
    return ring;
  }
  // The ring is moved ONCE per focus change, straight to where the item will be after the scroll
  // that reveal() starts (it knows the exact scroll deltas). The CSS transition glides it there on
  // the compositor — no per-frame JavaScript, no forced layouts while scrolling.
  var radiusMemo = new WeakMap();
  var ringLast = '', ringFix = 0, ownScrollUntil = 0;
  function placeRing(rect) {
    var rg = ringEl();
    var hide = !cur || cursorMode || picker || kbd || !cur.isConnected || playerWas;
    var r = hide ? null : (rect || cur.getBoundingClientRect());
    if (!r || r.width < 2 || offViewport(r)) {
      if (ringLast !== 'hidden') { rg.style.opacity = '0'; ringLast = 'hidden'; }
      return;
    }
    var pad = 4;
    var rad = radiusMemo.get(cur);
    if (rad == null) { rad = parseFloat(getComputedStyle(cur).borderTopLeftRadius) || 4; radiusMemo.set(cur, rad); }
    var w = Math.round(r.width + pad * 2), h = Math.round(r.height + pad * 2);
    var x = Math.round(r.left - pad), y = Math.round(r.top - pad);
    var key = w + ',' + h + ',' + x + ',' + y + ',' + rad;
    if (key === ringLast) return; // nothing changed → no style write, no layout work
    ringLast = key;
    rg.style.width = w + 'px';
    rg.style.height = h + 'px';
    rg.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    rg.style.borderRadius = Math.min(rad + pad, 40) + 'px';
    rg.style.opacity = '1';
  }
  // Re-check once after scrolling settles (cheap single read), instead of tracking every frame.
  function trackRing(ms) {
    placeRing();
    clearTimeout(ringFix);
    ringFix = setTimeout(function () { placeRing(); }, Math.max(120, ms));
  }
  var scrollRaf = 0;
  document.addEventListener('scroll', function () {
    // Scrolls we started are already accounted for; others (site auto-scroll, pointer wheel) get one
    // coalesced update per frame at most.
    if (!cur || Date.now() < ownScrollUntil || scrollRaf) return;
    scrollRaf = requestAnimationFrame(function () { scrollRaf = 0; placeRing(); });
  }, { capture: true, passive: true });
  window.addEventListener('resize', function () { trackRing(200); });

  function hoverTarget(el) {
    // Hover-driven menus live in the header; cards also have hover previews which we deliberately skip.
    return !!(el && el.closest && el.closest('header, nav, .header, #header, .navbar, .profile-trigger, .dropdown'));
  }
  function fireMouse(el, type) {
    try {
      var r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter' && type !== 'mouseleave', cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    } catch (e) { /* ignore */ }
  }

  function setFocus(el, fast) {
    if (cur === el) { if (el) { reveal(el, fast); trackRing(fast ? 160 : 520); } return; }
    if (cur) {
      cur.classList.remove('tvf', 'tvf-in');
      if (hoverTarget(cur)) { fireMouse(cur, 'mouseout'); fireMouse(cur, 'mouseleave'); }
    }
    var ae = document.activeElement;
    if (ae && ae !== el && isText(ae)) ae.blur();
    cur = el;
    if (!el) { placeRing(); return; }
    el.classList.add('tvf');
    if (hScroller(el) || el.closest('[style*="overflow"]')) el.classList.add('tvf-in');
    if (hoverTarget(el)) { fireMouse(el, 'mouseover'); fireMouse(el, 'mouseenter'); }
    var row = hScroller(el);
    if (row) rowMemory.set(row, el);
    if (!topLayer()) baseFocus = el;
    var d = reveal(el, fast);
    // Predicted final position = current position minus the scroll we just started.
    var r0 = el.getBoundingClientRect();
    placeRing({ left: r0.left - d.dx, top: r0.top - d.dy, width: r0.width, height: r0.height,
                right: r0.right - d.dx, bottom: r0.bottom - d.dy });
    clearTimeout(ringFix);
    ringFix = setTimeout(function () { placeRing(); }, fast ? 160 : 520);
    pushStateSoon();
  }

  // Scrolls the item into a comfortable position. Returns the scroll deltas actually applied
  // (clamped to what the scrollers can do) so the focus ring can go straight to the final spot.
  function reveal(el, fast) {
    var behavior = fast ? 'auto' : 'smooth';
    var r = el.getBoundingClientRect();
    var out = { dx: 0, dy: 0 };

    var hs = hScroller(el);
    if (hs) {
      var s = hs.getBoundingClientRect();
      var pad = Math.min(140, s.width * 0.08);
      var dx = 0;
      if (r.left < s.left + pad) dx = r.left - (s.left + pad);
      else if (r.right > s.right - pad) dx = r.right - (s.right - pad);
      if (dx) {
        var maxL = hs.scrollWidth - hs.clientWidth;
        var nl = Math.max(0, Math.min(maxL, hs.scrollLeft + dx));
        out.dx = nl - hs.scrollLeft;
        if (out.dx) { ownScrollUntil = Date.now() + 700; hs.scrollTo({ left: nl, behavior: behavior }); }
      }
    }

    var fixedHost = inFixed(el);
    var vs = vScroller(el);
    if (fixedHost && !vs) return out; // header / fixed toolbars never need vertical scrolling

    var top, bottom;
    if (vs) {
      var v = vs.getBoundingClientRect();
      top = Math.max(v.top, 0); bottom = Math.min(v.bottom, innerHeight);
    } else {
      top = headerBottom(); bottom = innerHeight;
    }
    var margin = 36, h = bottom - top, dy = 0;
    if (r.top < top + margin || r.bottom > bottom - margin) {
      if (r.height < h - 2 * margin) dy = r.top - (top + Math.min(h * 0.28, (h - r.height) / 2));
      else dy = r.top - (top + margin);
    }
    if (!dy) return out;
    ownScrollUntil = Date.now() + 700;
    if (vs) {
      var nt = Math.max(0, Math.min(vs.scrollHeight - vs.clientHeight, vs.scrollTop + dy));
      out.dy = nt - vs.scrollTop;
      vs.scrollTo({ top: nt, behavior: behavior });
      return out;
    }
    var target = window.scrollY + dy;
    // Near the top of the page: show the whole hero instead of a sliver.
    if (target < innerHeight * 0.55 && (window.scrollY + r.bottom) < innerHeight - margin) target = 0;
    var se = document.scrollingElement || document.documentElement;
    target = Math.max(0, Math.min(se.scrollHeight - innerHeight, target));
    out.dy = target - window.scrollY;
    window.scrollTo({ top: target, behavior: behavior });
    return out;
  }

  function inScope(el, scope) {
    if (!scope) {
      // No overlay on top: element must not live inside some *other* fixed overlay that is hidden behind nothing
      return true;
    }
    return scope.contains(el);
  }

  function valid(el, scope) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (!visible(el, r)) return false;
    if (clippedAway(el, r, new Map())) return false;
    if (IS_FRAME && occluded(el, r)) return false;
    return inScope(el, scope);
  }

  function initFocus(scope, fast) {
    var root = scope || document;
    for (var i = 0; i < PREFERRED.length; i++) {
      var p = root.querySelector(PREFERRED[i]);
      if (p && valid(p, scope)) {
        var rp = p.getBoundingClientRect();
        if (rp.bottom > 0 && rp.top < innerHeight) { setFocus(p, fast); return true; }
      }
    }
    var items = gather(scope);
    if (!items.length) return false;
    var hb = scope ? 0 : headerBottom();
    var best = null, bestS = Infinity;
    items.forEach(function (it) {
      var r = it.r;
      var onScreen = r.bottom > hb && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      var s = (onScreen ? 0 : 1e6) + Math.max(0, r.top - hb) * 2 + Math.max(0, r.left);
      if (!scope && r.top < hb) s += 5e5; // header items only if nothing else
      if (s < bestS) { bestS = s; best = it; }
    });
    if (best) { setFocus(best.el, fast); return true; }
    return false;
  }

  function fireClick(el) {
    var r = el.getBoundingClientRect();
    var o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (e) { /* old engines */ }
    el.dispatchEvent(new MouseEvent('mousedown', o));
    o.buttons = 0;
    try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (e) { /* old engines */ }
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.dispatchEvent(new MouseEvent('click', o));
  }

  function preferredIn(scope) {
    var root = scope || document;
    for (var i = 0; i < PREFERRED.length; i++) {
      var p = root.querySelector(PREFERRED[i]);
      if (p && valid(p, scope)) return p;
    }
    return null;
  }

  var settleTimers = [];
  var pathAtAction = '', pageChangeForced = false;
  function settleFocus(opts) {
    // After an action the page changes (modal opens/closes, lists re-render): keep focus sensible.
    scopeAtAction = topLayer();
    userMoved = false;
    pathAtAction = location.pathname;
    pageChangeForced = !!(opts && opts.page);
    settleTimers.forEach(clearTimeout);
    settleTimers = [150, 400, 900, 1800, 3500].map(function (ms) {
      return setTimeout(function () {
        if (cursorMode || picker) return;
        if (IS_FRAME && !FR.nav) return;
        forceLayer();
        if (!IS_FRAME && isPlayer()) { pushState(); return; }
        var scope = topLayer();
        if (!userMoved && scope && scope !== scopeAtAction) {
          var pr = preferredIn(scope);           // e.g. the modal's Play button once it has rendered
          if (pr && pr !== cur) setFocus(pr, true);
        } else if (!userMoved && !scope && scopeAtAction && baseFocus && baseFocus !== cur && valid(baseFocus, null)) {
          setFocus(baseFocus, true);             // overlay closed → back to the card that opened it
        } else if (!userMoved && !scope && !scopeAtAction && (pageChangeForced || location.pathname !== pathAtAction)) {
          var pp = preferredIn(null);            // new page (search results, Movies…) → its main item
          if (pp && pp !== cur) {
            var rr = pp.getBoundingClientRect();
            if (rr.bottom > 0 && rr.top < innerHeight) setFocus(pp, true);
          }
        }
        if (!valid(cur, scope)) initFocus(scope, true);
        trackRing(200);
        pushState();
      }, ms);
    });
  }

  function activate() {
    lastKeyAt = Date.now();
    forceLayer();
    if (picker) { picker.choose(); return; }
    if (kbd) { kbdPress(); return; }
    var scope = topLayer();
    if (!valid(cur, scope)) { initFocus(scope); return; }
    var el = cur;
    if (isText(el)) { openKeyboard(el); return; }
    if (el.tagName === 'SELECT') { openPicker(el); return; }
    rememberProfile(el);
    fireClick(el);
    settleFocus();
  }

  var lastKeyAt = 0;
  function move(dir, fast) {
    lastKeyAt = Date.now();
    if (picker) { picker.move(dir); return; }
    if (kbd) { kbdMove(dir); return; }
    invalidateLayer();
    var scope = topLayer();
    if (!valid(cur, scope)) { initFocus(scope, fast); return; }

    // Let ←/→ move the caret inside a text box that is being edited.
    if (document.activeElement === cur && isText(cur) && (dir === 'left' || dir === 'right')) {
      try {
        var pos = cur.selectionStart, len = (cur.value || '').length;
        if (dir === 'left' && pos > 0) { cur.setSelectionRange(pos - 1, pos - 1); return; }
        if (dir === 'right' && pos < len) { cur.setSelectionRange(pos + 1, pos + 1); return; }
      } catch (e) { /* not a caret input */ }
    }

    userMoved = true;
    var cr0 = cur.getBoundingClientRect();
    var items = gather(scope, { r: cr0, dir: dir });
    var best = pick(cur, cr0, dir, items);
    if (best) { setFocus(best.el, fast); return; }

    // Nothing in that direction: scroll so lazily-rendered content can appear, then retry once.
    if (dir === 'up' || dir === 'down') {
      var vs = vScroller(cur);
      var amount = (dir === 'down' ? 1 : -1) * innerHeight * 0.45;
      if (vs) vs.scrollBy({ top: amount, behavior: 'smooth' });
      else if (dir === 'up' && window.scrollY > 0 && !inFixed(cur)) window.scrollTo({ top: 0, behavior: 'smooth' });
      else window.scrollBy({ top: amount, behavior: 'smooth' });
      setTimeout(function () {
        var it2 = pick(cur, cur.getBoundingClientRect(), dir, gather(topLayer()));
        if (it2) setFocus(it2.el, true);
      }, 450);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 6. Custom <select> picker (TV friendly)                              */
  /* ------------------------------------------------------------------ */

  var picker = null;
  function openPicker(sel) {
    closePicker();
    var box = document.createElement('div');
    box.className = 'tv-ui tv-picker';
    var list = document.createElement('div');
    list.className = 'tv-picker-list';
    box.appendChild(list);
    var opts = Array.prototype.slice.call(sel.options).filter(function (o) { return !o.disabled; });
    var idx = Math.max(0, opts.indexOf(sel.options[sel.selectedIndex]));
    var rows = opts.map(function (o) {
      var d = document.createElement('div');
      d.className = 'tv-picker-item';
      d.textContent = o.textContent;
      list.appendChild(d);
      return d;
    });
    document.body.appendChild(box);
    function paint() {
      rows.forEach(function (r, i) { r.classList.toggle('on', i === idx); });
      if (rows[idx]) rows[idx].scrollIntoView({ block: 'nearest' });
    }
    picker = {
      move: function (dir) {
        if (dir === 'up') idx = Math.max(0, idx - 1);
        else if (dir === 'down') idx = Math.min(rows.length - 1, idx + 1);
        paint();
      },
      choose: function () {
        var o = opts[idx];
        closePicker();
        if (o && sel.value !== o.value) {
          sel.value = o.value;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        settleFocus();
      },
      el: box
    };
    paint();
    placeRing();
    pushState();
  }
  function closePicker() {
    if (picker && picker.el.parentNode) picker.el.parentNode.removeChild(picker.el);
    picker = null;
    placeRing();
  }

  /* ------------------------------------------------------------------ */
  /* 6b. On-screen TV keyboard                                           */
  /* ------------------------------------------------------------------ */
  // Netflix-style keyboard drawn by the app: works on every box (no dependency on the system IME),
  // types straight into the site's search box so live results appear while typing.
  var kbd = null;
  var KB_ROWS = [
    '1234567890'.split(''),
    'qwertyuiop'.split(''),
    'asdfghjkl'.split('').concat([['back', '\u232B', 1]]),
    'zxcvbnm'.split('').concat(['-', "'", '.']),
    [['space', 'Space', 3], ['clear', 'Clear', 2], ['sys', 'TV keyboard / voice', 3], ['done', 'Search', 2]]
  ];
  function setInputValue(el, v) {
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    try { el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true })); } catch (e) { /* ignore */ }
  }
  function openKeyboard(input) {
    closeKeyboard(true);
    var box = document.createElement('div');
    box.className = 'tv-ui tv-kbd';
    var text = document.createElement('div');
    text.className = 'tv-kbd-text';
    var grid = document.createElement('div');
    grid.className = 'tv-kbd-grid';
    var keys = [];
    KB_ROWS.forEach(function (row) {
      var r = document.createElement('div');
      r.className = 'tv-kbd-row';
      row.forEach(function (k) {
        var b = document.createElement('div');
        b.className = 'tv-kbd-key';
        if (Array.isArray(k)) { b.dataset.k = k[0]; b.textContent = k[1]; b.style.flex = String(k[2]); b.classList.add('wide'); }
        else { b.dataset.k = k; b.textContent = k; }
        if (b.dataset.k === 'done') b.classList.add('done');
        r.appendChild(b);
        keys.push(b);
      });
      grid.appendChild(r);
    });
    var hint = document.createElement('div');
    hint.className = 'tv-kbd-hint';
    hint.textContent = 'OK types  \u2022  Back closes  \u2022  or type from the phone remote';
    box.appendChild(text);
    box.appendChild(grid);
    box.appendChild(hint);
    document.documentElement.appendChild(box);
    kbd = { input: input, box: box, text: text, keys: keys, cur: keys[10], value: String(input.value || '') };
    try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    paintKeyboard();
    placeRing();
    pushState();
  }
  function paintKeyboard() {
    if (!kbd) return;
    kbd.keys.forEach(function (k) { k.classList.toggle('on', k === kbd.cur); });
    kbd.text.textContent = kbd.value;
    kbd.text.classList.toggle('empty', !kbd.value);
  }
  function kbdMove(dir) {
    var items = kbd.keys.map(function (k) { return { el: k, r: k.getBoundingClientRect() }; });
    var best = pick(kbd.cur, kbd.cur.getBoundingClientRect(), dir, items);
    if (best) { kbd.cur = best.el; paintKeyboard(); }
  }
  function kbdPress() {
    var k = kbd.cur.dataset.k, v = kbd.value;
    if (k === 'done') { kbdSubmit(); return; }
    if (k === 'sys') { systemKeyboard(kbd.input); return; }
    if (k === 'back') v = v.slice(0, -1);
    else if (k === 'clear') v = '';
    else if (k === 'space') v = v + ' ';
    else v = v + k;
    kbd.value = v;
    setInputValue(kbd.input, v);
    paintKeyboard();
  }
  function kbdSubmit() {
    var input = kbd.input, v = kbd.value.trim();
    closeKeyboard(false);
    if (!v) return;
    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    });
    // The site searches live; make sure we end on its results page either way.
    setTimeout(function () { if (location.pathname !== R.search || (new URLSearchParams(location.search).get('q') || '') === '') search(v); else settleFocus({ page: true }); }, 450);
  }
  function closeKeyboard(silent) {
    if (!kbd) return;
    var input = kbd.input;
    if (kbd.box.parentNode) kbd.box.parentNode.removeChild(kbd.box);
    kbd = null;
    try { input.blur(); } catch (e) { /* ignore */ }
    if (!silent) { placeRing(); settleFocus({ page: true }); pushState(); }
  }
  // "TV keyboard / voice": hand over to the system keyboard with a real tap on the box.
  function systemKeyboard(input) {
    closeKeyboard(true);
    var r = input.getBoundingClientRect();
    nat('imeTap', { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2, vw: innerWidth });
    placeRing();
    pushState();
  }
  // The site focuses its search box itself after the search icon is pressed: open the keyboard then.
  var suppressKbd = false;
  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (suppressKbd || kbd || cursorMode || !isText(t) || (t.closest && t.closest('.tv-ui'))) return;
    if (Date.now() - lastKeyAt < 1500) setTimeout(function () { if (!kbd && document.activeElement === t) openKeyboard(t); }, 0);
  }, true);

  /* ------------------------------------------------------------------ */
  /* 7. Back, player, profile                                            */
  /* ------------------------------------------------------------------ */

  var CLOSERS = S.closers;

  function playerFrame() {
    var frames = document.querySelectorAll('iframe');
    var vp = innerWidth * innerHeight;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (f.id === 'youtubePlayer' || /youtube\.com|youtube-nocookie\.com/.test(f.src || '')) continue;
      var r = f.getBoundingClientRect();
      if (r.width * r.height > 0.45 * vp && visible(f, r)) return f;
    }
    return null;
  }
  // Some sites play in the page itself, not in an iframe: a film-length <video> filling the screen. The length
  // test keeps short, looping home-page trailers from switching the remote into player mode.
  function pageVideo() {
    if (IS_FRAME || playerFrame()) return null;
    var v = mainVideo();
    if (!v || v.loop || !(v.duration > 600)) return null;
    var r = v.getBoundingClientRect();
    return r.width * r.height > 0.35 * innerWidth * innerHeight ? v : null; // a theater layout is ~45%
  }
  function isPlayer() { return !!(playerFrame() || pageVideo()); }

  function back() {
    lastKeyAt = Date.now();
    forceLayer();
    if (picker) { closePicker(); return 'handled'; }
    if (kbd) { closeKeyboard(false); return 'handled'; }
    var ae = document.activeElement;
    if (ae && isText(ae)) { ae.blur(); pushState(); return 'handled'; }
    if (cur && hoverTarget(cur)) { fireMouse(cur, 'mouseout'); fireMouse(cur, 'mouseleave'); }

    if (pageVideo()) { if (!frameBack()) closePlayer(); return 'handled'; } // menu first, then the player
    if (isPlayer()) {
      hideUnderPlayer(false);
      var pf = playerFrame();
      if (pf && helperWindows.has(pf.contentWindow)) {
        // Ask the player first: an open menu (server / audio / subtitles) closes before the player does.
        var id = ++backSeq, done = false;
        var finish = function (handled) { if (done) return; done = true; delete backWaiters[id]; if (!handled) closePlayer(); };
        backWaiters[id] = finish;
        try { pf.contentWindow.postMessage({ __tvback: id }, '*'); } catch (e) { finish(false); }
        setTimeout(function () { finish(false); }, 450);
      } else {
        closePlayer();
      }
      return 'handled';
    }
    var scope = topLayer();
    if (scope && !isProfileScreen(scope)) {
      var closers = scope.querySelectorAll(CLOSERS);
      for (var i = 0; i < closers.length; i++) {
        if (valid(closers[i], scope)) { fireClick(closers[i]); settleFocus(); return 'handled'; }
      }
      if (new RegExp('[?&](' + PLAY.param + ')=').test(location.search)) { history.back(); settleFocus(); return 'handled'; }
      if (typeof window.closeModal === 'function') { try { window.closeModal(); settleFocus(); return 'handled'; } catch (e) { /* fallthrough */ } }
    }
    if (window.scrollY > innerHeight * 0.5 && isHome()) {
      // Netflix behaviour: Back from deep in the page first jumps to the top.
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(function () { initFocus(null, true); }, 350);
      return 'handled';
    }
    return 'unhandled';
  }

  function closePlayer() {
    var pc = document.querySelector(S.player_close);
    if (pc && valid(pc, null)) fireClick(pc); else history.back();
    settleFocus();
  }

  // Player iframes running this script announce themselves; keys are then sent to them by message.
  var helperWindows = new WeakSet();
  var backWaiters = {}, backSeq = 0;
  if (!IS_FRAME) {
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.__tvhello && e.source) {
        helperWindows.add(e.source);
        setTimeout(pushState, 0);
        var pfh = playerFrame();
        if (reloadState.resumeT != null && pfh && e.source === pfh.contentWindow) {
          e.source.postMessage({ __tvcmd: { action: 'resumeAt', to: reloadState.resumeT } }, '*');
          reloadState.resumeT = null;
        }
      }
      else if (d.__tvbackr && backWaiters[d.__tvbackr]) backWaiters[d.__tvbackr](!!d.handled);
      else if (d.__tvinfo) { var pf0 = playerFrame(); if (pf0 && e.source === pf0.contentWindow) nat('player', d.__tvinfo); }
      else if (d.__tvreply) nat('playerReply', d.__tvreply);
      else if (d.__tvreload) { var pf1 = playerFrame(); if (pf1 && e.source === pf1.contentWindow) reloadPlayer(pf1, +d.__tvreload.t || 0); }
    });
    // Tell the app when an in-page video starts or goes away, and report its position to the phone.
    ['durationchange', 'emptied', 'playing'].forEach(function (t) { document.addEventListener(t, function () { pushStateSoon(); }, true); });
    setInterval(function () { fillScreen(); if (pageVideo()) nat('player', playerInfo()); }, 1000);
    // A windowed in-page player (video beside a sidebar) is stretched over the whole TV screen.
    var filled = null;
    var fillScreen = function () {
      var v = pageVideo();
      if (!v) { if (filled) { filled.removeAttribute('data-tv-fill'); filled = null; } return; }
      if (filled && filled.contains(v)) { filled.setAttribute('data-tv-fill', ''); return; }
      var r = v.getBoundingClientRect();
      if (r.width * r.height > 0.9 * innerWidth * innerHeight) return;
      var box = v; // the player = the video plus every wrapper of the same size (its controls live there)
      while (box.parentElement && box.parentElement !== document.body) {
        var q = box.parentElement.getBoundingClientRect();
        if (Math.abs(q.width - r.width) > 4 || Math.abs(q.height - r.height) > 4) break;
        box = box.parentElement;
      }
      filled = box;
      box.setAttribute('data-tv-fill', '');
    };
  }
  // Stalled stream that the player could not recover by itself: reload the player and resume.
  var reloadState = { at: 0, count: 0, resumeT: null };
  function reloadPlayer(pf, t) {
    var now = Date.now();
    if (now - reloadState.at > 5 * 60 * 1000) reloadState.count = 0;
    if (reloadState.count >= 2) return; // a stream that keeps dying: don't loop
    reloadState.count++;
    reloadState.at = now;
    reloadState.resumeT = t;
    var src = pf.src;
    pf.src = 'about:blank';
    setTimeout(function () { pf.src = src; }, 60);
  }

  // Phone-remote player commands: {id, action: info|toggle|play|pause|seek|seekTo|mute|options|select|action, ...}
  function playerCmd(o) {
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return 'bad'; } }
    var t0 = Date.now();
    (function attempt() {
      var pf = playerFrame();
      if (pageVideo()) {
        runCmd(o).then(function (r) { nat('playerReply', r); }, function (err) { nat('playerReply', { id: o.id, ok: false, error: String(err) }); });
        return;
      }
      if (pf && helperWindows.has(pf.contentWindow)) {
        try { pf.contentWindow.postMessage({ __tvcmd: o }, '*'); } catch (e) { nat('playerReply', { id: o.id, ok: false, error: 'player unreachable' }); }
        return;
      }
      if (Date.now() - t0 < 4000) { setTimeout(attempt, 200); return; } // player still loading / connecting
      nat('playerReply', { id: o.id, ok: false, error: pf ? 'This player can\'t be controlled from the phone' : 'Nothing is playing on the TV' });
    })();
    return 'ok';
  }

  function playerKey(k) {
    var pf = playerFrame();
    if (!pf && pageVideo()) { frameKey(String(k)); return 'ok'; }
    if (!pf) return 'noplayer';
    if (!helperWindows.has(pf.contentWindow)) return 'nohelper';
    try { pf.contentWindow.postMessage({ __tvk: String(k) }, '*'); } catch (e) { return 'nohelper'; }
    return 'ok';
  }

  function isHome() {
    var p = location.pathname.replace(/\/+$/, '').toLowerCase();
    return (p === '' || p === R.home || p === R.browse) && !new RegExp('[?&](' + PLAY.param + ')=').test(location.search);
  }

  function isProfileScreen(scope) {
    return !!(scope && scope.querySelector && scope.querySelector(S.profile));
  }

  var PROFILE_KEY = '__tv_profile';
  function rememberProfile(el) {
    var b = el.closest && el.closest(S.profile);
    if (!b || b.classList.contains('add-profile')) return;
    var m = /user-(one|two|three|kids)/.exec(b.className);
    if (m) { try { localStorage.setItem(PROFILE_KEY, m[0]); } catch (e) { /* storage off */ } }
  }
  document.addEventListener('click', function (e) { if (e.isTrusted && e.target) rememberProfile(e.target); }, true);

  function profileVisible() {
    var b = document.querySelector(S.profile + '.user-one');
    return !!(b && valid(b, null));
  }
  function ensureProfile() {
    if (!profileVisible()) return false;
    var saved = null;
    try { saved = localStorage.getItem(PROFILE_KEY); } catch (e) { /* storage off */ }
    var b = document.querySelector(S.profile + '.' + (saved || 'user-one'));
    if (b) { fireClick(b); return true; }
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* 8. Phone-remote actions                                             */
  /* ------------------------------------------------------------------ */

  function waitFor(test, timeout, cb) {
    var t0 = Date.now();
    (function poll() {
      var v = null;
      try { v = test(); } catch (e) { v = null; }
      if (v) return cb(v);
      if (Date.now() - t0 > timeout) return cb(null);
      setTimeout(poll, 150);
    })();
  }

  // openModal() synchronously sets the title to "Loading..." first, so a real title means loaded.
  function modalLoaded() {
    var t = document.getElementById(S.modal_title);
    if (!t) return false;
    var txt = (t.textContent || '').trim();
    if (!txt || /^loading/i.test(txt)) return false;
    return txt;
  }

  function open(o) {
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return 'bad'; } }
    var type = o.type === 'tv' ? 'tv' : 'movie';
    var id = parseInt(o.id, 10);
    if (!id) return 'bad';
    closePicker();
    var wasProfile = ensureProfile();
    setTimeout(function () {
      if (typeof window.openModal !== 'function') {
        // entry is either one page taking ?movie=ID / ?tv=ID, or a path per type such as /movie/{id}
        location.href = typeof PLAY.entry === 'string' ? PLAY.entry + '?' + type + '=' + id : PLAY.entry[type].replace('{id}', id);
        return;
      }
      // Leave the player first so the modal is visible.
      var pf = playerFrame();
      if (pf) { try { pf.src = 'about:blank'; } catch (e) { /* ignore */ } }
      window.openModal(id, type);
      settleFocus();
      if (!o.play) return;
      waitFor(function () { return modalLoaded(); }, 15000, function (title) {
        if (!title) { nat('toast', 'Could not load the title'); return; }
        if (type === 'tv' && o.season && o.episode && typeof window.playEpisode === 'function') {
          var s = parseInt(o.season, 10), ep = parseInt(o.episode, 10);
          var li = document.querySelector('[' + S.series_attr + '="' + id + '"][data-release-year]');
          var yearEl = document.getElementById(S.modal_year);
          var year = (li && li.dataset.releaseYear) || ((yearEl && yearEl.textContent) || '').replace(/\D/g, '').slice(0, 4);
          window.playEpisode(title, s, ep, id, 'tv_' + id + '_' + s + '_' + ep, year);
        } else {
          var pb = document.querySelector(PLAY.selector);
          if (pb) fireClick(pb);
        }
        settleFocus();
      });
    }, wasProfile ? 900 : 0);
    return 'ok';
  }

  function search(q) {
    q = String(q || '').trim();
    if (!q) return 'bad';
    var wasProfile = ensureProfile();
    setTimeout(function () {
      var url = R.search + '?q=' + encodeURIComponent(q);
      if (typeof window.runSearchFromUrl === 'function') {
        if (typeof window.closeModal === 'function') { try { window.closeModal(); } catch (e) { /* ignore */ } }
        history.pushState({}, '', url);
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
        settleFocus({ page: true });
      } else {
        location.href = url;
      }
    }, wasProfile ? 900 : 0);
    return 'ok';
  }

  function typeText(t, submit) {
    if (kbd) {
      kbd.value = String(t);
      setInputValue(kbd.input, kbd.value);
      paintKeyboard();
      if (submit) kbdSubmit();
      return 'ok';
    }
    var el = document.activeElement;
    if (!isText(el)) el = isText(cur) ? cur : null;
    if (!el) return submit ? search(t) : 'no-input';
    suppressKbd = true;
    el.focus();
    suppressKbd = false;
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, 'value');
    if (setter && setter.set) setter.set.call(el, String(t)); else el.value = String(t);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (submit) {
      ['keydown', 'keypress', 'keyup'].forEach(function (type) {
        el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      });
      if (el.form) { try { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); } catch (e) { /* ignore */ } }
      el.blur();
      settleFocus();
    }
    return 'ok';
  }

  function goHome() {
    closePicker();
    var h = document.getElementById(S.nav_home);
    if (typeof window.openModal === 'function' && h) {
      if (typeof window.closeModal === 'function') { try { window.closeModal(); } catch (e) { /* ignore */ } }
      fireClick(h);
      window.scrollTo({ top: 0 });
      settleFocus();
    } else {
      location.href = R.home;
    }
    return 'ok';
  }

  /* ------------------------------------------------------------------ */
  /* 9. State reporting                                                  */
  /* ------------------------------------------------------------------ */

  var lastState = '';
  var playerWas = false;
  function currentState() {
    var title = '';
    var t = document.getElementById(S.modal_title);
    var scope = topLayer();
    if (t && scope && scope.contains(t)) title = (t.textContent || '').trim();
    var ae = document.activeElement;
    return {
      path: location.pathname,
      search: location.search,
      title: title || document.title,
      player: isPlayer(),
      playerHelper: (function () { var pf = playerFrame(); return !!(pf && helperWindows.has(pf.contentWindow)); })(),
      modal: !!scope && !isProfileScreen(scope),
      profile: profileVisible(),
      input: isText(ae),
      home: isHome() && !scope,
      picker: !!picker,
      keyboard: !!kbd,
      focus: cur && cur.isConnected ? (cur.getAttribute('aria-label') || cur.textContent || cur.getAttribute('alt') || cur.className || '').toString().trim().slice(0, 60) : '',
      popups: blockedPopups
    };
  }
  var pushTimer = 0;
  function pushStateSoon() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushState, 300);
  }
  function pushState() {
    if (IS_FRAME) return;
    var s = currentState();
    var j = JSON.stringify(s);
    if (j !== lastState) {
      lastState = j;
      nat('state', j);
    }
    if (s.player && !playerWas) { focusPlayer(); setTimeout(function () { if (isPlayer()) hideUnderPlayer(true); }, 1500); }
    if (!s.player && playerWas) hideUnderPlayer(false);
    if (s.player !== playerWas) { playerWas = s.player; placeRing(); }
  }
  var lastRoutePath = location.pathname;
  function onRouteChange() {
    pushState();
    var changed = location.pathname !== lastRoutePath;
    lastRoutePath = location.pathname;
    settleFocus({ page: changed || pageChangeForced });
  }

  // While a video plays full-screen, everything beneath it is invisible anyway: stop rendering it
  // (class-based, so the site's own inline styles are never touched).
  var underHidden = [];
  function hideUnderPlayer(on) {
    underHidden.forEach(function (el) { el.classList.remove('tv-under'); });
    underHidden = [];
    if (!on) return;
    var pf = playerFrame();
    if (!pf) return;
    for (var n = pf; n && n.parentElement && n !== document.body; n = n.parentElement) {
      var sibs = n.parentElement.children;
      for (var i = 0; i < sibs.length; i++) {
        var x = sibs[i];
        if (x === n || x.contains(pf) || /^(SCRIPT|STYLE|LINK)$/.test(x.tagName) || x.classList.contains('tv-ui')) continue;
        x.classList.add('tv-under');
        underHidden.push(x);
      }
    }
  }

  function focusPlayer() {
    var f = playerFrame();
    if (!f) return 'none';
    if (cur) { cur.classList.remove('tvf', 'tvf-in'); cur = null; }
    try { f.setAttribute('tabindex', '0'); f.focus(); } catch (e) { /* ignore */ }
    return 'ok';
  }

  /* ------------------------------------------------------------------ */
  /* 10. Performance tweaks                                              */
  /* ------------------------------------------------------------------ */

  function neutralizeBlur() {
    // Blur filters are the single most expensive effect on TV-box GPUs.
    var n = 0;
    function walk(rules) {
      if (!rules) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.cssRules && !r.selectorText) { walk(r.cssRules); continue; }
        var st = r.style;
        if (!st) continue;
        if (st.filter && /blur\(/.test(st.filter)) { st.filter = st.filter.replace(/blur\([^)]*\)/g, '').trim() || 'none'; n++; }
        if (st.backdropFilter && st.backdropFilter !== 'none') { st.backdropFilter = 'none'; n++; }
      }
    }
    for (var i = 0; i < document.styleSheets.length; i++) {
      try { walk(document.styleSheets[i].cssRules); } catch (e) { /* cross-origin sheet */ }
    }
    return n;
  }

  function applyTrailerSetting() {
    if (CFG.trailers) return;
    // Autoplaying YouTube trailers inside the info modal are the main stutter source on TV boxes.
    if (typeof window.createPlayer === 'function') window.createPlayer = function () {};
  }

  /* ------------------------------------------------------------------ */
  /* 11. Boot                                                            */
  /* ------------------------------------------------------------------ */

  function boot() {
    document.documentElement.classList.add('tv-app');
    applyTrailerSetting();
    try { neutralizeBlur(); } catch (e) { /* ignore */ }
    ensureProfile();
    setTimeout(function () { ensureProfile(); settleFocus(); }, 600);
    // Pages built by script render their main button after boot. Until the first key press, move focus
    // to the preferred target once it exists.
    [2000, 4000, 7000, 11000, 16000, 25000].forEach(function (ms) {
      setTimeout(function () {
        if (lastKeyAt || cursorMode || picker || isPlayer() || topLayer()) return;
        var pp = preferredIn(null);
        if (!pp || pp === cur) return;
        var r = pp.getBoundingClientRect();
        if (r.bottom > 0 && r.top < innerHeight) setFocus(pp, true);
      }, ms);
    });
    // Watchdog: keeps focus valid if the page re-renders on its own. Never runs while the user is
    // navigating, so it can't cause a hitch mid-scroll.
    setInterval(function () {
      if (Date.now() - lastKeyAt < 2000) return;
      if (playerWas) { pushState(); return; }
      if (!cursorMode && !picker) {
        forceLayer();
        var scope = topLayer();
        if (cur && !valid(cur, scope)) { cur.classList.remove('tvf', 'tvf-in'); cur = null; }
        if (!cur && !isPlayer()) initFocus(scope, true);
      }
      pushState();
    }, 2000);
    nat('ready', location.href);
    pushState();
  }

  /* ------------------------------------------------------------------ */
  /* 12. Player frame mode                                               */
  /* ------------------------------------------------------------------ */
  // Inside a video-player iframe (vidrift, vidout, …):
  //   watching : OK = play/pause, ◀ ▶ = seek ±10 s, ▲ ▼ = show the player's controls and navigate them
  //   controls : D-pad moves between the player's own buttons/menus (server, audio, subtitles, quality,
  //              episodes, skip intro…), OK clicks, Back closes the menu; hides again after 8 s idle.
  var FR = { nav: false, navTimer: 0, keepTimer: 0, wiggle: 0, osdTimer: 0 };

  function mainVideo() {
    var vs = document.querySelectorAll('video'), best = null, bestA = 0;
    for (var i = 0; i < vs.length; i++) {
      var r = vs[i].getBoundingClientRect(), a = r.width * r.height;
      if (a > bestA && a > innerWidth * innerHeight * 0.2) { best = vs[i]; bestA = a; }
    }
    return best;
  }
  function childPlayer() { return mainVideo() ? null : playerFrame(); }

  function osd(text, ms) {
    var o = document.querySelector('.tv-osd');
    if (!o) { o = document.createElement('div'); o.className = 'tv-ui tv-osd'; document.documentElement.appendChild(o); }
    o.textContent = text;
    o.classList.add('on');
    clearTimeout(FR.osdTimer);
    FR.osdTimer = setTimeout(function () { o.classList.remove('on'); }, ms || 900);
  }
  function wakeControls() {
    // Players show their control bar on mouse movement over the video.
    FR.wiggle = FR.wiggle ? 0 : 1;
    var x = innerWidth / 2 + FR.wiggle, y = innerHeight / 2;
    var el = document.elementFromPoint(x, y) || document.body;
    ['pointermove', 'mousemove'].forEach(function (t) {
      try { el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y })); } catch (e) { /* ignore */ }
    });
  }
  // Entry point into a player's controls: the bottom-most, left-most control (play/pause in
  // practically every player), falling back to labelled play buttons.
  function playButton() {
    var items = gather(topLayer()), best = null, bestS = Infinity;
    items.forEach(function (it) {
      if (offViewport(it.r)) return;
      var s = (innerHeight - it.r.bottom) * 3 + it.r.left;
      if (s < bestS) { bestS = s; best = it.el; }
    });
    if (best && best.getBoundingClientRect().top > innerHeight * 0.6) return best;
    var q = document.querySelectorAll('.play-btn, [aria-label*="pause" i], [aria-label*="play" i], [title*="pause" i], [title*="play" i]');
    for (var i = 0; i < q.length; i++) if (valid(q[i], null)) return q[i];
    return best;
  }
  function enterNav() {
    FR.nav = true;
    wakeControls();
    clearInterval(FR.keepTimer);
    FR.keepTimer = setInterval(wakeControls, 1500);
    setTimeout(function () {
      var scope = topLayer();
      if (!valid(cur, scope)) {
        var pb = scope ? null : playButton();
        if (pb) setFocus(pb, true); else initFocus(scope, true);
      }
      trackRing(300);
    }, 120);
    bumpNav();
  }
  function exitNav() {
    FR.nav = false;
    clearInterval(FR.keepTimer);
    clearTimeout(FR.navTimer);
    if (cur) { cur.classList.remove('tvf', 'tvf-in'); cur = null; }
    placeRing();
  }
  function bumpNav() {
    clearTimeout(FR.navTimer);
    FR.navTimer = setTimeout(function () {
      // Leave menus open if one is showing; just stop holding the controls visible.
      exitNav();
    }, 8000);
  }
  function togglePlay(v) {
    if (!v) return;
    if (v.paused) { var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); osd('\u25B6  Play'); }
    else { v.pause(); osd('\u275A\u275A  Paused'); }
    wakeControls();
  }
  function seek(v, d) {
    if (!v || !isFinite(v.duration)) { if (v) v.currentTime = Math.max(0, v.currentTime + d); return; }
    v.currentTime = Math.max(0, Math.min(v.duration - 1, v.currentTime + d));
    var t = Math.round(v.currentTime), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
    osd((d > 0 ? '\u23E9 +' : '\u23EA ') + d + 's   ' + (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (sec < 10 ? '0' : '') + sec);
    wakeControls();
  }
  // Big centred "Play" button of click-to-play players (no <video> until it is pressed).
  function bigPlayButton() {
    var best = null, bestA = 0;
    document.querySelectorAll('button, [role="button"], .play, .play-button, .vjs-big-play-button, .jw-display-icon-container, [class*="play"]').forEach(function (e) {
      var l = labelOf(e), cls = String(e.className || '');
      if (!/(^|\b)play\b/i.test(l) && !/play/i.test(cls)) return;
      if (/pause|playlist|player-close|display|speed|replay/i.test(l + ' ' + cls) && !/big|display-icon/i.test(cls)) return;
      if (!shown(e)) return;
      var r = e.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (r.width < 36 || r.height < 36) return;
      if (Math.abs(cx - innerWidth / 2) > innerWidth * 0.25 || Math.abs(cy - innerHeight / 2) > innerHeight * 0.25) return;
      if (r.width * r.height > bestA) { bestA = r.width * r.height; best = e; }
    });
    return best;
  }
  function videoPlaying() { var v = mainVideo(); return !!(v && !v.paused && v.currentTime > 0.2); }
  // The user already pressed Play on the title page: press the player's own Play button for them.
  function autoStart() {
    var clicks = 0, t0 = Date.now();
    (function tick() {
      if (videoPlaying() || clicks >= 3 || Date.now() - t0 > 15000) return;
      var b = bigPlayButton();
      if (b && !mainVideo()) { fireClick(b); clicks++; setTimeout(tick, 1600); return; }
      setTimeout(tick, 700);
    })();
  }

  function frameKey(k) {
    var child = childPlayer();
    if (child && child.contentWindow) { try { child.contentWindow.postMessage({ __tvk: k }, '*'); } catch (e) { /* ignore */ } return; }
    var v = mainVideo();
    if (picker) { if (k === 'ok') picker.choose(); else picker.move(k); return; }
    if (k === 'playpause') { togglePlay(v); return; }
    if (k === 'play') { if (v && v.paused) togglePlay(v); return; }
    if (k === 'pause') { if (v && !v.paused) togglePlay(v); return; }
    if (k === 'ff' || k === 'rew') { seek(v, k === 'ff' ? 30 : -30); return; }
    if (!FR.nav && v) {
      if (k === 'ok') { togglePlay(v); return; }
      if (k === 'left' || k === 'right') { seek(v, k === 'left' ? -10 : 10); return; }
      enterNav();
      return;
    }
    if (!FR.nav && !v && (k === 'ok' || k === 'playpause' || k === 'play')) {
      var bp = bigPlayButton();
      if (bp) { fireClick(bp); return; } // click-to-play player: OK presses its Play button
    }
    if (!FR.nav) { enterNav(); return; } // no video yet: server picker / error screen → navigate it
    bumpNav();
    wakeControls();
    if (k === 'ok') activate(); else move(k, false);
    trackRing(400);
  }
  function frameBack() {
    if (picker) { closePicker(); return true; }
    if (FR.nav) {
      ['keydown', 'keyup'].forEach(function (t) {
        try { (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(t, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); } catch (e) { /* ignore */ }
      });
      exitNav();
      return true;
    }
    return false;
  }
  /* ---- Player API for the phone remote (works on any player that uses headed option lists) ---- */
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var OPENER_RE = /audio|subtit|caption|quality|server|source|speed|language/i;
  var GROUP_RE = /^\s*(audio|subtitles?|captions?|quality|resolution|servers?|sources?|speed|playback speed|language)\b/i;
  var SKIP_ITEM_RE = /upload|customi[sz]e|appearance|sync|settings|^\s*$/i;
  var ACTION_RE = /skip (intro|recap|credits|opening)|next episode/i;

  function labelOf(e) {
    return ((e.getAttribute('aria-label') || '') + ' ' + (e.textContent || '')).replace(/\s+/g, ' ').trim();
  }
  function shown(e) {
    var r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || offViewport(r)) return false;
    return !e.checkVisibility || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }
  function laidOut(e) {
    var r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || offViewport(r)) return false;
    return !e.checkVisibility || e.checkVisibility({ checkVisibilityCSS: true });
  }
  function findOpeners() {
    var out = [];
    document.querySelectorAll('button, [role="button"]').forEach(function (b) {
      var l = labelOf(b);
      if (!l || l.length > 40 || !OPENER_RE.test(l) || !laidOut(b)) return;
      if (b.closest('li, [role="option"]')) return;
      for (var i = 0; i < out.length; i++) if (out[i].contains(b) || b.contains(out[i])) return;
      out.push(b);
    });
    return out;
  }
  function headerGroups() {
    var res = [];
    document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], .menu-title, .panel-title').forEach(function (h) {
      var t = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (!GROUP_RE.test(t) || t.length > 30 || !shown(h)) return;
      res.push(h);
    });
    return res;
  }
  function textLeaves(e) {
    var out = [], w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { var t = w.currentNode.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
    return out;
  }
  function itemsOf(h) {
    var col = h.parentElement;
    if (!col) return [];
    var cands = col.querySelectorAll('li, button, [role="option"], [role="menuitemradio"], [role="radio"], a');
    var items = [];
    cands.forEach(function (e) {
      if (e === h || e.contains(h) || !shown(e)) return;
      for (var i = 0; i < items.length; i++) if (items[i].contains(e)) return; // outermost item only
      var leaves = textLeaves(e);
      if (!leaves.length || SKIP_ITEM_RE.test(leaves[0])) return;
      items.push(e);
    });
    return items;
  }
  function selectedFlags(items) {
    var cls = /\b(active|selected|is-active|is-selected|checked|current)\b/;
    var byClass = items.map(function (e) {
      return cls.test(String(e.className || '')) || e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true';
    });
    if (byClass.some(Boolean)) return byClass;
    var w = items.map(function (e) {
      var leaf = e.querySelector('span') || e;
      return parseInt(getComputedStyle(leaf).fontWeight, 10) || 400;
    });
    var min = Math.min.apply(null, w), max = Math.max.apply(null, w);
    return w.map(function (x) { return max >= 600 && min < 600 && x === max; });
  }
  function readGroup(h, openerLabel) {
    var items = itemsOf(h), sel = selectedFlags(items);
    var title = (h.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      key: title.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ')[0],
      title: title,
      opener: openerLabel,
      items: items.map(function (e, i) {
        var leaves = textLeaves(e);
        return { label: leaves[0], note: leaves.slice(1).join(' ').slice(0, 20), sel: !!sel[i] };
      })
    };
  }
  function menuOpen(openerLabel) {
    return headerGroups().length > 0;
  }
  async function closeMenu(opener) {
    if (!headerGroups().length) return;
    if (opener && laidOut(opener)) { opener.click(); await sleep(250); }
    if (headerGroups().length) {
      ['keydown', 'keyup'].forEach(function (t) {
        try { document.dispatchEvent(new KeyboardEvent(t, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })); } catch (e) { /* ignore */ }
      });
      await sleep(250);
    }
  }
  var scrapeCache = null;
  async function scrapeOptions() {
    wakeControls();
    await sleep(150);
    var groups = [], seen = {};
    var openers = findOpeners();
    for (var i = 0; i < openers.length; i++) {
      var op = openers[i], opLabel = labelOf(op);
      wakeControls();
      op.click();
      await sleep(550);
      headerGroups().forEach(function (h) {
        var g = readGroup(h, opLabel);
        if (g.items.length && !seen[g.key]) { seen[g.key] = 1; groups.push(g); }
      });
      await closeMenu(op);
    }
    scrapeCache = groups;
    return groups;
  }
  function findOpenerByLabel(l) {
    var ops = findOpeners();
    for (var i = 0; i < ops.length; i++) if (labelOf(ops[i]) === l) return ops[i];
    var key = (l.match(OPENER_RE) || [''])[0];
    for (var j = 0; j < ops.length; j++) if (key && new RegExp(key, 'i').test(labelOf(ops[j]))) return ops[j];
    return null;
  }
  async function selectOption(groupKey, index, label) {
    var g = (scrapeCache || []).find(function (x) { return x.key === groupKey; });
    if (!g) { await scrapeOptions(); g = (scrapeCache || []).find(function (x) { return x.key === groupKey; }); }
    if (!g) return { ok: false, error: 'option not found' };
    wakeControls();
    var op = findOpenerByLabel(g.opener);
    if (!op) return { ok: false, error: 'player menu not found' };
    op.click();
    await sleep(550);
    var h = headerGroups().find(function (x) { return (x.textContent || '').replace(/\s+/g, ' ').trim() === g.title; });
    if (!h) { await closeMenu(op); return { ok: false, error: 'menu did not open' }; }
    var items = itemsOf(h);
    var target = items[index];
    if (!target || (label && textLeaves(target)[0] !== label)) {
      target = items.find(function (e) { return textLeaves(e)[0] === label; }) || target;
    }
    if (!target) { await closeMenu(op); return { ok: false, error: 'option missing' }; }
    target.click();
    await sleep(500);
    // Read back the new selection while the menu is (possibly still) open.
    var h2 = headerGroups().find(function (x) { return (x.textContent || '').replace(/\s+/g, ' ').trim() === g.title; });
    if (h2) {
      var ng = readGroup(h2, g.opener);
      scrapeCache = scrapeCache.map(function (x) { return x.key === ng.key ? ng : x; });
    } else {
      scrapeCache = scrapeCache.map(function (x) {
        if (x.key !== groupKey) return x;
        return { key: x.key, title: x.title, opener: x.opener, items: x.items.map(function (it, i) { return { label: it.label, note: it.note, sel: i === index }; }) };
      });
    }
    await closeMenu(findOpenerByLabel(g.opener));
    return { ok: true, groups: scrapeCache };
  }
  function playerInfo() {
    var v = mainVideo();
    if (!v) return null;
    var actions = [];
    document.querySelectorAll('button, [role="button"]').forEach(function (b) {
      var l = labelOf(b);
      if (l.length < 40 && ACTION_RE.test(l) && laidOut(b) && actions.indexOf(l) < 0) actions.push(l);
    });
    var tEl = document.querySelector(S.title);
    return {
      t: Math.round(v.currentTime), d: isFinite(v.duration) ? Math.round(v.duration) : 0, paused: v.paused, muted: v.muted,
      title: tEl ? tEl.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : '', actions: actions
    };
  }
  async function runCmd(o) {
    var v = mainVideo(), r = { id: o.id, ok: true };
    switch (o.action) {
      case 'toggle': togglePlay(v); break;
      case 'play': if (v && v.paused) togglePlay(v); break;
      case 'pause': if (v && !v.paused) togglePlay(v); break;
      case 'seek': seek(v, +o.by || 10); break;
      case 'seekTo': if (v) { v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 1, +o.to || 0)); wakeControls(); osd('\u23E9 ' + Math.round(v.currentTime / 60) + ' min'); } break;
      case 'mute': if (v) { v.muted = !v.muted; osd(v.muted ? 'Muted' : 'Sound on'); } break;
      case 'resumeAt': resumeAt(+o.to || 0); break;
      case 'options': r.groups = await scrapeOptions(); break;
      case 'select': { var s2 = await selectOption(String(o.group), +o.index, o.label); r.ok = s2.ok; r.error = s2.error; r.groups = s2.groups; break; }
      case 'action': {
        var hit = null;
        document.querySelectorAll('button, [role="button"]').forEach(function (b) { if (!hit && labelOf(b) === o.label && laidOut(b)) hit = b; });
        if (hit) hit.click(); else { r.ok = false; r.error = 'button not visible any more'; }
        break;
      }
      default: break;
    }
    r.info = playerInfo();
    return r;
  }

  // Automatic recovery when a playing video stops moving (what "go back and resume" did by hand):
  //  4 s  → jump a small gap in the buffer / restart segment loading
  //  9 s  → hls.js media-error recovery
  // 16 s  → ask the app to reload the player and resume at the same second (max 2× per 5 min)
  var stall = { lastT: -1, since: 0, level: 0, played: false };
  function bufferedAhead(v) {
    try {
      for (var i = 0; i < v.buffered.length; i++) {
        if (v.buffered.end(i) > v.currentTime + 0.05) return { start: v.buffered.start(i), end: v.buffered.end(i) };
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  function stallWatch() {
    setInterval(function () {
      if (childPlayer()) return;
      var v = mainVideo();
      // (a seek that never completes is a stall too: it is not excluded here)
      if (!v || v.paused || v.ended) { stall.since = 0; stall.level = 0; if (v) stall.lastT = v.currentTime; return; }
      if (Math.abs(v.currentTime - stall.lastT) > 0.05) {
        stall.lastT = v.currentTime; stall.since = 0; stall.level = 0;
        if (v.currentTime > 1) stall.played = true;
        return;
      }
      if (!stall.played) return; // initial loading is not a stall
      var now = Date.now();
      if (!stall.since) { stall.since = now; return; }
      var d = now - stall.since;
      if (stall.level === 0 && d >= 4000) {
        stall.level = 1;
        var ahead = bufferedAhead(v);
        if (ahead && ahead.start > v.currentTime && ahead.start - v.currentTime < 3) v.currentTime = ahead.start + 0.1;
        else hlsInstances.forEach(function (h) { try { h.startLoad(Math.max(0, v.currentTime - 1)); } catch (e) { /* ignore */ } });
        var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
      } else if (stall.level === 1 && d >= 9000) {
        stall.level = 2;
        osd('Reconnecting\u2026', 3000);
        hlsInstances.forEach(function (h) { try { h.recoverMediaError(); h.startLoad(v.currentTime); } catch (e) { /* ignore */ } });
      } else if (stall.level === 2 && d >= 16000) {
        stall.level = 3;
        osd('Reloading stream\u2026', 3000);
        try { window.parent.postMessage({ __tvreload: { t: v.currentTime } }, '*'); } catch (e) { /* ignore */ }
      }
    }, 1000);
  }
  // After the app reloaded the player: seek back to where the stall happened.
  function resumeAt(t) {
    var t0 = Date.now();
    (function poll() {
      var child = childPlayer();
      if (child && child.contentWindow) { child.contentWindow.postMessage({ __tvcmd: { action: 'resumeAt', to: t } }, '*'); return; }
      var v = mainVideo();
      if (v && v.readyState >= 1 && isFinite(v.duration) && v.duration > t) {
        v.currentTime = Math.max(0, t - 2);
        var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
        osd('Resumed', 2000);
        return;
      }
      if (Date.now() - t0 < 30000) setTimeout(poll, 500);
    })();
  }

  function frameBoot() {
    document.documentElement.classList.add('tv-app', 'tv-frame');
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || typeof d !== 'object') return;
      var child = childPlayer();
      if (e.source === window.parent) {
        if (d.__tvk) frameKey(String(d.__tvk));
        else if (d.__tvback) {
          if (child && child.contentWindow) child.contentWindow.postMessage(d, '*');
          else window.parent.postMessage({ __tvbackr: d.__tvback, handled: frameBack() }, '*');
        } else if (d.__tvcmd) {
          if (child && child.contentWindow) child.contentWindow.postMessage(d, '*');
          else runCmd(d.__tvcmd).then(function (r) { window.parent.postMessage({ __tvreply: r }, '*'); },
            function (err) { window.parent.postMessage({ __tvreply: { id: d.__tvcmd.id, ok: false, error: String(err) } }, '*'); });
        }
      } else if (child && e.source === child.contentWindow && (d.__tvbackr || d.__tvreply || d.__tvinfo || d.__tvreload)) {
        window.parent.postMessage(d, '*'); // relay nested player's messages upwards
      }
    });
    // Live playback info for the phone (position, paused, skip-intro / next-episode buttons).
    setInterval(function () {
      if (childPlayer()) return;
      var info = playerInfo();
      if (info) { try { window.parent.postMessage({ __tvinfo: info }, '*'); } catch (e) { /* ignore */ } }
    }, 1000);
    try { window.parent.postMessage({ __tvhello: 1 }, '*'); } catch (e) { /* ignore */ }
    try { neutralizeBlur(); } catch (e) { /* ignore */ }
    autoStart();
    stallWatch();
  }

  if (IS_FRAME) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', frameBoot);
    else frameBoot();
    window.__tvFrame = { key: frameKey, back: frameBack, _hls: function () { return hlsInstances.map(function (h) { return { back: h.config.backBufferLength, ahead: h.config.maxBufferLength, maxAhead: h.config.maxMaxBufferLength, size: h.config.maxBufferSize }; }); }, _gather: function () { return gather(topLayer()); }, _nav: function () { return FR.nav; } };
    return;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.addEventListener('load', function () { try { neutralizeBlur(); } catch (e) { /* ignore */ } applyTrailerSetting(); });

  window.__tv = {
    version: 1,
    key: function (dir, fast) { if (cursorMode) return 'cursor'; move(dir, !!fast); return 'ok'; },
    ok: function () { if (cursorMode) return 'cursor'; activate(); return 'ok'; },
    back: back,
    open: open,
    search: search,
    text: typeText,
    home: goHome,
    focusPlayer: focusPlayer,
    playerKey: playerKey,
    playerCmd: playerCmd,
    state: function () { return JSON.stringify(currentState()); },
    setCursor: function (on) {
      cursorMode = !!on;
      document.documentElement.classList.toggle('tv-cursor', cursorMode);
      placeRing();
      if (!cursorMode) settleFocus();
      return 'ok';
    },
    setConfig: function (c) {
      if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { return 'bad'; } }
      for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) CFG[k] = c[k];
      applyTrailerSetting();
      return 'ok';
    },
    _debug: { dbg: DBG, gather: gather, topLayer: topLayer, current: function () { return cur; } }
  };
})();
