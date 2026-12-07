/* Now Playing: vanilla front end. YouTube Music only; your own background clips (app/bg/). */
(() => {
  'use strict';
  // YouTube refuses label/Topic embeds on a bare-IP origin (error 150) but allows localhost.
  if (location.hostname === '127.0.0.1') { location.replace(location.href.replace('//127.0.0.1', '//localhost')); return; }
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo'); // home | lyrics | instrumental (no YouTube, no audio)
  if (DEMO) document.body.classList.add('demo');

  // ------------------------------------------------------------------ stage scale
  function fit() {
    const s = Math.min(innerWidth / 1920, innerHeight / 1080);
    const st = document.documentElement.style;
    st.setProperty('--s', s);
    st.setProperty('--x', ((innerWidth - 1920 * s) / 2) + 'px');
    st.setProperty('--y', ((innerHeight - 1080 * s) / 2) + 'px');
  }
  addEventListener('resize', fit); fit();

  // ------------------------------------------------------------------ helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/feat\..*|ft\..*/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const firstArtist = (a) => String(a || '').split(/,|&| x /i)[0].trim();
  const artUrl = (t) => (t && t.thumb) || (t && t.id ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : '');
  const art = (t) => { const u = artUrl(t); return u ? '/api/art?u=' + encodeURIComponent(u) : ''; }; // same-origin, cached
  const sub = (t) => [t.album && t.album !== t.title ? t.album : 'Song', firstArtist(t.artist)].filter(Boolean).join(' · ');
  let msgTimer;
  function msg(text, ms = 2200) {
    const m = $('#msg'); m.textContent = text; m.classList.add('on');
    clearTimeout(msgTimer); msgTimer = setTimeout(() => m.classList.remove('on'), ms);
  }
  async function api(path, opts) {
    const r = await fetch(path, opts);
    return r.json();
  }

  // ------------------------------------------------------------------ state
  const S = {
    library: [], flow: [], flowLabel: 'Your liked songs',
    recent: [], queue: [], liked: [], last: null,
    cur: null, history: [],
    playing: false, started: false, buffering: false,
    repeat: 'off', shuffle: false, volume: +(localStorage.np_vol || 80), muted: localStorage.np_muted === '1',
    lyr: { status: 'none', lines: [], idx: -2, forId: null },
    lyricsPref: null, // null = auto, true/false = manual (manual beats auto)
    triedAlt: {},
  };

  // Saves are coalesced (one per task, so dequeue + selection = one save) and serialized (never two in flight).
  let saveQueued = false, saveInFlight = false, saveDirty = false;
  function saveState() {
    if (DEMO) return;
    saveDirty = true;
    if (saveQueued || saveInFlight) return;
    saveQueued = true;
    setTimeout(flushSave, 0);
  }
  async function flushSave() {
    saveQueued = false;
    if (saveInFlight || !saveDirty) return;
    saveInFlight = true; saveDirty = false;
    const strip = (t) => t && { id: t.id, title: t.title || '', artist: t.artist || '', album: t.album || '', duration: +t.duration || 0, thumb: t.thumb || '', square: !!t.square };
    try {
      await fetch('/api/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recent: S.recent.slice(0, 40).map(strip), queue: S.queue.map(strip), last: strip(S.cur || S.last) || null, liked: S.liked }),
      });
    } catch (_) { /* local server down; next save retries */ }
    saveInFlight = false;
    if (saveDirty) flushSave();
  }

  // ------------------------------------------------------------------ clock
  function tick() {
    const d = new Date();
    let h = d.getHours() % 12; if (h === 0) h = 12;
    const m = String(d.getMinutes()).padStart(2, '0');
    const html = `${h}<span class="colon">:</span>${m}`;
    const t = $('#time'); if (t.dataset.v !== html) { t.innerHTML = html; t.dataset.v = html; }
    $('#date').textContent = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
  }
  tick(); setInterval(tick, 1000);

  // ------------------------------------------------------------------ background
  // clips = every video file in app/bg/ (listed by /api/bg). None = an animated gradient instead.
  let BG_ALL = [];
  const vids = [$('#bgA'), $('#bgB')];
  let vCur = 0, lastClip = '', transitioning = false, nextReady = false, pendingSwap = false;
  const fadeFor = (el) => Math.min(600, ((el && el.duration) || 2.4) * 250);
  // shuffled bag: every clip plays once before any repeats, and a new round never starts on the last clip
  let bgBag = [];
  function pickClip() {
    if (!bgBag.length) {
      bgBag = BG_ALL.slice();
      for (let i = bgBag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [bgBag[i], bgBag[j]] = [bgBag[j], bgBag[i]]; }
      if (bgBag[bgBag.length - 1] === lastClip) bgBag.unshift(bgBag.pop());
    }
    return bgBag.pop();
  }
  function preloadNext() {
    const nx = vids[1 - vCur]; nextReady = false;
    const n = pickClip(); nx.dataset.clip = n;
    nx.src = n; nx.load();
    nx.oncanplay = () => { nextReady = true; nx.oncanplay = null; trySwap(); };
    nx.onerror = () => {   // a clip the browser can't play: drop it; none left = gradient
      nx.onerror = null; BG_ALL = BG_ALL.filter((c) => c !== n); bgBag = bgBag.filter((c) => c !== n);
      if (BG_ALL.length) setTimeout(preloadNext, 200); else document.body.classList.add('no-clips');
    };
  }
  // Track changes / lyrics-mode changes ask for one crossfade. Requests made while a fade runs or the
  // next clip is still loading collapse into a single pending request.
  function requestSwap(repick = false) {
    pendingSwap = true;
    if (repick && !transitioning) preloadNext();
    trySwap();
  }
  function trySwap() { if (pendingSwap && !transitioning && nextReady) swap(fadeFor(vids[1 - vCur])); }
  function swap(fadeMs) {
    if (transitioning || !nextReady) return;
    pendingSwap = false;
    transitioning = true;
    const cur = vids[vCur], nx = vids[1 - vCur];
    document.documentElement.style.setProperty('--fade', fadeMs + 'ms');
    nx.currentTime = 0; const p = nx.play(); if (p) p.catch(() => {});
    nx.classList.add('on'); cur.classList.remove('on');
    lastClip = nx.dataset.clip; vCur = 1 - vCur;
    setTimeout(() => { cur.pause(); transitioning = false; preloadNext(); }, fadeMs + 60);
    // a request that arrived mid-fade runs once the following clip can play (preloadNext -> trySwap)
  }
  function startBg() {
    const v = vids[0]; lastClip = pickClip(); v.dataset.clip = lastClip;
    v.src = lastClip; v.load();
    const p = v.play(); if (p) p.catch(() => {});
    vids.forEach((el) => {
      el.addEventListener('timeupdate', () => {
        if (el !== vids[vCur] || transitioning || !el.duration) return;
        const fade = fadeFor(el);
        if (el.duration - el.currentTime <= fade / 1000 + 0.05) swap(fade);
      });
      el.addEventListener('ended', () => { if (el === vids[vCur] && !transitioning) { if (nextReady) swap(300); else { el.currentTime = 0; el.play().catch(() => {}); } } });
    });
    preloadNext();
  }
  fetch('/api/bg', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
    BG_ALL = (d && d.clips) || [];
    if (BG_ALL.length) startBg(); else document.body.classList.add('no-clips');
  }).catch(() => document.body.classList.add('no-clips'));
  $('#uDot').addEventListener('click', () => requestSwap());

  // edge glow pulse
  const rim = $('#rim'); let pulseT;
  // ---- edge sound waves (// a few thin glowing lines along the top and bottom edges in the song colour; each beat/lyric word kicks the amplitude
  let waveE = .25, waveT = .25; function waveKick(k) { waveT = Math.min(1.3, waveT + k * .8); }
  (function waves() {
    const cv = document.getElementById('waves'); if (!cv) return;
    const ctx = cv.getContext('2d'); let W = 0, H = 0, col = '120,160,255', colAt = 0;
    const fit = () => { const r = cv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height; cv.width = W * d; cv.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0); };
    addEventListener('resize', fit); fit();
    const LINES = [{ a: 1, f: 1, s: .9, w: 2, o: .95 }, { a: .65, f: 1.7, s: -1.3, w: 1.2, o: .55 }, { a: .4, f: 2.6, s: 1.8, w: .8, o: .35 }];
    function frame(ts) {
      requestAnimationFrame(frame);
      if (document.hidden) return;
      if (!document.body.classList.contains('edge-waves')) { if (W) ctx.clearRect(0, 0, W, H); return; }
      if (ts - colAt > 400) { colAt = ts; col = getComputedStyle(document.documentElement).getPropertyValue('--rich').trim() || col; if (!W) fit(); }
      const playing = document.body.classList.contains('playing');
      waveT += ((playing ? .45 : .1) - waveT) * .035; waveE += (waveT - waveE) * .09; // eased, never jumps
      ctx.clearRect(0, 0, W, H);
      const t = ts / 1000, amp = 8 + 36 * waveE;
      for (const edge of [0, 1]) {
        const base = edge ? H - 1.5 : 1.5, dir = edge ? -1 : 1; // flush to the screen edge
        for (const L of LINES) {
          ctx.beginPath();
          for (let x = 0; x <= W; x += 4) {
            const u = x / W, env = Math.sin(Math.PI * u) ** 1.5;
            const y = Math.sin(u * 6 * L.f + t * L.s * 1.1 + edge * 2) * .65 + Math.sin(u * 13 * L.f - t * L.s * 1.6) * .35;
            const yy = base + dir * ((y * .5 + .5) * amp * L.a * env + 1); // no abs(): smooth, no sharp kinks
            x ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy);
          }
          ctx.strokeStyle = `rgba(${col},${L.o})`; ctx.lineWidth = L.w; ctx.shadowColor = `rgba(${col},.9)`; ctx.shadowBlur = 10; ctx.stroke();
        }
      }
    }
    requestAnimationFrame(frame);
  })();
  function pulse(ms = 170) { waveKick(1); rim.classList.add('pulse'); clearTimeout(pulseT); pulseT = setTimeout(() => rim.classList.remove('pulse'), ms); }

  // ------------------------------------------------------------------ continue playing panel
  function panelItems() {
    // liked library first (newest first), then anything played that isn't in it
    const ids = new Set(S.library.map((t) => t.id));
    return S.library.concat(S.recent.filter((t) => !ids.has(t.id)));
  }
  function renderPanel() {
    const items = panelItems();
    const rows = $('#rows');
    if (!items.length) { rows.innerHTML = '<div class="row-empty">' + (S.booted ? 'Press / to search for a song' : 'Loading…') + '</div>'; return; }
    rows.innerHTML = items.map((t, i) => `
      <button class="row${S.cur && S.cur.id === t.id ? ' cur' : ''}" data-i="${i}">
        <img src="${esc(art(t))}" alt="" loading="lazy">
        <div class="rt"><div class="r1">${esc(t.title)}</div><div class="r2">${esc(t.artist)}</div></div>
        <span class="eqs"><b></b><b></b><b></b></span>
      </button>`).join('');
    rows.querySelectorAll('.row').forEach((r) => r.addEventListener('click', () => {
      const list = panelItems(); const t = list[+r.dataset.i];
      setFlow(list, S.flowLabel, list.indexOf(t)); play(t);
    }));
    const sa = $('#stackArt').children;
    items.slice(0, 3).forEach((t, i) => { sa[2 - i].style.backgroundImage = `url("${art(t)}")`; });
    $('#panelSub').textContent = S.cur ? `Songs like ${S.cur.title}` : 'From your liked songs';
    updateRail();
  }
  function updateRail() {
    const r = $('#rows'), th = $('#railThumb');
    const h = r.clientHeight, sh = r.scrollHeight || 1;
    const railH = th.parentElement.clientHeight;
    const size = Math.max(30, railH * h / sh);
    th.style.height = size + 'px';
    th.style.transform = `translateY(${(railH - size) * (r.scrollTop / Math.max(1, sh - h))}px)`;
  }
  $('#rows').addEventListener('scroll', updateRail, { passive: true });
  function markCurrentRow() {
    document.querySelectorAll('#rows .row').forEach((r) => {
      const t = panelItems()[+r.dataset.i];
      r.classList.toggle('cur', !!(S.cur && t && t.id === S.cur.id));
    });
    $('#panelSub').textContent = S.cur ? `Songs like ${S.cur.title}` : 'From your liked songs';
    // keep the playing row about a third of the way down, clear of the bottom fade and the bar
    const c = $('#rows .row.cur'), rw = $('#rows');
    if (c) { const top = c.offsetParent === rw ? c.offsetTop : c.offsetTop - rw.offsetTop; rw.scrollTo({ top: Math.max(0, top - rw.clientHeight * .35), behavior: 'smooth' }); }
  }
  $('#panelRefresh').addEventListener('click', () => { setFlow(S.library, 'Your liked songs', 0); renderPanel(); msg('Back to your liked songs'); });
  $('#panelTitle').addEventListener('click', () => { const r = $('#rows'); r.scrollTo({ top: 0, behavior: 'smooth' }); });

  // ------------------------------------------------------------------ cover flow
  const track = $('#flowTrack');
  let pos = 0, vel = 0, target = 0, dragging = false, flowRaf = 0, settleT = 0;
  function setFlow(list, label, center = 0) {
    clearTimeout(settleT); // a settle scheduled on the old list must not play from the new one
    S.flow = list.slice(); S.flowLabel = label || S.flowLabel;
    track.innerHTML = S.flow.map((t, i) => `
      <div class="card" data-i="${i}">
        <img src="${esc(art(t))}" alt="" draggable="false">
        <div class="playing-badge"><span class="eq"><b></b><b></b><b></b></span>Playing</div>
        <div class="hover-play"><svg viewBox="0 0 24 24" class="fill"><path d="M7 4.8v14.4L19 12z"/></svg></div>
        <div class="label"><div class="ct">${esc(t.title)}</div><div class="cs">${esc(sub(t))}</div></div>
      </div>`).join('');
    $('#dots').innerHTML = S.flow.map((_, i) => `<i data-i="${i}"></i>`).join('');
    $('#dots').querySelectorAll('i').forEach((d) => d.addEventListener('click', () => goTo(+d.dataset.i)));
    track.querySelectorAll('.card').forEach((c) => c.addEventListener('click', (e) => {
      if (movedDuringDrag) return;
      const i = +c.dataset.i;
      if (i === Math.round(target)) { if (S.cur && S.flow[i].id === S.cur.id) togglePlay(); else play(S.flow[i]); } else goTo(i);
    }));
    pos = target = Math.max(0, Math.min(center, S.flow.length - 1)); vel = 0;
    if (S.shuffle) buildBag();
    layoutFlow(); markPlayingCard();
  }
  function cardXf(d) {
    // reel: centre card big and flat; side cards tilted, smaller, overlapping, receding
    const a = Math.abs(d), sg = Math.sign(d);
    const x = sg * (a <= 1 ? a * 150 : a <= 2 ? 150 + (a - 1) * 98 : 248 + (a - 2) * 62);
    const ry = -sg * Math.min(a, 1) * 30;
    const sc = 1 - Math.min(a, 1) * .16 - Math.min(1, Math.max(0, a - 1)) * .1 - Math.max(0, a - 2) * .06;
    const z = -60 * a;
    const op = a <= 2 ? 1 : a <= 3 ? 1 - (a - 2) * .6 : 0;
    return { t: `perspective(1300px) translate3d(${x}px,${a * 10}px,${z}px) rotateY(${ry}deg) scale(${sc})`, op, zi: 200 - Math.round(a * 20) };
  }
  function layoutFlow() {
    const cards = track.children;
    for (let i = 0; i < cards.length; i++) {
      const d = i - pos; const c = cards[i]; const x = cardXf(d);
      c.style.transform = x.t; c.style.opacity = x.op; c.style.zIndex = x.zi;
      c.style.visibility = Math.abs(d) > 3.2 ? 'hidden' : 'visible';
      const isC = Math.abs(d) < .5;
      c.classList.toggle('center', isC); c.classList.toggle('side', !isC);
    }
    const ci = Math.round(pos);
    $('#dots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i === ci));
    // the player IS the centre card's art; it fades low when the centre card isn't the playing song
    const pi = S.cur ? S.flow.findIndex((x) => x.id === S.cur.id) : -1;
    $('#vwin').classList.toggle('away', !(pi >= 0 && pi === ci && Math.abs(pos - ci) < .2));
  }
  function springLoop() {
    // critically-damped-ish spring toward target
    const k = 210, c = 25, dt = 1 / 60;
    if (!dragging) {
      const f = -k * (pos - target) - c * vel;
      vel += f * dt; pos += vel * dt;
      if (Math.abs(pos - target) < .0005 && Math.abs(vel) < .001) { pos = target; vel = 0; layoutFlow(); flowRaf = 0; return; }
    }
    layoutFlow();
    flowRaf = requestAnimationFrame(springLoop);
  }
  function kick() { if (!flowRaf) flowRaf = requestAnimationFrame(springLoop); }
  // sliding the carousel IS changing the song: once it settles on a new card (~0.5 s), that song plays
  function goTo(i, user = true) {
    target = Math.max(0, Math.min(S.flow.length - 1, i)); kick();
    if (user) settlePlay();
  }
  function settlePlay() {
    clearTimeout(settleT);
    const want = S.flow[Math.round(target)]; const wantId = want && want.id; // the card this settle belongs to
    settleT = setTimeout(() => {
      if (dragging) return settlePlay();
      const t = S.flow[Math.round(target)];
      if (!t || t.id !== wantId) return;
      if (!S.cur || t.id !== S.cur.id || !S.started) play(t, { fromFlow: true });
    }, 520);
  }
  function markPlayingCard() {
    track.querySelectorAll('.card').forEach((c) => c.classList.toggle('is-playing', !!(S.cur && S.flow[+c.dataset.i] && S.flow[+c.dataset.i].id === S.cur.id)));
  }
  // drag
  let dragPid = 0, dragX = 0, dragPos = 0, movedDuringDrag = false, lastMoveX = 0, lastMoveT = 0;
  track.addEventListener('pointerdown', (e) => {
    if (lyrUp()) return;
    dragging = true; movedDuringDrag = false; dragX = lastMoveX = e.clientX; lastMoveT = performance.now(); dragPos = pos;
    dragPid = e.pointerId; kick(); // capture only once it is really a drag, so a plain click still reaches the card
  });
  track.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const s = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s')) || 1;
    const dx = (e.clientX - dragX) / s;
    if (Math.abs(dx) > 6 && !movedDuringDrag) { movedDuringDrag = true; try { track.setPointerCapture(dragPid); } catch (_) {} }
    pos = Math.max(-.4, Math.min(S.flow.length - .6, dragPos - dx / 160));
    const now = performance.now(); vel = -((e.clientX - lastMoveX) / s / 160) / Math.max(.001, (now - lastMoveT) / 1000);
    lastMoveX = e.clientX; lastMoveT = now;
  });
  const endDrag = () => {
    if (!dragging) return; dragging = false;
    target = Math.max(0, Math.min(S.flow.length - 1, Math.round(pos + vel * .12)));
    vel = Math.max(-12, Math.min(12, vel)); kick();
    if (movedDuringDrag) settlePlay();
    setTimeout(() => { movedDuringDrag = false; }, 0);
  };
  track.addEventListener('pointerup', endDrag); track.addEventListener('pointercancel', endDrag); addEventListener('pointerup', endDrag);
  let wheelAcc = 0, wheelLock = 0;
  track.addEventListener('wheel', (e) => {
    e.preventDefault();
    wheelAcc += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const now = performance.now();
    if (Math.abs(wheelAcc) > 40 && now - wheelLock > 90) { goTo(Math.round(target) + Math.sign(wheelAcc)); wheelAcc = 0; wheelLock = now; }
  }, { passive: false });

  // ------------------------------------------------------------------ toast
  let toastT;
  function showToast(t) {
    $('#toastArt').src = art(t); $('#toastTitle').textContent = t.title; $('#toastArtist').textContent = t.artist;
    const el = $('#toast'); el.classList.add('on'); document.body.classList.add('toasting'); clearTimeout(toastT);
    if (!(DEMO && params.get('toast'))) toastT = setTimeout(() => { el.classList.remove('on'); document.body.classList.remove('toasting'); }, 2200);
  }

  // ------------------------------------------------------------------ now playing UI
  function paintNow() {
    const t = S.cur; if (!t) return;
    $('#npArt').src = art(t); $('#npTitle').textContent = t.title; $('#npArtist').textContent = [t.artist, t.album].filter(Boolean).join(' — ');
    $('#vposter').src = art(t);
    $('#bHeart').classList.toggle('liked', S.liked.includes(t.id));
    document.title = `${t.title} · ${t.artist}`;
    markCurrentRow(); markPlayingCard();
  }
  // the album art covers the player whenever YouTube would draw its own UI (cued, paused, buffering, the
  // first seconds of play when it flashes the title); the live player shows only once it's quietly playing
  let liveT;
  function setPlaying(p) {
    S.playing = p; document.body.classList.toggle('playing', p);
    clearTimeout(liveT);
    if (!p) document.body.classList.remove('vlive');
    else if (!DEMO) liveT = setTimeout(() => { let st = -1; try { st = YTP.getPlayerState(); } catch (_) {} if (S.playing && !S.buffering && st === 1 && isSelected()) document.body.classList.add('vlive'); }, 3200);
  }
  function setBuffering(b) { S.buffering = b; document.body.classList.toggle('buffering', b); if (b) document.body.classList.remove('vlive'); }

  // ------------------------------------------------------------------ YouTube player
  // Every selection gets an attempt id. Async results (embed-error lookups, lyrics, timers) check it
  // and drop themselves if the user has moved on. "Playing" is only confirmed by the PLAYING state of
  // the selected video; time and duration are only read from that video.
  let YTP = null, ytReady = false, pendingLoad = null, blockTimer = 0;
  const lastLoad = { a: 0, id: '' }; // which selection the player was last asked to load
  S.attempt = 0; S.confirmed = false;
  window.onYouTubeIframeAPIReady = () => {
    YTP = new YT.Player('yt', {
      width: 480, height: 270,
      playerVars: { controls: 0, disablekb: 1, fs: 0, playsinline: 1, origin: location.origin, rel: 0, autoplay: 0, iv_load_policy: 3, cc_load_policy: 0 },
      events: {
        onReady: () => {
          ytReady = true; applyVolume();
          if (pendingLoad) { const p = pendingLoad; pendingLoad = null; p(); }
        },
        onStateChange: (e) => onYTState(e.data),
        onError: (e) => onYTError(e.data),
        onAutoplayBlocked: () => onBlocked(S.attempt),
      },
    });
    mvInit();
  };
  function withPlayer(fn) { if (ytReady) fn(); else pendingLoad = fn; }

  // ------------------------------------------------------------------ music video background
  // The song's official video plays muted behind everything, kept in step with the song. When a song has
  // no video (or it won't embed) the background clips carry on as before.
  let MVP = null, mvReady = false, mvPending = null, mvReq = 0, mvWant = '', mvOff = 0;
  function mvInit() {
    MVP = new YT.Player('mv', {
      width: 1920, height: 1080,
      playerVars: { controls: 0, disablekb: 1, fs: 0, playsinline: 1, origin: location.origin, rel: 0, autoplay: 1, mute: 1, iv_load_policy: 3, cc_load_policy: 0, cc_lang_pref: 'zz', hl: 'en' },
      events: {
        onReady: () => { mvReady = true; try { MVP.mute(); } catch (_) {} if (mvPending) { const p = mvPending; mvPending = null; p(); } },
        onStateChange: (e) => mvState(e.data),
        onError: () => mvStop(),
        onApiChange: () => mvNoCaps(), // muted embeds switch captions on by themselves: take them off again
      },
    });
  }
  function mvNoCaps() { try { MVP.setOption('captions', 'track', {}); MVP.unloadModule('captions'); MVP.unloadModule('cc'); } catch (_) {} }
  function mvId() { try { return (MVP && MVP.getVideoData && MVP.getVideoData().video_id) || ''; } catch (_) { return ''; } }
  function mvStop() {
    mvWant = ''; document.body.classList.remove('mv');
    try { if (MVP && MVP.stopVideo) MVP.stopVideo(); } catch (_) {}
    const v = vids[vCur]; if (v && v.paused && v.src) v.play().catch(() => {});
  }
  async function mvFor(t) {
    const r = ++mvReq; mvStop();
    if (DEMO || !t || !MVP) return;
    let id = null, fill = 1;
    try { const d = await api('/api/mv?artist=' + encodeURIComponent(t.artist || '') + '&title=' + encodeURIComponent(t.title || '')); id = d.id; fill = +d.fill || 1; } catch (_) {}
    if (r !== mvReq || !id || !S.cur || S.cur.id !== t.id) return;
    mvWant = id; mvOff = 0;
    document.documentElement.style.setProperty('--mvfill', (Math.max(1, fill) * 1.04).toFixed(3)); // zoom past the video's own black bars
    const go = () => { if (r !== mvReq) return; try { MVP.mute(); MVP.loadVideoById({ videoId: id, startSeconds: Math.max(0, curTime()) }); } catch (_) {} };
    if (mvReady) go(); else mvPending = go;
  }
  // videos often open with a skit: when the video is longer than the song, line their endings up
  function mvTarget() {
    let vd = 0; try { vd = MVP.getDuration(); } catch (_) {}
    const ad = curDuration(); const diff = vd && ad ? vd - ad : 0;
    mvOff = diff > 2 && diff < 75 ? diff : 0;
    const want = curTime() + mvOff;
    return vd && want > vd - 1 ? null : want;
  }
  function mvSync(force) {
    if (!mvWant || !mvReady || mvId() !== mvWant) return;
    try {
      if (!S.playing) { if (MVP.getPlayerState() === 1) MVP.pauseVideo(); return; }
      const want = mvTarget(); if (want == null) return;
      if (force || Math.abs(MVP.getCurrentTime() - want) > 1.2) MVP.seekTo(want, true);
      mvNoCaps();
      if (MVP.getPlayerState() !== 1) MVP.playVideo();
    } catch (_) {}
  }
  function mvState(st) {
    if (!mvWant || mvId() !== mvWant) return;
    if (st === 1) {
      mvNoCaps();
      if (!document.body.classList.contains('mv')) { document.body.classList.add('mv'); mvSync(true); setTimeout(() => vids.forEach((v) => v.pause()), 1300); }
      if (!S.playing) { try { MVP.pauseVideo(); } catch (_) {} }
    } else if (st === 0) { try { MVP.seekTo(0, true); MVP.playVideo(); } catch (_) {} } // video ran out before the song: loop it
  }
  setInterval(() => mvSync(false), 3000);
  function loadedId() { try { return (YTP && YTP.getVideoData && YTP.getVideoData().video_id) || ''; } catch (_) { return ''; } }
  function isSelected() { return !!(S.cur && ytReady && loadedId() === S.cur.id); }
  function onBlocked(a) {
    if (a !== S.attempt || S.playing) return;
    clearTimeout(blockTimer); setBuffering(false);
    $('#clickPlay').classList.add('on');
  }
  // spinner can never stick: if PLAYING hasn't arrived in 4 s, drop it and offer the click-to-play pill
  function armBlockTimer(a) {
    clearTimeout(blockTimer);
    blockTimer = setTimeout(() => onBlocked(a), 4000);
  }
  function onYTState(st) {
    // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    if (st !== 1) { clearTimeout(liveT); document.body.classList.remove('vlive'); } // any state that isn't PLAYING hides the live player
    if (st === 1) {
      if (!isSelected()) return; // a stale video reporting in
      clearTimeout(blockTimer); setBuffering(false); setPlaying(true); S.started = true;
      $('#clickPlay').classList.remove('on');
      mvSync(true);
      if (!S.confirmed) {
        S.confirmed = true;
        const d = YTP.getDuration ? YTP.getDuration() : 0;
        if (d) S.cur.duration = Math.round(d);
        loadLyrics(S.cur, d || S.cur.duration);
      } else if (!document.body.classList.contains('lyr')) applyLyricsMode();
    }
    else if (st === 3) { if (S.started) { setBuffering(true); armBlockTimer(S.attempt); } }
    else if (st === 2) { if (!isSelected()) return; clearTimeout(blockTimer); setPlaying(false); setBuffering(false); mvSync(); } // a previous video pausing is not ours
    else if (st === 0) { if (isSelected()) { setPlaying(false); setBuffering(false); onEnded(); } }
    else if (st === 5) { if (!isSelected()) return; setPlaying(false); setBuffering(false); }
  }
  async function onYTError(code) {
    const a = S.attempt, t = S.cur;
    console.info('[np] youtube error', code);
    // an error from a video we already left (late event from the previous load) is not this song's error
    const lid = loadedId(); if (t && ((lid && lid !== t.id) || (lastLoad.id && lastLoad.id !== t.id) || lastLoad.a !== a)) return;
    clearTimeout(blockTimer); setBuffering(false); setPlaying(false);
    if (![2, 5, 100, 101, 150, 153].includes(code) || !t) return;
    if (!S.triedAlt[t.id]) {
      S.triedAlt[t.id] = 1;
      try {
        const d = await api('/api/search?q=' + encodeURIComponent(`${firstArtist(t.artist)} ${t.title}`));
        if (a !== S.attempt) return; // user picked something else while we looked
        const alt = (d.results || []).find((r) => r.id !== t.id && !S.triedAlt[r.id] && norm(r.title) === norm(t.title)
          && norm(r.artist).includes(norm(firstArtist(t.artist))) && (!t.duration || !r.duration || Math.abs(r.duration - t.duration) <= 3));
        if (alt) { S.triedAlt[alt.id] = 1; msg('That upload is blocked here. Trying another one'); play(Object.assign({}, t, { id: alt.id }), { silent: true }); return; }
      } catch (_) { /* fall through to the toast */ }
    }
    if (a !== S.attempt) return;
    $('#etText').textContent = `“${t.title}” can't play in this window.`;
    $('#etOpen').href = `https://music.youtube.com/watch?v=${t.id}`;
    $('#etoast').classList.add('on');
  }
  $('#etSkip').addEventListener('click', () => { $('#etoast').classList.remove('on'); next(); });
  $('#etOpen').addEventListener('click', () => $('#etoast').classList.remove('on'));

  function loadYT() {
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
    s.onerror = () => msg('Could not reach YouTube. Check the connection', 4000);
    document.head.appendChild(s);
  }

  // ------------------------------------------------------------------ transport
  // a new selection resets play state, the clock and the lyrics before anything loads
  function select(t) {
    const a = ++S.attempt;
    clearTimeout(blockTimer);
    S.cur = t; S.confirmed = false;
    setPlaying(false);
    lastPollT = 0; lastPollAt = performance.now(); demoT = 0; seekHold = null;
    paintProgress(0);
    lyrReq++; S.lyr = { status: 'loading', lines: [], idx: -2, forId: t.id }; S.lyricsPref = null;
    $('#lyrHost').innerHTML = ''; $('#doodles').innerHTML = ''; applyLyricsMode(); applyLyrFont(t); mvFor(t);
    edgeStyle(t);
    $('#etoast').classList.remove('on');
    return a;
  }
  function play(t, opts = {}) {
    if (!t) return;
    if (S.cur && S.cur.id !== t.id && !opts.fromHistory && !opts.silent) { S.history.push(S.cur); if (S.history.length > 50) S.history.splice(0, S.history.length - 50); }
    const a = select(t);
    S.last = t; S.started = true;
    S.recent = [t].concat(S.recent.filter((x) => x.id !== t.id)).slice(0, 40);
    clearTimeout(settleT);
    const fi = S.flow.findIndex((x) => x.id === t.id); if (fi >= 0 && fi !== Math.round(target)) goTo(fi, false);
    // the centred card already says what's playing; the toast only shows for songs that aren't on the carousel
    paintNow(); if (!opts.silent) { if (fi < 0) showToast(t); requestSwap(); }
    if (!DEMO) {
      setBuffering(true);
      withPlayer(() => { if (a === S.attempt) { lastLoad.a = a; lastLoad.id = t.id; YTP.loadVideoById(t.id); } });
      armBlockTimer(a);
    } else { setPlaying(true); S.confirmed = true; loadLyrics(t, t.duration); }
    saveState(); renderPanelIfNew(t); themeFor(t);
  }
  function renderPanelIfNew(t) { if (!S.library.some((x) => x.id === t.id) && !$('#rows .row.cur')) renderPanel(); }
  function cue(t) {
    const a = select(t); S.started = false;
    paintNow(); themeFor(t, true);
    if (!DEMO) withPlayer(() => { if (a === S.attempt) { lastLoad.a = a; lastLoad.id = t.id; YTP.cueVideoById(t.id); } });
    $('#clickPlay').classList.add('on');
  }
  // returns true when it actually asked the player to start (used by the first-gesture handler)
  function togglePlay() {
    if (!S.cur) { if (S.flow.length) { play(S.flow[Math.round(target)]); return true; } return false; }
    if (DEMO) { setPlaying(!S.playing); return true; }
    if (!ytReady) return false;
    if (S.playing) { YTP.pauseVideo(); return false; }
    if (!isSelected() && loadedId() !== '') { play(S.cur, { silent: true }); return true; }
    setBuffering(true); S.started = true; YTP.playVideo(); armBlockTimer(S.attempt);
    $('#clickPlay').classList.remove('on');
    return true;
  }
  function flowIndexOfCur() { return S.cur ? S.flow.findIndex((x) => x.id === S.cur.id) : -1; }
  // shuffle = a finite bag of the distinct ids still to play from the current list
  S.bag = [];
  function buildBag() {
    const seen = new Set(); S.bag = [];
    S.flow.forEach((t) => { if (!seen.has(t.id) && !(S.cur && t.id === S.cur.id)) { seen.add(t.id); S.bag.push(t.id); } });
  }
  function next(auto = false) {
    if (S.queue.length) { const t = S.queue.shift(); renderQueue(); play(t); return; } // play() saves once
    if (!S.flow.length) return;
    let i;
    if (S.shuffle) {
      if (!S.bag.length) {
        if (S.repeat !== 'all') { if (auto) { setPlaying(false); } else msg('Played every song in shuffle', 1600); return; }
        buildBag(); if (!S.bag.length) return;
      }
      const id = S.bag.splice(Math.floor(Math.random() * S.bag.length), 1)[0];
      i = S.flow.findIndex((x) => x.id === id); if (i < 0) return next(auto);
    }
    else {
      const ci = flowIndexOfCur();
      i = ci < 0 ? Math.round(target) + (S.cur ? 1 : 0) : ci + 1;
      if (i >= S.flow.length) { if (auto && S.repeat === 'off') { setPlaying(false); return; } i = 0; }
    }
    play(S.flow[i]);
  }
  function prev() {
    const t = curTime();
    if (t > 3 || !S.history.length) { seekTo(0); return; }
    const p = S.history.pop();
    play(p, { fromHistory: true });
  }
  function onEnded() {
    if (S.repeat === 'one') { seekTo(0); if (YTP) { setBuffering(true); YTP.playVideo(); armBlockTimer(S.attempt); } return; }
    next(true);
  }
  function seekTo(t) {
    if (DEMO) { demoT = t; return; }
    if (!isSelected()) return;
    t = Math.max(0, Math.min(t, (curDuration() || t + 1) - .25));
    YTP.seekTo(t, true);
    // hold the playhead where it was dropped until YouTube reports the new spot (no snap-back)
    lastPollT = t; lastPollAt = performance.now(); seekHold = { t, at: performance.now(), until: performance.now() + 4000, a: S.attempt }; S.lyr.idx = -2;
  }
  function applyVolume() {
    const v = S.muted ? 0 : S.volume;
    $('#volFill').style.width = v + '%'; $('#volKnob').style.left = v + '%';
    $('#bMute').classList.toggle('muted', S.muted || S.volume === 0);
    if (ytReady) { YTP.setVolume(S.volume); S.muted ? YTP.mute() : YTP.unMute(); }
    localStorage.np_vol = S.volume; localStorage.np_muted = S.muted ? '1' : '0';
  }

  $('#bPlay').addEventListener('click', togglePlay);
  $('#bNext').addEventListener('click', () => next());
  $('#bPrev').addEventListener('click', prev);
  $('#bRepeat').addEventListener('click', () => {
    S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat];
    const b = $('#bRepeat'); b.classList.toggle('on', S.repeat !== 'off'); b.classList.toggle('one-mode', S.repeat === 'one');
    b.title = 'Repeat: ' + S.repeat; msg('Repeat ' + ({ off: 'off', all: 'all', one: 'one' }[S.repeat]), 1200);
  });
  function toggleShuffle() { S.shuffle = !S.shuffle; if (S.shuffle) buildBag(); msg(S.shuffle ? 'Shuffle on' : 'Shuffle off', 1200); }
  // sleep timer: 30 min, then fade out and pause
  let sleepT = 0, sleepAt = 0;
  $('#bSleep').addEventListener('click', () => {
    const b = $('#bSleep');
    if (sleepT) { clearTimeout(sleepT); sleepT = 0; b.classList.remove('on'); b.title = 'Sleep timer (30 min)'; msg('Sleep timer off', 1400); return; }
    sleepAt = Date.now() + 30 * 60 * 1000; b.classList.add('on'); b.title = 'Sleeping at ' + new Date(sleepAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    msg('Sleep timer: music stops in 30 min', 1800);
    sleepT = setTimeout(() => {
      const v0 = S.volume; let k = 0;
      const fade = setInterval(() => {
        k++; if (ytReady) YTP.setVolume(Math.round(v0 * (1 - k / 20)));
        if (k >= 20) { clearInterval(fade); if (ytReady) { YTP.pauseVideo(); YTP.setVolume(v0); } sleepT = 0; b.classList.remove('on'); }
      }, 400);
    }, sleepAt - Date.now());
  });
  $('#bHeart').addEventListener('click', () => {
    if (!S.cur) return; const id = S.cur.id;
    S.liked = S.liked.includes(id) ? S.liked.filter((x) => x !== id) : S.liked.concat(id);
    $('#bHeart').classList.toggle('liked', S.liked.includes(id)); saveState();
  });
  $('#bMute').addEventListener('click', () => { S.muted = !S.muted; applyVolume(); });
  $('#clickPlay').addEventListener('click', (e) => { e.stopPropagation(); togglePlay(); });

  // volume drag
  (() => {
    const tr = $('#volTrack'); let on = false;
    const set = (e) => { const r = tr.getBoundingClientRect(); S.volume = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100); S.muted = false; applyVolume(); };
    tr.addEventListener('pointerdown', (e) => { on = true; tr.setPointerCapture(e.pointerId); set(e); });
    tr.addEventListener('pointermove', (e) => on && set(e));
    tr.addEventListener('pointerup', () => { on = false; });
  })();
  applyVolume();

  // progress seek
  (() => {
    const pr = $('#prog'); let on = false;
    const frac = (e) => { const r = pr.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
    const hover = (e) => { const f = frac(e); const tt = $('#progTime'); tt.style.left = (f * 100) + '%'; tt.textContent = fmt(f * curDuration()); };
    pr.addEventListener('pointermove', (e) => { hover(e); if (on) paintProgress(frac(e) * curDuration()); });
    pr.addEventListener('pointerdown', (e) => { on = true; pr.classList.add('drag'); pr.setPointerCapture(e.pointerId); hover(e); paintProgress(frac(e) * curDuration()); });
    pr.addEventListener('pointerup', (e) => { if (!on) return; on = false; pr.classList.remove('drag'); seekTo(frac(e) * curDuration()); });
    pr.addEventListener('pointercancel', () => { on = false; pr.classList.remove('drag'); });
    pr.isDragging = () => on;
  })();

  // ------------------------------------------------------------------ time polling (100 ms, rAF-throttled)
  let lastPoll = 0, lastPollT = 0, lastPollAt = 0, demoT = 0, seekHold = null;
  function curTime() {
    if (DEMO) return demoT;
    if (!S.confirmed) return 0;
    // no interpolation while the player is stalled, or lyrics would run ahead of the audio
    return S.playing && !S.buffering ? lastPollT + (performance.now() - lastPollAt) / 1000 : lastPollT;
  }
  function curDuration() {
    let d = 0; if (!DEMO && S.confirmed && isSelected() && YTP.getDuration) d = YTP.getDuration();
    return d || (S.cur && S.cur.duration) || 0;
  }
  function paintProgress(t) {
    const d = curDuration(); const f = d ? Math.min(1, t / d) : 0;
    $('#progFill').style.width = (f * 100) + '%'; $('#progHead').style.left = (f * 100) + '%';
  }
  function frame(now) {
    if (!DEMO && ytReady && YTP.getCurrentTime && now - lastPoll >= 100) {
      lastPoll = now;
      if (S.confirmed && isSelected()) {
        const yt = YTP.getCurrentTime() || 0;
        if (seekHold && seekHold.a !== S.attempt) seekHold = null; // a seek from the previous song never touches this one
        if (seekHold && now < seekHold.until && Math.abs(yt - seekHold.t) > 1.2) {
          // seek still landing; nudge YouTube once more if it hasn't moved after 1.2 s
          if (!seekHold.retried && now > seekHold.at + 1200) { seekHold.retried = true; YTP.seekTo(seekHold.t, true); }
        }
        else { seekHold = null; lastPollT = yt; lastPollAt = now; }
      }
    }
    const t = curTime();
    if (!$('#prog').isDragging()) paintProgress(t);
    syncLyrics(t);
    beat(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // soft tempo pulse on instrumentals while playing (no audio analysis from an iframe)
  let lastBeat = 0;
  function beat(now) {
    if (!S.playing || S.lyr.status === 'synced' || DEMO) return;
    if (now - lastBeat > 484) { lastBeat = now; waveKick(.6); rim.classList.add('pulse'); setTimeout(() => rim.classList.remove('pulse'), 110); }
  }

  // ------------------------------------------------------------------ lyrics
  let lyrReq = 0;
  async function loadLyrics(t, duration) {
    const my = ++lyrReq;
    S.lyr = { status: 'loading', lines: [], idx: -2, forId: t.id };
    applyLyricsMode();
    const q = new URLSearchParams({ artist: firstArtist(t.artist), title: t.title, album: t.album || '', duration: duration ? Math.round(duration) : '' });
    try {
      const d = await api('/api/lyrics?' + q);
      if (my !== lyrReq || !S.cur || S.cur.id !== t.id) return;
      S.lyr = { status: d.status, lines: mergeDupLines(d.lines || []), idx: -2, forId: t.id };
    } catch (_) {
      if (my !== lyrReq || !S.cur || S.cur.id !== t.id) return;
      S.lyr = { status: 'error', lines: [], idx: -2, forId: t.id };
    }
    applyLyricsMode();
  }
  // two lines stamped at the same moment would hide the first one: join them into one line
  function mergeDupLines(lines) {
    const out = [];
    for (const l of lines) {
      const p = out[out.length - 1];
      if (p && Math.abs(l.t - p.t) < 0.05 && lineSung(p) && lineSung(l)) { p.text = p.text.trim() + ' ' + l.text.trim(); if (p.words && l.words) p.words = p.words.concat(l.words); else delete p.words; }
      else out.push(Object.assign({}, l));
    }
    return out;
  }
  function lyrUp() { const b = document.body.classList; return b.contains('lyr') && !b.contains('lyrq'); }
  function lyricsWanted() { return S.lyricsPref === null ? true : S.lyricsPref; }
  function applyLyricsMode() {
    const want = lyricsWanted();
    const synced = S.lyr.status === 'synced' && S.lyr.lines.length;
    const on = !!(want && synced && S.cur && (S.started || S.playing));
    const was = document.body.classList.contains('lyr');
    document.body.classList.toggle('lyr', on);
    const noneText = { instrumental: 'Instrumental', plain: 'No synced lyrics for this song', none: 'No lyrics for this song', error: 'Lyrics unavailable right now' }[S.lyr.status];
    const showNone = !!(want && S.cur && noneText && (S.started || S.playing));
    $('#lyrNone').textContent = noneText || '';
    document.body.classList.toggle('nolyr', false); // no "no lyrics" pill: the cards just stay up
    $('#bLyrics').classList.toggle('on', want);
    if (!on) { $('#lyrHost').innerHTML = ''; document.body.classList.remove('lyrq'); }
    else document.body.classList.add('lyrq');
    S.lyr.idx = -2;
    // no clip cut on the switch: the stage grade darkens whatever clip is up; later clips come from the dark pool
  }
  function toggleLyrics() {
    // lyrics wanted but the cards are showing (mouse peek): the button brings the lyrics back, it doesn't turn them off
    if (lyricsWanted() && peekOn) { clearTimeout(peekT); setPeek(false); return; }
    S.lyricsPref = !lyricsWanted(); applyLyricsMode();
  }
  $('#bLyrics').addEventListener('click', toggleLyrics);

  // sync offset (seconds): [ and ] nudge it 50 ms, saved. Positive = words come earlier.
  // Default +320 ms: the YouTube iframe clock reports late. New key so the new default applies over an old saved value.
  let lyrOffset = parseFloat(localStorage.getItem('np.lyrOffset2') || '0.32') || 0;
  function nudgeOffset(d) {
    lyrOffset = Math.round((lyrOffset + d) * 100) / 100; localStorage.setItem('np.lyrOffset2', lyrOffset);
    msg('Lyrics ' + (lyrOffset >= 0 ? '+' : '') + Math.round(lyrOffset * 1000) + ' ms', 1000);
    S.lyr.idx = -2;
  }
  let curLine = null; // { onsets[] per word, landed, land(k, instant, hit), leave(), end, exitAt }
  function syncLyrics(t0) {
    if (!document.body.classList.contains('lyr')) return;
    const t = t0 + lyrOffset;
    const L = S.lyr.lines; let i = -1;
    // a line takes the stage LEAD early, so its first word can fly in and hit on the vocal like the others
    const LEAD = 0.16;
    for (let k = 0; k < L.length; k++) { if (L[k].t - LEAD <= t) i = k; else break; }
    if (i !== S.lyr.idx) {
      const jumped = S.lyr.idx === -2 || Math.abs(i - S.lyr.idx) > 1;
      S.lyr.idx = i;
      curLine = i >= 0 ? showLine(L[i], L[i + 1] ? L[i + 1].t : L[i].t + 4, i) : (showLine(null), null);
      if (curLine) curLine.jumped = jumped;
    }
    // a finished line leaves the stage on its own (4 s past its last word at most)
    if (curLine && t > curLine.end) { showLine(null); curLine = null; }
    // Scene switch with hysteresis: the lyric stage stays up until nobody has sung for 4 s, comes back 0.9 s
    // before the next sung line (so the light is up when the first word lands), and never drops for a short gap.
    let pi = i; while (pi >= 0 && !lineSung(L[pi])) pi--;
    let ni = i + 1; while (ni < L.length && !lineSung(L[ni])) ni++;
    const prevEnd = pi >= 0 ? lineLast(L, pi) + 4 : -1e9, nextIn = ni < L.length ? L[ni].t - 0.9 : 1e9;
    const quiet = peekOn || !(t < prevEnd || t >= nextIn || (pi >= 0 && nextIn - prevEnd < 2.5));
    if (document.body.classList.contains('lyrq') !== quiet) document.body.classList.toggle('lyrq', quiet);
    if (!curLine) return;
    // land every word whose onset has passed. A word starts flying LEAD early: the row's move peaks ~0.15 s in,
    // so the visible impact sits on the vocal, not after it.
    let k = -1; for (let m = 0; m < curLine.onsets.length; m++) if (curLine.onsets[m] - LEAD <= t) k = m;
    if (k > curLine.landed) {
      const instant = curLine.jumped && t - curLine.onsets[k] > 0.4;
      // several words due in one frame (a stall): the skipped ones are set in place at once, committed, then the last one flies
      if (k > curLine.landed + 1) { for (let m = curLine.landed + 1; m < k; m++) curLine.land(m, true, false); void $('#lyrHost').offsetWidth; }
      curLine.land(k, instant && k > 0, !instant || k === curLine.landed + 1);
      curLine.landed = k; curLine.jumped = false;
    }
    // the line clears the stage just before the next one starts, so two lines are never up together
    if (!curLine.left && t >= curLine.exitAt) curLine.leave();
  }
  // per-word onsets: real word stamps if lrclib has them, else spread by syllables over the sung part of the gap
  function syll(w) { const m = w.toLowerCase().replace(/[^a-z]/g, '').replace(/e$/, '').match(/[aeiouy]+/g); return Math.max(1, m ? m.length : 1); }
  function wordOnsets(line, words, tEnd) {
    // every word must land before the next line takes the stage (it arrives 0.16 s early): squeeze late onsets in
    const fit = (o) => {
      const lim = tEnd - 0.26, last = o[o.length - 1];
      if (o.length > 1 && last > lim && lim > line.t) { const f = (lim - o[0]) / Math.max(0.001, last - o[0]); o = o.map((v) => o[0] + (v - o[0]) * Math.max(0, f)); }
      for (let k = 1; k < o.length; k++) if (o[k] < o[k - 1]) o[k] = o[k - 1];
      return o;
    };
    if (line.words && line.words.length === words.length) return fit(line.words.map((x) => x.t));
    const gap = Math.max(0.4, tEnd - line.t);
    const wts = words.map((w) => syll(w) + 0.35);
    const total = wts.reduce((a, b) => a + b, 0);
    // sung span kept tight (~0.17 s per syllable-ish, at most 80% of the gap) so late words never trail the voice
    const span = Math.min(gap * 0.8, total * 0.17 + 0.08);
    const out = []; let acc = 0;
    for (let k = 0; k < words.length; k++) { out.push(line.t + span * (acc / total)); acc += wts[k]; }
    return fit(out);
  }

  const lineSung = (l) => !!l && /[\p{L}\p{N}]/u.test(l.text || '');
  function lineWords(line) {
    if (line._w) return line._w;
    const raw = String(line.text || '').trim().replace(/[(),.!?"]/g, ' ').split(/\s+/).filter(Boolean);
    return (line._w = { raw, words: raw.map((w) => w.toLowerCase()) });
  }
  // when the last word of line i starts
  function lineLast(L, i) {
    const l = L[i]; if (l._lo != null) return l._lo;
    const o = wordOnsets(l, lineWords(l).words, L[i + 1] ? L[i + 1].t : l.t + 4);
    return (l._lo = o.length ? o[o.length - 1] : l.t);
  }

  // ---- lyric font per song: five chunky display faces (all local Mac fonts, subset into app/fonts).
  // A song keeps its face for good: vibe words in the title/artist pick first, else a hash of the track id.
  const LFONTS = { round: 'NP Rounded', impact: 'NP Impact', serif: 'NP Slab', wide: 'NP Wide', futura: 'NP Geo', chalk: 'L Chalk', marker: 'L Marker' };
  const HAND = new Set(['chalk', 'marker']);
  const LFKEYS = Object.keys(LFONTS);
  function fontFor(t) {
    const force = params.get('lfont'); if (force && LFONTS[force]) return force;
    const title = String(t.title || ''), s = (title + ' ' + (t.artist || '')).toLowerCase();
    const letters = title.replace(/[^\p{L}]/gu, '');
    if (letters.length >= 6 && title === title.toUpperCase() && /\s/.test(title.trim())) return 'impact';  // SHOUTED TITLES
    if (/\b(rock|metal|punk|riot|rage)\b/.test(s)) return 'impact';
    let hh = 0; for (const ch of String(t.id || title)) hh = (hh * 31 + ch.charCodeAt(0)) >>> 0;
    if (/\b(lil|yung|young|baby|kodak|juice|wrld|gang|thug|savage|uzi|carti|trap|freestyle|drill|opps?|xxxtentacion|nba|youngboy|future|21|travis|scott|toxic|demons?|grave|lean)\b/.test(s)) return hh % 2 ? 'chalk' : 'marker'; // rap / grunge = hand-drawn
    if (/\b(remix|mix|rework|edit|dub|dj|club|techno|house)\b/.test(s)) return 'wide';                    // club / electronic
    if (/\b(amor|cumbia|corazon|corazón|del|de la|el|la|que|pa|mi|tu)\b/.test(s)) return 'serif';          // latin / romantic
    let h = 2166136261; const id = String(t.id || title);
    for (let k = 0; k < id.length; k++) { h ^= id.charCodeAt(k); h = Math.imul(h, 16777619); }
    return LFKEYS[(h >>> 0) % LFKEYS.length];
  }
  function applyLyrFont(t) { const f = t ? fontFor(t) : 'round'; if (document.body.dataset.lfont !== f) document.body.dataset.lfont = f; document.body.classList.toggle('hand', HAND.has(f)); }

  // ---- doodles: hand-drawn scribbles in the song colour, drawn around each new line (hand-drawn songs only)
  const DOODLES = [
    'M50 6 L53 38 M50 94 L47 62 M6 50 L38 47 M94 50 L62 53 M18 18 L39 39 M82 82 L61 61 M82 16 L61 39 M18 84 L39 61', // starburst
    'M30 22 C60 5 92 30 84 58 C76 86 30 92 16 66 C4 44 26 18 56 16 C70 15 80 22 84 30',                                 // circled
    'M8 72 C30 42 55 30 84 34 M70 20 L86 34 L70 48',                                                                      // arrow
    'M18 18 L44 44 M44 18 L18 44 M58 58 L84 84 M84 58 L58 84',                                                            // x x
    'M50 8 L61 37 L92 39 L68 58 L77 90 L50 71 L23 90 L32 58 L8 39 L39 37 Z',                                              // star
    'M6 56 C18 36 28 76 40 56 C52 36 62 76 74 56 C82 44 90 52 96 56',                                                     // squiggle
    'M14 72 L20 30 L37 52 L50 20 L63 52 L80 30 L86 72 Z',                                                                 // crown
    'M50 8 C52 40 60 48 92 50 C60 52 52 60 50 92 C48 60 40 52 8 50 C40 48 48 40 50 8 Z',                                  // sparkle
    'M20 30 L26 30 M74 30 L80 30 M18 62 C34 82 66 82 82 62',                                                              // smile
    'M12 50 C12 20 50 20 50 46 C50 20 88 20 88 50 C88 72 60 84 50 94 C40 84 12 72 12 50 Z',                              // heart
  ];
  function doodle(seed) {
    const box = $('#doodles'); if (!box || !document.body.classList.contains('hand')) return;
    box.querySelectorAll('svg').forEach((d) => { d.classList.add('out'); setTimeout(() => d.remove(), 400); });
    let r = seed * 9301 + 49297; const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
    const n = 1 + (rnd() < .55 ? 1 : 0), sides = rnd() < .5 ? [-1, 1] : [1, -1];
    for (let k = 0; k < n; k++) {
      const side = sides[k], sz = 90 + rnd() * 80;
      const x = side < 0 ? 640 + rnd() * 110 : 1180 + rnd() * 130, y = 420 + rnd() * 260;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('width', sz); svg.setAttribute('height', sz);
      svg.style.left = (x - sz / 2).toFixed(0) + 'px'; svg.style.top = (y - sz / 2).toFixed(0) + 'px';
      svg.style.rotate = ((rnd() * 2 - 1) * 24).toFixed(0) + 'deg';
      svg.style.setProperty('--dd', (.45 + rnd() * .3).toFixed(2) + 's');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', DOODLES[Math.floor(rnd() * DOODLES.length)]); p.setAttribute('pathLength', '1');
      p.style.animationDelay = (k * .18 + .12).toFixed(2) + 's';
      svg.appendChild(p); box.appendChild(svg);
    }
  }
  // ---- edge style per song (// about 1 in 3 songs keeps the aurora glow; the rest get hand-drawn doodles around the screen edges in the song colour,
  // a fresh set drawn on every ~7 s. Same song, same style.
  const INK_SPOTS = [[150,150],[1770,150],[110,540],[1810,540],[230,960],[1690,960],[560,90],[1360,90]];
  let inkTimer = 0, inkSeed = 0;
  function edgeStyle(t) {
    clearInterval(inkTimer); const box = $('#edgeInk'); if (!box) return; box.innerHTML = '';
    let h = 7; for (const ch of String(t.id || t.title)) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
    // doodles were corny  about 1 in 3 songs swaps the edge glow for the sweeping stage light beams instead
    document.body.classList.remove('edge-ink');
    document.body.classList.remove('edge-beams');
    document.body.classList.toggle('edge-waves', h % 2 === 0); // half the songs: sound waves, the rest: the aurora glow
  }
  function drawInk() {
    const box = $('#edgeInk'); if (!box) return;
    box.querySelectorAll('svg').forEach((d) => { d.classList.add('out'); setTimeout(() => d.remove(), 500); });
    let r = (inkSeed = (inkSeed * 9301 + 49297) % 233280); const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
    const spots = INK_SPOTS.slice().sort(() => rnd() - .5).slice(0, 4 + Math.floor(rnd() * 2));
    spots.forEach(([x, y], k) => {
      const sz = 110 + rnd() * 80;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('width', sz); svg.setAttribute('height', sz);
      svg.style.left = (x - sz / 2 + (rnd() * 2 - 1) * 40).toFixed(0) + 'px'; svg.style.top = (y - sz / 2 + (rnd() * 2 - 1) * 30).toFixed(0) + 'px';
      svg.style.rotate = ((rnd() * 2 - 1) * 28).toFixed(0) + 'deg';
      svg.style.setProperty('--dd', (.55 + rnd() * .35).toFixed(2) + 's');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', DOODLES[Math.floor(rnd() * DOODLES.length)]); p.setAttribute('pathLength', '1');
      p.style.animationDelay = (k * .22 + .1).toFixed(2) + 's';
      svg.appendChild(p); box.appendChild(svg);
    });
  }
  if (document.fonts && document.fonts.load) LFKEYS.forEach((k) => { document.fonts.load(`900 80px "${LFONTS[k]}"`).catch(() => {}); });
  // real metrics of the current face: line-box height and where the baseline sits in it (measured once per font)
  const lfMetrics = {};
  function fontMetrics(host) {
    const key = document.body.dataset.lfont || 'round';
    if (lfMetrics[key]) return lfMetrics[key];
    const p = document.createElement('div'); p.className = 'lline'; p.style.visibility = 'hidden';
    p.innerHTML = '<div class="sway"><div class="row-w"><span class="w on">x<i style="display:inline-block;width:0;height:0"></i></span></div></div>';
    host.appendChild(p);
    const w = p.querySelector('.w'), i = p.querySelector('i');
    const m = { H: w.offsetHeight || 170, base: (i.offsetTop - w.offsetTop) || 128 };
    p.remove();
    let ready = true; try { ready = document.fonts.check(`900 80px "${LFONTS[key]}"`); } catch (_) {}
    if (ready) lfMetrics[key] = m;
    return m;
  }

  // ---- emphasis: 1 word a line (2 on long lines) gets the song's colour. Content words only; title words,
  // hook words (repeated across the song), long / many-syllable words and the line's last word score highest.
  const STOP = new Set(("a an the and or but if so of to in on at by for from with as is are was were be been am do does did " +
    "i i'm i'd i'll i've me my mine we we'd we'll we're our us you you're you'd you'll your he he's she she's it it's its they they're them their " +
    "this that these those there here then than when what who how why where which not no nor yes oh ooh ah uh mm hey yeah ya na la " +
    "can can't could would should will won't don't didn't doesn't ain't isn't wasn't have has had get got gonna wanna gotta just all any some " +
    "out up down off over into now too very more much one only ever never still let like about cause 'cause been being say says said go going " +
    "de la el los las un una y en que por con para mi tu te se lo es si al del").split(' '));
  const wkey = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  function lyrMeta() {
    if (S.lyr.meta) return S.lyr.meta;
    const df = new Map();
    S.lyr.lines.forEach((l) => { new Set(String(l.text || '').split(/\s+/).map(wkey).filter(Boolean)).forEach((w) => df.set(w, (df.get(w) || 0) + 1)); });
    const title = new Set(norm(S.cur ? S.cur.title : '').split(' ').filter((w) => w.length >= 3 && !STOP.has(w)));
    return (S.lyr.meta = { df, title, n: S.lyr.lines.length });
  }
  function pickEmphasis(words, raw) {
    const meta = lyrMeta(), n = words.length, sc = [];
    const shout = raw.join('').replace(/[^\p{L}]/gu, ''); const allCaps = shout && shout === shout.toUpperCase();
    for (let k = 0; k < n; k++) {
      const w = wkey(words[k]); const isTitle = meta.title.has(w);
      if (!w || /^\d+$/.test(w) || ((STOP.has(w) || w.length < 3) && !isTitle)) { sc.push(-1); continue; }
      const df = meta.df.get(w) || 1;
      let s = Math.min(w.length, 9) * .5 + syll(w) * .9;
      if (isTitle) s += 5;
      if (df >= 3) s += Math.min(df, 6) * .35;                                   // hook / chorus word
      if (k === n - 1) s += 1.5;                                                 // the line lands on it
      if (!allCaps && raw[k].length > 2 && raw[k] === raw[k].toUpperCase() && /\p{L}/u.test(raw[k])) s += 1.5;
      sc.push(s);
    }
    const order = sc.map((s, k) => [s, k]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]);
    const out = new Set(); if (!order.length) return out;
    const [top, tk] = order[0];
    if (n === 1 && !(meta.title.has(wkey(words[0])) || (meta.df.get(wkey(words[0])) || 0) >= 3)) return out; // "uh-huh" stays white
    out.add(tk);
    if (n >= 8) { const second = order.find((x) => Math.abs(x[1] - tk) >= 3 && x[0] >= top * .72); if (second) out.add(second[1]); }
    return out;
  }

  // Lyrics v3. Every line is a short stack on a lit stage: the newest row sits on the floor line, full size and
  // brightest; the two rows before it step up, shrink, tilt back and dim; anything older is gone. Rows are measured
  // (real width / height / baseline) and scaled to fit, so they can never touch each other, the clock or the bar.
  // Fast lines group 2-3 words on a row; each word still pops on its own beat. Every line picks one of four entrances.
  const L_MAXW = 720;      // widest a row may be (stage px)
  const L_BASE = 136;      // baseline of the newest row, px below the #lyrics anchor (57% => y ~752 at 1080)
  const L_TOP = -250;      // nothing may rise above this (clock digits end ~y 335 => -281)
  const L_SC = [1, .74, .56], L_OP = [1, .52, .26];
  const wordTimers = [];
  function leaveLine(el) { if (el.classList.contains('out')) return; el.classList.add('out'); setTimeout(() => el.remove(), 330); }
  function showLine(line, tEnd, li = 0) {
    const host = $('#lyrHost');
    wordTimers.splice(0).forEach(clearTimeout);
    // a line already leaving finishes its own exit (it started early enough to be clear before these words land)
    host.querySelectorAll('.lline').forEach(leaveLine);
    const text = ((line && line.text) || '').trim(); if (!text || !/[\p{L}\p{N}]/u.test(text)) return null; // ♪ markers show nothing
    const { raw, words } = lineWords(line);
    if (!words.length) return null;
    const on = wordOnsets(line, words, tEnd);
    const ems = pickEmphasis(words, raw);
    // a comma / full stop in the lyric ends a row: words never group across a phrase break
    const brk = new Set(); { let wi = -1; (text.match(/[^\s(),.!?"]+|[,.!?]/g) || []).forEach((tk) => { if (/^[,.!?]$/.test(tk)) brk.add(wi); else { wi++; if (/[;:]$/.test(tk)) brk.add(wi); } }); }
    // rows: one word per row when there is time; quick words share a row (max 3 words / 12 letters) so a row
    // never flashes by in under ~0.4 s. An emphasised word closes its row and only rides with a tiny lead-in.
    const rows = []; let cur = null, chars = 0;
    for (let k = 0; k < words.length; k++) {
      const w = words[k], len = w.length;
      let join = false;
      if (cur && cur.length < 3 && !ems.has(cur[cur.length - 1]) && !brk.has(k - 1) && chars + len + 1 <= 12) {
        const dur = on[k] - on[cur[0]];
        const tiny = cur.every((j) => words[j].length <= 2);
        const tail = k === words.length - 1 && len <= 3;
        join = dur < 0.4 || tiny || tail;
        if (ems.has(k) && chars > 4) join = false;
      }
      if (join) { cur.push(k); chars += len + 1; } else { cur = [k]; rows.push(cur); chars = len; }
    }
    const rowOf = []; rows.forEach((r, m) => r.forEach((k) => { rowOf[k] = m; }));
    const seed = (li * 7 + Math.round((line.t || 0) * 3)) >>> 0;
    doodle(seed + 1);
    const side = li % 2 ? 1 : -1;                         // every line tilts / enters from a different side
    const style = ['rise', 'depth', 'slide', 'flap'][seed % 4];
    const el = document.createElement('div'); el.className = 'lline';
    el.style.setProperty('--ty', side * (5 + seed % 6) + 'deg'); el.style.setProperty('--tz', -side * (1 + seed % 3) + 'deg');
    const wHtml = (k, plain) => {
      const em = ems.has(k), w = words[k];
      const inner = em && !plain ? [...w].map((c, i) => `<i class="c" style="--i:${i}" data-c="${esc(c)}">${esc(c)}</i>`).join('') : esc(w);
      return `<span class="w${em ? ' em' : ''}">${inner}</span>`;
    };
    el.innerHTML = '<div class="sway">' + rows.map((r) =>
      `<div class="row-w">${r.map((k) => wHtml(k)).join('')}</div><div class="row-r" aria-hidden="true">${r.map((k) => wHtml(k, true)).join('')}</div>`).join('') + '</div>';
    host.appendChild(el);
    const rowEls = [...el.querySelectorAll('.row-w')], reflEls = [...el.querySelectorAll('.row-r')];
    const wordEls = [], reflW = [];
    rowEls.forEach((rw, m) => { const a = rw.querySelectorAll('.w'), b = reflEls[m].querySelectorAll('.w'); rows[m].forEach((k, j) => { wordEls[k] = a[j]; reflW[k] = b[j]; }); });
    // one layout read per line: the real size of every row, then a scale that makes it fit the stage width
    const fm = fontMetrics(host);
    const dim = rowEls.map((rw) => { const w = rw.offsetWidth || 1, h = rw.offsetHeight || fm.H; return { w, h, f: Math.min(1, L_MAXW / w), base: fm.base * h / fm.H, x: 0 }; });
    // right edge of every word inside its row: a part-sung row is centred on the words that have landed
    const wRight = wordEls.map((w) => w.offsetLeft + w.offsetWidth);
    const C = ' translate(-50%, -50%)';
    // where row m sits when row k is the newest: stacked by real heights, clamped under the clock
    const slots = (k) => {
      let sc = L_SC.slice(), out;
      for (let pass = 0; pass < 2; pass++) {
        out = []; let prev = null;
        for (let b = 0; b < 3 && k - b >= 0; b++) {
          const d = dim[k - b], s = d.f * sc[b], hh = d.h * s;
          const c = b === 0 ? L_BASE - (d.base - d.h / 2) * s : prev.c - (prev.hh + hh) / 2;
          out.push(prev = { c, s, hh });
        }
        const top = prev.c - prev.hh / 2;
        if (top >= L_TOP) break;
        const bottom = out[0].c + out[0].hh / 2, g = (bottom - L_TOP) / (bottom - top);
        sc = sc.map((v) => v * g);
      }
      return out;
    };
    // where a row starts its flight: always below the newest slot (the stack moves up and out of its way), small
    // or edge-on, so it never crosses a visible row; four styles, one per line
    const far = (m) => {
      const d = dim[m], c = L_BASE - (d.base - d.h / 2) * d.f, f = d.f;
      // starts sit above the floor ring (never rising through it) and stay invisible for the first 40 ms
      if (style === 'depth') return `translate3d(${side * 40}px, ${(c - 40).toFixed(0)}px, -900px) rotateX(24deg) scale(${f.toFixed(3)})`;
      if (style === 'slide') return `translate3d(${side * 220}px, ${(c + 50).toFixed(0)}px, -200px) rotateY(${-side * 66}deg) rotateX(-58deg) scale(${(f * .7).toFixed(3)})`;
      if (style === 'flap') return `translate3d(0, ${(c + 56).toFixed(0)}px, 0) rotateX(-86deg) scale(${f.toFixed(3)})`;
      return `translate3d(0, ${(c + 56).toFixed(0)}px, -280px) rotateX(-74deg) scale(${(f * .7).toFixed(3)})`;
    };
    rowEls.forEach((rw, m) => { rw.style.transform = far(m) + C; });
    void getComputedStyle(rowEls[0]).opacity; // commit the start pose, or the first row would pop in without its flight
    const place = (k, instant) => {
      const sl = slots(k);
      rowEls.forEach((rw, m) => {
        if (m > k) return;
        const back = k - m; rw.classList.toggle('instant', !!instant); rw.classList.toggle('old', back > 0);
        const rf = reflEls[m]; rf.classList.toggle('instant', !!instant);
        if (back < 3) {
          const p = sl[back];
          rw.style.transform = `translate3d(${(dim[m].x * p.s).toFixed(1)}px, ${p.c.toFixed(1)}px, 0) rotateX(${back * 11}deg) scale(${p.s.toFixed(3)})` + C;
          rw.style.opacity = L_OP[back];
          rw.dataset.gone = '';
        } else if (!rw.dataset.gone) {                     // older than the cap: one more step up, invisible
          const p = sl[2];
          rw.style.transform = `translate3d(0, ${(p.c - p.hh * .8).toFixed(1)}px, 0) rotateX(30deg) scale(${(p.s * .8).toFixed(3)})` + C;
          rw.style.opacity = 0; rw.dataset.gone = '1';
        }
        // glossy floor: the newest row is mirrored under the floor line
        if (back === 0) {
          const d = dim[m], p = sl[0], ry = .4;
          rf.style.transform = `translate3d(${(d.x * p.s).toFixed(1)}px, ${(L_BASE + 12 + (d.base - d.h / 2) * p.s * ry).toFixed(1)}px, 0) scale(${p.s.toFixed(3)}, ${(-p.s * ry).toFixed(3)})` + C;
          rf.classList.add('live'); rf.style.opacity = 1;
        } else { rf.classList.remove('live'); rf.style.opacity = 0; }
      });
    };
    let curRow = -1;
    const land = (k, instant, doHit) => {
      const m = rowOf[k], w = wordEls[k]; if (!w) return;
      const x = (dim[m].w - wRight[k]) / 2;                // shift so the landed words sit centred
      if (m !== curRow || Math.abs(x - dim[m].x) > .5) { curRow = m; dim[m].x = x; place(m, instant); }
      w.classList.add('on'); reflW[k].classList.add('on');
      if (!doHit) return;
      w.classList.remove('hit'); void w.offsetWidth; w.classList.add('hit');
      const em = ems.has(k);
      wordTimers.push(setTimeout(() => sparks(w, em), 160));
      wordTimers.push(setTimeout(() => { poolPulse(em); pulse(150); cameraKick(); }, 90));
    };
    // a line stays up until the next one, but never more than 4 s past its last word
    const last = on[on.length - 1];
    const end = Math.min(tEnd, last + 4);
    const api = { onsets: on, landed: -1, land, end, left: false, exitAt: Math.max(last + 0.18, tEnd - 0.46), leave() { api.left = true; leaveLine(el); } };
    return api;
  }
  function cameraKick() {
    const h = $('#lyrics'); h.classList.remove('kick'); void h.offsetWidth; h.classList.add('kick');
  }
  function poolPulse(big) {
    const sl = $('#stageLight'); sl.classList.remove('beat', 'beat2'); void sl.offsetWidth; sl.classList.add(big ? 'beat2' : 'beat');
  }
  // sparks burst where a word lands, then drift up (in the song's colour on emphasised words)
  function sparks(w, em) {
    const box = $('#particles'); if (!box || !document.body.classList.contains('lyr') || !w.isConnected) return;
    const s = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s')) || 1;
    const r = w.getBoundingClientRect(), hb = box.getBoundingClientRect();
    const cx = (r.left + r.width / 2 - hb.left) / s, cy = (r.top + r.height * .7 - hb.top) / s;
    const half = r.width / s / 2;
    for (let k = 0, n = em ? 20 : 10; k < n; k++) {
      const p = document.createElement('i'); if (em) p.className = 'acc';
      const x = Math.max(620, Math.min(1300, cx + (Math.random() * 2 - 1) * half)), y = cy + (Math.random() * 30 - 10);
      p.style.left = x + 'px'; p.style.top = y + 'px';
      p.style.setProperty('--dx', ((Math.random() * 2 - 1) * 70).toFixed(0) + 'px');
      p.style.setProperty('--dy', (-(120 + Math.random() * 200)).toFixed(0) + 'px');
      p.style.setProperty('--dur', (1.6 + Math.random() * 1.8).toFixed(2) + 's');
      p.style.setProperty('--dl', (Math.random() * .25).toFixed(2) + 's');
      const sz = (1.5 + Math.random() * 3).toFixed(1); p.style.width = p.style.height = sz + 'px';
      box.appendChild(p);
      setTimeout(() => p.remove(), 4200);
    }
  }


  // ------------------------------------------------------------------ song colour
  // picks the most vivid colour from the album art; the whole app is themed with it
  function artColor(url) {
    return new Promise((res) => {
      const img = new Image(); img.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = c.height = 32;
          const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 32, 32);
          const d = x.getImageData(0, 0, 32, 32).data; const bins = new Map();
          for (let i = 0; i < d.length; i += 4) {
            const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
            if (mx < .18 || sat < .25) continue;
            let h = 0; const dd = mx - mn;
            if (mx === r) h = ((g - b) / dd) % 6; else if (mx === g) h = (b - r) / dd + 2; else h = (r - g) / dd + 4;
            h = (h * 60 + 360) % 360; const key = Math.round(h / 15) % 24;
            const e = bins.get(key) || { w: 0, x: 0, y: 0 }; const w = sat * mx; e.w += w; e.x += Math.cos(h * Math.PI / 180) * w; e.y += Math.sin(h * Math.PI / 180) * w; bins.set(key, e); // circular mean: reds either side of 0 deg must not average to cyan
          }
          let best = null; bins.forEach((e) => { if (!best || e.w > best.w) best = e; });
          if (!best || best.w < .8) return res(null); // greyscale art
          res(hsv((Math.atan2(best.y, best.x) * 180 / Math.PI + 360) % 360, 1, 1));
        } catch (_) { res(null); }
      };
      img.onerror = () => res(null); img.src = url;
    });
  }
  function hsv(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  }
  let themeFor_n = 0;
  async function themeFor(t, themeOnly) {
    if (!t) return;
    const my = ++themeFor_n; const u = art(t); if (!u) return;
    const vivid = await artColor(u);
    if (my !== themeFor_n) return;
    const hex = vivid || 'D9DDE8'; // black-and-white art: silver app...
    setTheme(hex);
  }
  // the whole app (cards, centre glow, edge aurora) takes the song's colour
  function setTheme(hex) {
    const n = parseInt(hex, 16), rgb = [n >> 16 & 255, n >> 8 & 255, n & 255];
    const mix = (c, k, w) => c.map((v) => Math.round(v * (1 - w) + k * w)).join(', ');
    const R = document.documentElement.style;
    R.setProperty('--acc', mix(rgb, 255, .12)); R.setProperty('--accd', mix(rgb, 0, .42)); R.setProperty('--accl', mix(rgb, 255, .6)); R.setProperty('--acch', mix(rgb, 255, .3)); // edge glow: true song colour (: hue-rotate made red come out salmon)
    const [r, g, b] = rgb.map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = d ? (mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 : 205;
    h = (h + 360) % 360;
    // the aurora is drawn cyan (~205deg); rotate it to the song's hue the short way round
    let dh = h - 205; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hue')) || 0;
    while (dh - cur > 180) dh -= 360; while (dh - cur < -180) dh += 360;
    R.setProperty('--hue', dh.toFixed(0) + 'deg');
    R.setProperty('--rimsat', d / (mx || 1) < .2 ? '.12' : '1');
    // emphasis colour for lyric words: the song colour, lifted until it reads on the dark stage; greyscale art = chrome
    const mono = d / (mx || 1) < .2; document.body.classList.toggle('mono', mono);
    let em = rgb.slice(); const lum = (c) => (.2126 * c[0] + .7152 * c[1] + .0722 * c[2]) / 255;
    for (let k = 0; k < 12 && lum(em) < .46; k++) em = em.map((v) => Math.round(v + (255 - v) * .14));
    if (mono) em = [255, 255, 255];
    // rich clock colour: the song hue pushed to full saturation, kept bright (: clock looked washed out)
    { const mxv = Math.max(...rgb), mnv = Math.min(...rgb); let rich = mono ? [235, 238, 245] : rgb.map((v) => Math.round(mxv === mnv ? v : (v - mnv) / (mxv - mnv) * 255));
      if (!mono && lum(rich) < .3) rich = rich.map((v) => Math.round(v + (255 - v) * .22));
      R.setProperty('--rich', rich.join(', ')); R.setProperty('--richhi', mix(rich, 255, .45)); R.setProperty('--richlo', mix(rich, 0, .14)); }
    R.setProperty('--em', em.join(', ')); R.setProperty('--em2', mix(em, 0, .34)); R.setProperty('--em3', mix(em, 0, .6));
  }


  // ------------------------------------------------------------------ queue
  function renderQueue() {
    const l = $('#qList');
    if (!S.queue.length) { l.innerHTML = '<div class="q-empty">Nothing queued. Shift+Enter in search adds a song.</div>'; return; }
    l.innerHTML = S.queue.map((t, i) => `<div class="row" data-i="${i}"><img src="${esc(art(t))}" alt=""><div class="rt"><div class="r1">${esc(t.title)}</div><div class="r2">${esc(t.artist)}</div></div><button class="x" data-x="${i}" title="Remove">×</button></div>`).join('');
    l.querySelectorAll('.row').forEach((r) => r.addEventListener('click', (e) => {
      const i = +r.dataset.i;
      if (e.target.dataset.x !== undefined) { S.queue.splice(i, 1); renderQueue(); saveState(); return; }
      const t = S.queue.splice(i, 1)[0]; renderQueue(); saveState(); play(t);
    }));
  }
  $('#bQueue').addEventListener('click', (e) => { e.stopPropagation(); const q = $('#queue'); q.classList.toggle('on'); $('#bQueue').classList.toggle('on', q.classList.contains('on')); renderQueue(); });
  $('#qClear').addEventListener('click', () => { S.queue = []; renderQueue(); saveState(); });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#queue') && !e.target.closest('#bQueue')) { $('#queue').classList.remove('on'); $('#bQueue').classList.remove('on'); }
  });

  // ------------------------------------------------------------------ search palette
  const pal = $('#palette'), inp = $('#palInput'), res = $('#palRes');
  let sReq = 0, sTimer = 0, sResults = [], sSel = 0, sState = 'idle'; // idle | loading | ready | empty | failed
  function openPal() { pal.classList.add('on'); pal.setAttribute('aria-hidden', 'false'); setTimeout(() => { inp.focus(); inp.select(); }, 30); }
  function closePal() { invalidateSearch(); pal.classList.remove('on'); pal.setAttribute('aria-hidden', 'true'); inp.blur(); }
  $('#uSearch').addEventListener('click', openPal);
  $('#palScrim').addEventListener('click', closePal);
  function renderRes() {
    res.innerHTML = sResults.map((t, i) => `
      <div class="pr${i === sSel ? ' sel' : ''}" data-i="${i}" style="--pd:${i * 28}ms">
        <img src="${esc(art(t))}" alt="">
        <div class="pt"><div class="p1">${esc(t.title)}</div><div class="p2">${esc([t.artist, t.album].filter(Boolean).join(' · '))}</div></div>
        <div class="pd">${t.duration ? fmt(t.duration) : ''}</div>
        <button class="padd" data-add="${i}" title="Add to queue"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      </div>`).join('');
    res.querySelectorAll('.pr').forEach((r) => {
      r.addEventListener('mouseenter', () => { sSel = +r.dataset.i; res.querySelectorAll('.pr').forEach((x, k) => x.classList.toggle('sel', k === sSel)); });
      r.addEventListener('click', (e) => { const i = +r.dataset.i; if (sState !== 'ready' || !sResults[i]) return; if (e.target.closest('[data-add]')) addQueue(sResults[i]); else choose(i); });
    });
  }
  function addQueue(t) { S.queue.push(t); renderQueue(); saveState(); msg(`Added “${t.title}” to the queue`, 1600); }
  function choose(i) {
    if (sState !== 'ready') return;
    const t = sResults[i]; if (!t) return;
    flowLike(t); closePal(); play(t);
  }
  // a search fills the carousel with the song + songs LIKE it (YouTube Music radio),
  // not other songs that share its title. Falls back to the plain results if the radio fails.
  let likeReq = 0;
  async function flowLike(t) {
    const my = ++likeReq;
    setFlow([t], 'Songs like ' + t.title, 0);
    try {
      const d = await (await fetch('/api/similar?id=' + encodeURIComponent(t.id))).json();
      if (my !== likeReq) return;
      const list = (d.ok && d.results) || [];
      if (list.length) { setFlow([t, ...list], 'Songs like ' + t.title, 0); return; }
    } catch (e) {}
    if (my === likeReq && sResults.length) setFlow(sResults, 'Search', Math.max(0, sResults.indexOf(t)));
  }
  // any input change (or closing) invalidates in-flight searches; late answers never touch the list or the carousel
  function invalidateSearch() { sReq++; clearTimeout(sTimer); sResults = []; sSel = 0; sState = 'idle'; }
  async function doSearch(q) {
    invalidateSearch();
    const my = sReq; sState = 'loading';
    res.innerHTML = '<div class="pal-state"><i class="sp"></i>Searching YouTube Music…</div>';
    try {
      const r = await fetch('/api/search?q=' + encodeURIComponent(q));
      const d = await r.json();
      if (my !== sReq) return; // stale
      if (!d.ok) throw new Error(d.error || 'failed');
      const list = d.results || [];
      if (!list.length) { sState = 'empty'; res.innerHTML = `<div class="pal-state">No matches for “${esc(q)}”</div>`; return; }
      sResults = list; sSel = 0; sState = 'ready';
      renderRes(); flowLike(sResults[0]);
    } catch (err) {
      if (my !== sReq) return;
      sResults = []; sState = 'failed';
      const why = String(err && err.message) === 'busy' ? 'Search is busy.' : 'Search failed.';
      res.innerHTML = `<div class="pal-state">${why} <button id="retry">Retry</button></div>`;
      $('#retry').addEventListener('click', () => doSearch(q));
    }
  }
  inp.addEventListener('input', () => {
    invalidateSearch(); const q = inp.value.trim();
    if (!q) { res.innerHTML = ''; return; }
    sState = 'loading';
    res.innerHTML = '<div class="pal-state"><i class="sp"></i>Searching YouTube Music…</div>';
    sTimer = setTimeout(() => doSearch(q), 260);
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closePal(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!sResults.length) return;
      sSel = (sSel + (e.key === 'ArrowDown' ? 1 : -1) + sResults.length) % sResults.length;
      res.querySelectorAll('.pr').forEach((x, k) => x.classList.toggle('sel', k === sSel));
      const s = res.querySelector('.pr.sel'); if (s) s.scrollIntoView({ block: 'nearest' });
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (sState !== 'ready' || !sResults.length) return; // nothing to pick while loading or after a failure
      if (e.shiftKey) addQueue(sResults[sSel]); else choose(sSel);
    }
  });

  // ------------------------------------------------------------------ keyboard + misc
  function toggleFS() { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); }
  $('#uFull').addEventListener('click', toggleFS);
  addEventListener('keydown', (e) => {
    const typing = e.target.closest && e.target.closest('input, textarea, [contenteditable]');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); pal.classList.contains('on') ? closePal() : openPal(); return; }
    if (typing) return;
    if (e.key === 'Escape') { closePal(); $('#queue').classList.remove('on'); return; }
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); const dir = e.key === 'ArrowRight' ? 1 : -1;
      if (e.shiftKey) seekTo(curTime() + dir * 5); else goTo(Math.round(target) + dir);
    }
    else if (e.key === 'Enter' && S.flow.length && !lyrUp()) { e.preventDefault(); play(S.flow[Math.round(target)]); }
    else if (e.key.toLowerCase() === 'l') toggleLyrics();
    else if (e.key.toLowerCase() === 'b') requestSwap();
    else if (e.key === '[') nudgeOffset(-0.05);
    else if (e.key === ']') nudgeOffset(0.05);
    else if (e.key.toLowerCase() === 's') toggleShuffle();
    else if (e.key === '/') { e.preventDefault(); openPal(); }
    else if (e.key.toLowerCase() === 'f') toggleFS();
  });

  // first gesture starts the cued track (browsers block autoplay until then)
  // Stays armed until a gesture actually leads to a play request: either the click itself started
  // something (a row, a card, the play button) or we start the cued track. Gestures on search,
  // fullscreen, queue, volume, the video window, or before the player is ready don't use it up.
  const firstGesture = (e) => {
    if (DEMO) return disarm();
    if (e.target.closest && e.target.closest('#palette, #uSearch, #uFull, #uDot, #bQueue, #queue, #vwin, #vol, #prog, #bMute, #bLyrics, #ytmLogo')) return;
    if (e.type === 'keydown' && (e.key === '/' || e.key === 'Escape' || e.key === 'Tab' || e.metaKey || e.ctrlKey || e.altKey
      || /^(Shift|Control|Alt|Meta|f|F|l|L|ArrowLeft|ArrowRight)$/.test(e.key))) return;
    const before = S.attempt;
    setTimeout(() => {
      if (S.attempt !== before || S.started) { disarm(); return; } // the gesture itself made a play request
      if (!S.cur || !ytReady || S.playing) return;               // not eligible yet: stay armed
      if (togglePlay()) disarm();
    }, 0);
  };
  function disarm() { removeEventListener('pointerdown', firstGesture, true); removeEventListener('keydown', firstGesture, true); }
  addEventListener('pointerdown', firstGesture, true); addEventListener('keydown', firstGesture, true);

  // cursor hides after 2 s idle
  let idleT;
  // peek: moving the mouse over the lyric stage fades the cover flow back in; keep still (or leave the
  // stage area) and the lyrics fade back. The words keep landing underneath, so nothing is missed.
  let peekOn = false, peekT = 0;
  let peekFastT = 0;
  function setPeek(on) {
    peekOn = on; document.body.classList.toggle('peek', on);
    // peek in/out uses a quick, delay-free version of the scene move
    document.body.classList.add('peekx'); clearTimeout(peekFastT); peekFastT = setTimeout(() => document.body.classList.remove('peekx'), 700);
  }
  let peekX = -1, peekY = -1;
  addEventListener('pointermove', (e) => {
    if (!document.body.classList.contains('lyr')) { if (peekOn) setPeek(false); return; }
    if (Math.abs(e.clientX - peekX) + Math.abs(e.clientY - peekY) < 4) return;
    peekX = e.clientX; peekY = e.clientY;
    const fx = e.clientX / innerWidth, fy = e.clientY / innerHeight;
    const inStage = fx > .27 && fx < .73 && fy > .3 && fy < .77;
    clearTimeout(peekT);
    if (inStage) { if (!peekOn) setPeek(true); peekT = setTimeout(() => setPeek(false), 1500); }
    else if (peekOn) peekT = setTimeout(() => setPeek(false), 120);
  });
  const wake = () => { document.body.classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => document.body.classList.add('idle'), 2000); };
  addEventListener('pointermove', wake); addEventListener('pointerdown', wake); wake();

  // ------------------------------------------------------------------ boot
  async function boot() {
    let st = {};
    try { st = await api('/api/state'); } catch (_) {}
    S.recent = st.recent || []; S.queue = st.queue || []; S.liked = st.liked || []; S.last = st.last || null;

    async function getLib() {
      for (let k = 0; k < 40; k++) {
        try {
          const d = await api('/api/library');
          if (d.songs && d.songs.length && (d.status === 'ready' || k > 6)) return d.songs;
          if (d.status === 'ready') break;   // no song list of your own: don't wait, start from popular songs
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 500));
      }
      return [];
    }
    S.library = await getLib();
    let flowName = 'Your liked songs';
    if (!S.library.length) {   // first run: a list to scroll through until you search
      try {   // one well-known hit + YouTube Music's radio of songs like it
        const d = await api('/api/search?q=' + encodeURIComponent('Blinding Lights The Weeknd'));
        const seed = d && d.results && d.results[0];
        if (seed) {
          const r = await api('/api/similar?id=' + encodeURIComponent(seed.id));
          S.library = [seed].concat(((r && r.results) || []).filter((x) => x.id !== seed.id));
        }
      } catch (_) {}
      flowName = 'Popular right now';
    }
    S.booted = true;
    renderPanel(); setFlow(S.library, flowName, 0);
    requestAnimationFrame(() => document.body.classList.add('ready'));

    if (DEMO) {
      const pick = params.get('song');
      let t = S.library.find((x) => pick ? norm(x.title).includes(norm(pick)) : /stressed out/i.test(x.title)) || S.library[0];
      if (DEMO === 'home' && !pick) t = S.library[3] || t;
      if (DEMO === 'instrumental') t = S.library.find((x) => pick ? norm(x.title).includes(norm(pick)) : /man o to/i.test(x.title)) || S.library[1];
      if (!t) return;
      select(t); S.started = true; S.confirmed = true; paintNow(); themeFor(t, true);
      const fi = S.flow.findIndex((x) => x.id === t.id); if (fi >= 0) { pos = target = fi; layoutFlow(); }
      if (params.get('toast')) showToast(t);
      if (DEMO === 'home') { setPlaying(true); demoT = (t.duration || 200) * .34; return; }
      setPlaying(true);
      await loadLyrics(t, t.duration);
      if (DEMO === 'instrumental') { S.lyr.status = 'instrumental'; S.lyr.lines = []; applyLyricsMode(); demoT = 95; return; }
      // freeze time ~1.2 s into a punchy line so the pop-in has finished
      const L = S.lyr.lines; const want = params.get('line');
      let li = want ? +want : L.findIndex((l, i) => i > 4 && /[a-z]{3}/i.test(l.text) && l.text.length <= 22);
      if (li < 0) li = 0;
      demoT = (L[li] ? L[li].t : 0) + (params.get('run') ? -0.2 : 1.2);
      if (params.get('pre')) demoT -= +params.get('pre') || 0; // test hook: start this many seconds before the line
      if (params.get('run')) { let last = performance.now(); const adv = (now) => { demoT += (now - last) / 1000; last = now; requestAnimationFrame(adv); }; requestAnimationFrame(adv); }
      if (params.get('toast')) showToast(t);
      return;
    }

    loadYT();
    let lastT = S.last || S.library[0];
    if (lastT) {
      const fi = S.flow.findIndex((x) => x.id === lastT.id); if (fi >= 0) { pos = target = fi; layoutFlow(); }
      cue(lastT);
    }
  }
  boot();
})();
