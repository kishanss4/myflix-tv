/* CINEJOY phone remote — served by the TV app on the local network. */
(function () {
  'use strict';
  var TMDB = 'https://db.wecollege.net/3';
  var TMDB_FALLBACK = 'https://api.cinewave.qzz.io/api/tmdb';
  var IMG = 'https://image.tmdb.org/t/p/';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  /* ---------------- TV connection ---------------- */
  function cmd(o) {
    return fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) })
      .then(function (r) { return r.json(); })
      .catch(function () { toast('TV not reachable'); setStatus(false); });
  }
  function key(k) { if (navigator.vibrate) navigator.vibrate(8); return cmd({ cmd: 'key', key: k }); }

  var state = null;
  var activeTab = 'search';
  function setStatus(on, text) {
    var s = $('#status');
    s.className = 'status ' + (on ? 'on' : 'off');
    s.querySelector('span').textContent = text || (on ? 'Connected' : 'Disconnected');
  }
  function poll() {
    fetch('/api/state', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (s) {
      state = s;
      var tv = s.tv || {};
      var what = tv.player ? '▶ Playing' : tv.modal ? 'Viewing' : tv.path === '/search' ? 'Search' : 'Browsing';
      var title = (tv.title || '').replace(/\s*[-|]\s*CINEJOY.*$/i, '').replace(/^CINEJOY$/i, '');
      setStatus(true, 'TV · ' + what + (title && (tv.player || tv.modal) ? ': ' + title : ''));
      $('#now').textContent = 'TV: ' + what + (title ? ' — ' + title : '');
      $('#ptrbtn').textContent = 'Pointer: ' + (s.pointer ? 'On' : 'Off');
      $('#ptrbtn').classList.toggle('on', !!s.pointer);
      $('#s-adblock').checked = !!s.adblock;
      $('#s-trailers').checked = !!s.trailers;
      $('#blockedinfo').textContent = (s.blocked || 0) + ' ad/tracker requests and ' + (s.popupsBlocked || 0) + ' pop-ups blocked this session.';
      updateNowPlaying(s);
    }).catch(function () { setStatus(false); });
  }
  (function loop() { poll(); setTimeout(loop, activeTab === 'player' && state && state.player ? 1000 : 2000); })();

  // Inside the CineJoy Remote Android app: tapping the status switches to another TV.
  if (window.CineJoyApp) {
    $('#status').style.cursor = 'pointer';
    $('#status').title = 'Switch TV';
    $('#status').addEventListener('click', function () { window.CineJoyApp.switchTv(); });
  }

  /* ---------------- Toast ---------------- */
  var toastTimer;
  function toast(t) {
    var el = $('#toast');
    el.textContent = t;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 1800);
  }

  /* ---------------- Tabs ---------------- */
  $$('.tabbtn').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('.tabbtn').forEach(function (x) { x.classList.toggle('active', x === b); });
      $$('.tab').forEach(function (t) { t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab); });
      activeTab = b.dataset.tab;
      window.scrollTo(0, 0);
      if (activeTab === 'player') { poll(); maybeLoadOptions(false); }
    });
  });

  /* ---------------- TMDB ---------------- */
  var cache = {};
  function tmdb(path) {
    if (cache[path]) return Promise.resolve(cache[path]);
    var sep = path.indexOf('?') < 0 ? '?' : '&';
    return fetch(TMDB + path + sep + 'language=en-US').then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }).catch(function () {
      var qi = path.indexOf('?');
      var p = qi < 0 ? path : path.slice(0, qi), q = qi < 0 ? '' : path.slice(qi);
      return fetch(TMDB_FALLBACK + '?path=' + encodeURIComponent(p) + '&query=' + encodeURIComponent(q)).then(function (r) { return r.json(); });
    }).then(function (j) { cache[path] = j; return j; });
  }

  /* ---------------- Search ---------------- */
  var filter = 'all', lastQ = '', seq = 0;
  function render(items, heading) {
    $('#heading').textContent = heading;
    var g = $('#grid');
    g.innerHTML = '';
    items = items.filter(function (it) {
      var t = it.media_type || (it.first_air_date !== undefined ? 'tv' : 'movie');
      it._type = t;
      return (t === 'movie' || t === 'tv') && (filter === 'all' || filter === t);
    });
    $('#empty').hidden = items.length > 0;
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.className = 'tile';
      var name = it.title || it.name || '';
      if (it.poster_path) {
        var img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = name;
        img.src = IMG + 'w342' + it.poster_path;
        b.appendChild(img);
      } else {
        var n = document.createElement('div'); n.className = 'noimg'; n.textContent = name; b.appendChild(n);
      }
      var badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = it._type === 'tv' ? 'SHOW' : 'MOVIE';
      b.appendChild(badge);
      b.addEventListener('click', function () { openDetails(it._type, it.id); });
      g.appendChild(b);
    });
  }
  function skeleton() {
    var g = $('#grid'); g.innerHTML = '';
    for (var i = 0; i < 9; i++) { var d = document.createElement('div'); d.className = 'skeleton'; g.appendChild(d); }
  }
  function runSearch() {
    var q = $('#q').value.trim();
    lastQ = q;
    var my = ++seq;
    skeleton();
    var p = q ? tmdb('/search/multi?query=' + encodeURIComponent(q) + '&include_adult=false&page=1') : tmdb('/trending/all/week?page=1');
    p.then(function (j) {
      if (my !== seq) return;
      render((j && j.results) || [], q ? 'Results for “' + q + '”' : 'Trending this week');
    }).catch(function () { if (my === seq) { $('#grid').innerHTML = ''; $('#empty').hidden = false; $('#empty').textContent = 'Could not load results.'; } });
  }
  var debounce;
  $('#q').addEventListener('input', function () { clearTimeout(debounce); debounce = setTimeout(runSearch, 350); });
  $('#q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(debounce); runSearch(); e.target.blur(); } });
  $('#clear').addEventListener('click', function () { $('#q').value = ''; runSearch(); $('#q').focus(); });
  $$('.chip[data-f]').forEach(function (c) {
    c.addEventListener('click', function () {
      filter = c.dataset.f;
      $$('.chip[data-f]').forEach(function (x) { x.classList.toggle('on', x === c); });
      runSearch();
    });
  });
  $('#tvsearch').addEventListener('click', function () {
    var q = $('#q').value.trim();
    if (!q) { toast('Type something first'); return; }
    cmd({ cmd: 'search', q: q }).then(function () { toast('Showing on TV'); });
  });
  runSearch();

  /* ---------------- Details sheet ---------------- */
  var cur = null;
  function openDetails(type, id) {
    cur = { type: type, id: id };
    var sh = $('#sheet');
    sh.hidden = false;
    document.body.style.overflow = 'hidden';
    $('#d-title').textContent = 'Loading…';
    $('#d-meta').textContent = '';
    $('#d-overview').textContent = '';
    $('#d-hero').style.backgroundImage = '';
    $('#d-episodes').hidden = true;
    $('#d-play').textContent = '▶ Play on TV';
    tmdb('/' + type + '/' + id).then(function (d) {
      if (!cur || cur.id !== id) return;
      cur.data = d;
      $('#d-title').textContent = d.title || d.name;
      var year = (d.release_date || d.first_air_date || '').slice(0, 4);
      var bits = [year];
      if (type === 'movie' && d.runtime) bits.push(Math.floor(d.runtime / 60) + 'h ' + (d.runtime % 60) + 'm');
      if (type === 'tv' && d.number_of_seasons) bits.push(d.number_of_seasons + ' season' + (d.number_of_seasons > 1 ? 's' : ''));
      if (d.vote_average) bits.push('★ ' + d.vote_average.toFixed(1));
      if (d.genres) bits.push(d.genres.slice(0, 2).map(function (g) { return g.name; }).join(', '));
      $('#d-meta').textContent = bits.filter(Boolean).join('  ·  ');
      $('#d-overview').textContent = d.overview || '';
      if (d.backdrop_path) $('#d-hero').style.backgroundImage = 'url(' + IMG + 'w780' + d.backdrop_path + ')';
      if (type === 'tv') {
        $('#d-play').textContent = '▶ Play S1 E1 on TV';
        var seasons = (d.seasons || []).filter(function (s) { return s.season_number > 0 && s.episode_count > 0; });
        if (!seasons.length) seasons = d.seasons || [];
        var box = $('#d-seasons');
        box.innerHTML = '';
        seasons.forEach(function (s, i) {
          var b = document.createElement('button');
          b.textContent = s.name || ('Season ' + s.season_number);
          b.addEventListener('click', function () {
            $$('#d-seasons button').forEach(function (x) { x.classList.toggle('on', x === b); });
            loadSeason(id, s.season_number);
          });
          box.appendChild(b);
          if (i === 0) { b.classList.add('on'); loadSeason(id, s.season_number); }
        });
        $('#d-episodes').hidden = seasons.length === 0;
      }
    }).catch(function () { $('#d-title').textContent = 'Could not load details'; });
  }
  function loadSeason(id, n) {
    var box = $('#d-eps');
    box.innerHTML = '<p class="muted">Loading episodes…</p>';
    tmdb('/tv/' + id + '/season/' + n).then(function (s) {
      if (!cur || cur.id !== id) return;
      box.innerHTML = '';
      (s.episodes || []).forEach(function (ep) {
        var row = document.createElement('div');
        row.className = 'ep';
        var thumb = ep.still_path ? '<img loading="lazy" src="' + IMG + 'w300' + ep.still_path + '" alt="">' : '<div class="ph"></div>';
        row.innerHTML = thumb + '<div><div class="t"></div><div class="s"></div></div><button aria-label="Play on TV">▶</button>';
        row.querySelector('.t').textContent = ep.episode_number + '. ' + (ep.name || 'Episode ' + ep.episode_number);
        row.querySelector('.s').textContent = (ep.runtime ? ep.runtime + 'm · ' : '') + (ep.overview || '');
        row.querySelector('button').addEventListener('click', function () {
          play({ type: 'tv', id: id, season: n, episode: ep.episode_number }, 'S' + n + ' E' + ep.episode_number);
        });
        box.appendChild(row);
      });
    }).catch(function () { box.innerHTML = '<p class="muted">Could not load episodes.</p>'; });
  }
  function play(o, label) {
    o.cmd = 'open';
    o.play = true;
    cmd(o).then(function () { toast('▶ Playing ' + (label || '') + ' on TV'); });
    if (navigator.vibrate) navigator.vibrate(15);
    optsFor = null; // new title: options are re-read once it plays
    $('#sheet').hidden = true; document.body.style.overflow = ''; cur = null;
    showTab('player');
  }
  $('#d-play').addEventListener('click', function () {
    if (!cur) return;
    if (cur.type === 'tv') play({ type: 'tv', id: cur.id, season: 1, episode: 1 }, 'S1 E1');
    else play({ type: 'movie', id: cur.id }, '');
  });
  $('#d-show').addEventListener('click', function () {
    if (!cur) return;
    cmd({ cmd: 'open', type: cur.type, id: cur.id, play: false }).then(function () { toast('Opened on TV'); });
  });
  $$('[data-close]').forEach(function (b) {
    b.addEventListener('click', function () { $('#sheet').hidden = true; document.body.style.overflow = ''; cur = null; });
  });

  /* ---------------- Playing tab ---------------- */
  function showTab(name) {
    var b = document.querySelector('.tabbtn[data-tab="' + name + '"]');
    if (b) b.click();
  }
  function fmt(t) {
    t = Math.max(0, Math.round(t || 0));
    var h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function pcmd(o) {
    return fetch('/api/player', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: 'TV not reachable' }; });
  }
  var seeking = false, optsFor = null, optsLoading = false, playingSince = 0;
  function updateNowPlaying(s) {
    var p = s.player;
    $('#tab-player-btn').classList.toggle('live', !!p);
    $('#np-empty').hidden = !!p;
    $('#np').hidden = !p;
    if (!p) { playingSince = 0; return; }
    if (!playingSince) playingSince = Date.now();
    var title = p.title || ((s.tv && s.tv.title) || '').replace(/\s*[-|]\s*CINEJOY.*$/i, '');
    $('#np-title').textContent = title || 'Playing on TV';
    if (!seeking) {
      var seek = $('#np-seek');
      seek.max = Math.max(1, p.d || 1);
      seek.value = p.t || 0;
    }
    $('#np-cur').textContent = fmt(seeking ? +$('#np-seek').value : p.t);
    $('#np-dur').textContent = p.d ? fmt(p.d) : '--:--';
    $('#np-toggle').textContent = p.paused ? '▶' : '❚❚';
    $('#np-mute').textContent = p.muted ? 'Unmute' : 'Mute';
    var acts = $('#np-actions'), want = (p.actions || []).join('|');
    if (acts.dataset.v !== want) {
      acts.dataset.v = want;
      acts.innerHTML = '';
      (p.actions || []).forEach(function (a) {
        var b = document.createElement('button');
        b.textContent = a;
        b.addEventListener('click', function () { pcmd({ action: 'action', label: a }).then(function (r) { toast(r.ok ? a : (r.error || 'Failed')); }); });
        acts.appendChild(b);
      });
    }
    if (activeTab === 'player') maybeLoadOptions(false);
  }
  function maybeLoadOptions(force) {
    var p = state && state.player;
    if (!p || optsLoading) return;
    var key = (p.title || '') + '|' + (p.d || 0);
    if (!force && optsFor === key) return;
    if (!force && p.t < 2 && Date.now() - playingSince < 8000) return; // wait until the stream is actually playing
    optsLoading = true;
    if (force || optsFor !== key) $('#np-groups').innerHTML = '<p class="muted small">Reading the player\'s options…</p>';
    pcmd({ action: 'options' }).then(function (r) {
      optsLoading = false;
      if (!r.ok) { $('#np-groups').innerHTML = '<p class="muted small"></p>'; $('#np-groups p').textContent = r.error || 'Could not read options'; return; }
      optsFor = key;
      renderGroups(r.groups || []);
    });
  }
  var expanded = {};
  var GROUP_ORDER = ['quality', 'resolution', 'server', 'servers', 'source', 'sources', 'audio', 'language', 'subtitles', 'subtitle', 'captions', 'caption', 'speed', 'playback'];
  function renderGroups(groups) {
    var box = $('#np-groups');
    box.innerHTML = '';
    if (!groups.length) { box.innerHTML = '<p class="muted small">This player has no audio / subtitle / quality options for this title.</p>'; return; }
    groups.slice().sort(function (a, b) { return GROUP_ORDER.indexOf(a.key) - GROUP_ORDER.indexOf(b.key); }).forEach(function (g) {
      var wrap = document.createElement('div'); wrap.className = 'grp';
      var t = document.createElement('div'); t.className = 'grp-t'; t.textContent = g.title; wrap.appendChild(t);
      var opts = document.createElement('div'); opts.className = 'opts';
      g.items.forEach(function (it, i) {
        var b = document.createElement('button');
        b.className = 'opt' + (it.sel ? ' sel' : '');
        b.textContent = it.label;
        if (it.note) { var n = document.createElement('small'); n.textContent = it.note; b.appendChild(n); }
        b.addEventListener('click', function () {
          if (it.sel) return;
          b.classList.add('busy');
          if (navigator.vibrate) navigator.vibrate(10);
          pcmd({ action: 'select', group: g.key, index: i, label: it.label }).then(function (r) {
            if (r.ok && r.groups) { renderGroups(r.groups); toast(g.title + ': ' + it.label); }
            else { b.classList.remove('busy'); toast(r.error || 'Could not change it'); }
          });
        });
        opts.appendChild(b);
      });
      // Long lists (subtitles can have 90+ languages): show the first 12 (+ the selected one), expand on tap.
      var all = [].slice.call(opts.children), LIMIT = 12;
      if (all.length > LIMIT + 2 && !expanded[g.key]) {
        all.forEach(function (el, i) { if (i >= LIMIT && !el.classList.contains('sel')) el.hidden = true; });
        var more = document.createElement('button');
        more.className = 'opt more';
        more.textContent = '+ ' + (all.length - LIMIT) + ' more';
        more.addEventListener('click', function () { expanded[g.key] = true; all.forEach(function (el) { el.hidden = false; }); more.remove(); });
        opts.appendChild(more);
      }
      wrap.appendChild(opts);
      box.appendChild(wrap);
    });
  }
  $('#np-toggle').addEventListener('click', function () { pcmd({ action: 'toggle' }).then(function () { poll(); }); if (navigator.vibrate) navigator.vibrate(10); });
  $('#np-rew').addEventListener('click', function () { pcmd({ action: 'seek', by: -10 }).then(poll); });
  $('#np-ff').addEventListener('click', function () { pcmd({ action: 'seek', by: 10 }).then(poll); });
  $('#np-mute').addEventListener('click', function () { pcmd({ action: 'mute' }).then(poll); });
  $('#np-load').addEventListener('click', function () { maybeLoadOptions(true); });
  (function () {
    var sk = $('#np-seek');
    sk.addEventListener('input', function () { seeking = true; $('#np-cur').textContent = fmt(+sk.value); });
    sk.addEventListener('change', function () {
      pcmd({ action: 'seekTo', to: +sk.value }).then(function () { seeking = false; poll(); });
    });
  })();

  // Used by the CineJoy Remote Android app for its Back button.
  window.__phoneBack = function () {
    if (!$('#sheet').hidden) { $('#sheet').hidden = true; document.body.style.overflow = ''; cur = null; return true; }
    if (activeTab !== 'search') { showTab('search'); return true; }
    return false;
  };

  /* ---------------- Remote buttons ---------------- */
  $$('[data-key]').forEach(function (b) {
    var k = b.dataset.key, rpt = null;
    var isDir = /^(up|down|left|right)$/.test(k);
    b.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      key(k);
      if (isDir) {
        // hold a direction to keep moving
        var until = Date.now() + 6000; // safety: never repeat forever if the release is lost
        rpt = setTimeout(function loop() { if (Date.now() > until) return; key(k); rpt = setTimeout(loop, 160); }, 450);
      }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (t) { b.addEventListener(t, function () { clearTimeout(rpt); rpt = null; }); });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('blur', function () { clearTimeout(rpt); rpt = null; });
  });

  $('#typeform').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = $('#typetext').value;
    if (!t) return;
    cmd({ cmd: 'text', text: t, submit: true }).then(function () { toast('Sent to TV'); });
  });

  $('#scrollup').addEventListener('click', function () { cmd({ cmd: 'scroll', dy: -3 }); });
  $('#scrolldn').addEventListener('click', function () { cmd({ cmd: 'scroll', dy: 3 }); });
  $('#reload').addEventListener('click', function () { cmd({ cmd: 'reload' }).then(function () { toast('Reloading TV'); }); });
  $('#s-adblock').addEventListener('change', function (e) { cmd({ cmd: 'setting', name: 'adblock', value: e.target.checked }); });
  $('#s-trailers').addEventListener('change', function (e) { cmd({ cmd: 'setting', name: 'trailers', value: e.target.checked }); });

  /* ---------------- Touchpad ---------------- */
  (function () {
    var pad = $('#pad');
    var last = null, moved = 0, startT = 0, acc = { x: 0, y: 0 }, sending = false, twoY = null;
    function flush() {
      if (sending || (!acc.x && !acc.y)) return;
      var dx = acc.x, dy = acc.y; acc.x = acc.y = 0;
      sending = true;
      cmd({ cmd: 'pointer', dx: dx * 1.6, dy: dy * 1.6 }).then(function () { sending = false; flush(); });
    }
    pad.addEventListener('touchstart', function (e) {
      e.preventDefault();
      if (e.touches.length === 2) { twoY = (e.touches[0].clientY + e.touches[1].clientY) / 2; return; }
      var t = e.touches[0];
      last = { x: t.clientX, y: t.clientY }; moved = 0; startT = Date.now();
    }, { passive: false });
    pad.addEventListener('touchmove', function (e) {
      e.preventDefault();
      if (e.touches.length === 2 && twoY != null) {
        var y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        if (Math.abs(y - twoY) > 18) { cmd({ cmd: 'scroll', dy: y < twoY ? 2 : -2 }); twoY = y; }
        return;
      }
      var t = e.touches[0];
      if (!last) return;
      var dx = t.clientX - last.x, dy = t.clientY - last.y;
      last = { x: t.clientX, y: t.clientY };
      moved += Math.abs(dx) + Math.abs(dy);
      acc.x += dx; acc.y += dy;
      flush();
    }, { passive: false });
    pad.addEventListener('touchend', function (e) {
      e.preventDefault();
      if (twoY != null && e.touches.length === 0) { twoY = null; return; }
      if (moved < 8 && Date.now() - startT < 300) { cmd({ cmd: 'click' }); if (navigator.vibrate) navigator.vibrate(10); }
      last = null;
    }, { passive: false });
  })();
})();
