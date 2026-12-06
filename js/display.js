/* The game screen. It only draws what the control panel tells it to. */
(function () {
  const DATA = Engine.prep(window.GAME_DATA);
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('cbf') : null;
  let prev = null, dyeKey = null, rulesKey = null, lastId = null, boardKey = null, xTimer = null, bTimer = null, lastScreen = null;

  /* Screen fit. Normally the 1920x1080 game is centred with black bars.
     Press K to line it up with the real screen: yellow dots pin the 4 corners (so an
     off-centre projector still lands square), blue dots bend the middle of each edge
     (for a screen that droops or bows). Saved in this browser. */
  const WKEY = 'cbf_warp', BKEY = 'cbf_bend', W = 1920, H = 1080, PAD = 140, SNAP = 14;
  const MIDS = [[W / 2, 0], [W / 2, H], [0, H / 2], [W, H / 2]];   // edge centres: top, bottom, left, right
  const HPART = [1, 0, 3, 2], VPART = [2, 3, 0, 1];                 // corner that shares a top/bottom or left/right edge
  let warp = null, bend = null, warpEdit = false, warpSel = 0, handles = [], Hm = null, Hi = null;
  try { warp = JSON.parse(localStorage.getItem(WKEY)); bend = JSON.parse(localStorage.getItem(BKEY)); } catch (e) {}
  if (!Array.isArray(bend) || bend.length !== 4) bend = MIDS.map(() => [0, 0]);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function adj(m) { return [m[4]*m[8]-m[5]*m[7], m[2]*m[7]-m[1]*m[8], m[1]*m[5]-m[2]*m[4], m[5]*m[6]-m[3]*m[8], m[0]*m[8]-m[2]*m[6], m[2]*m[3]-m[0]*m[5], m[3]*m[7]-m[4]*m[6], m[1]*m[6]-m[0]*m[7], m[0]*m[4]-m[1]*m[3]]; }
  function mm(a, b) { const c = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let s = 0; for (let k = 0; k < 3; k++) s += a[3*i+k] * b[3*k+j]; c[3*i+j] = s; } return c; }
  function mv(m, v) { return [m[0]*v[0]+m[1]*v[1]+m[2]*v[2], m[3]*v[0]+m[4]*v[1]+m[5]*v[2], m[6]*v[0]+m[7]*v[1]+m[8]*v[2]]; }
  function basis(p) { const m = [p[0][0], p[1][0], p[2][0], p[0][1], p[1][1], p[2][1], 1, 1, 1]; const v = mv(adj(m), [p[3][0], p[3][1], 1]); return mm(m, [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]]); }
  const proj = (m, p) => { const v = mv(m, [p[0], p[1], 1]); return [v[0] / v[2], v[1] / v[2]]; };

  // Corners in order: top-left, top-right, bottom-left, bottom-right, as fractions of the window.
  function defaultWarp() {
    const s = Math.min(innerWidth / W, innerHeight / H), w = W * s / innerWidth, h = H * s / innerHeight, x = (1 - w) / 2, y = (1 - h) / 2;
    return [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
  }

  // How far a game pixel is pushed by the edge bends: full at each edge centre, nothing at the corners.
  const bump = u => 4 * u * (1 - u);
  function bendAt(x, y) {
    const u = clamp(x / W, 0, 1), v = clamp(y / H, 0, 1);
    const a = [(1 - v) * bump(u), v * bump(u), (1 - u) * bump(v), u * bump(v)];
    let dx = 0, dy = 0;
    for (let k = 0; k < 4; k++) { dx += a[k] * bend[k][0]; dy += a[k] * bend[k][1]; }
    return [dx, dy];
  }
  const isBent = () => bend.some(b => b[0] || b[1]);

  // The bend is drawn with an SVG displacement map on the game: each screen pixel looks up
  // which game pixel belongs there. Built at quarter size and stretched; it is smooth anyway.
  let bendSvg = null, bendQueued = false;
  function buildBend() {
    bendQueued = false;
    const st = $('stage').style;
    if (!warp || !isBent()) { st.filter = ''; return; }
    if (!bendSvg) {
      bendSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      bendSvg.setAttribute('width', '0'); bendSvg.setAttribute('height', '0');
      bendSvg.style.position = 'absolute';
      bendSvg.innerHTML = '<filter id="bendF" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB"' +
        ' x="' + -PAD + '" y="' + -PAD + '" width="' + (W + 2 * PAD) + '" height="' + (H + 2 * PAD) + '">' +
        '<feImage id="bendImg" result="bm" preserveAspectRatio="none" x="' + -PAD + '" y="' + -PAD + '" width="' + (W + 2 * PAD) + '" height="' + (H + 2 * PAD) + '"/>' +
        '<feDisplacementMap id="bendMap" in="SourceGraphic" in2="bm" xChannelSelector="R" yChannelSelector="G"/></filter>';
      document.body.appendChild(bendSvg);
    }
    const cw = (W + 2 * PAD) / 4, ch = (H + 2 * PAD) / 4, sx = (W + 2 * PAD) / cw, sy = (H + 2 * PAD) / ch;
    const pull = new Float32Array(cw * ch * 2);
    let max = 1;
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      const qx = -PAD + (i + 0.5) * sx, qy = -PAD + (j + 0.5) * sy;
      const d1 = bendAt(qx, qy), d2 = bendAt(qx - d1[0], qy - d1[1]);   // undo the push: one refinement step
      const k = (j * cw + i) * 2;
      pull[k] = -d2[0]; pull[k + 1] = -d2[1];
      max = Math.max(max, Math.abs(d2[0]), Math.abs(d2[1]));
    }
    const scale = Math.ceil(max * 2 + 2);
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const cx = cv.getContext('2d'), img = cx.createImageData(cw, ch);
    for (let n = 0; n < cw * ch; n++) {
      img.data[n * 4] = clamp(Math.round((0.5 + pull[n * 2] / scale) * 255), 0, 255);
      img.data[n * 4 + 1] = clamp(Math.round((0.5 + pull[n * 2 + 1] / scale) * 255), 0, 255);
      img.data[n * 4 + 2] = 0; img.data[n * 4 + 3] = 255;
    }
    cx.putImageData(img, 0, 0);
    const url = cv.toDataURL('image/png'), fe = bendSvg.querySelector('#bendImg');
    fe.setAttribute('href', url); fe.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
    bendSvg.querySelector('#bendMap').setAttribute('scale', scale);
    st.filter = 'none'; void $('stage').offsetWidth; st.filter = 'url(#bendF)';
  }
  function queueBend() { if (!bendQueued) { bendQueued = true; requestAnimationFrame(buildBend); } }

  // Where each dot sits on screen, in window pixels. 0-3 corners, 4-7 edge centres.
  function handlePos(i) {
    if (i < 4) { const p = (warp || defaultWarp())[i]; return [p[0] * innerWidth, p[1] * innerHeight]; }
    const k = i - 4;
    return Hm ? proj(Hm, [MIDS[k][0] + bend[k][0], MIDS[k][1] + bend[k][1]]) : [0, 0];
  }

  function fit() {
    const st = $('stage').style;
    if (!warp) {
      Hm = Hi = null;
      st.left = st.top = st.transformOrigin = '';
      const s = Math.min(innerWidth / W, innerHeight / H);
      st.transform = 'translate(-50%,-50%) scale(' + s + ')';
    } else {
      const dst = warp.map(p => [p[0] * innerWidth, p[1] * innerHeight]);
      const t = mm(basis(dst), adj(basis([[0, 0], [W, 0], [0, H], [W, H]])));
      for (let i = 0; i < 9; i++) t[i] /= t[8];
      Hm = t; Hi = adj(t);
      st.left = st.top = '0'; st.transformOrigin = '0 0';
      st.transform = 'matrix3d(' + [t[0], t[3], 0, t[6], t[1], t[4], 0, t[7], 0, 0, 1, 0, t[2], t[5], 0, t[8]].join(',') + ')';
    }
    queueBend();
    // Dots never leave the window, so one dragged to the very edge can still be grabbed.
    handles.forEach((h, i) => { const p = handlePos(i); h.style.left = clamp(p[0], 12, innerWidth - 12) + 'px'; h.style.top = clamp(p[1], 12, innerHeight - 12) + 'px'; h.classList.toggle('sel', i === warpSel); });
  }

  function saveWarp() {
    try {
      warp ? localStorage.setItem(WKEY, JSON.stringify(warp)) : localStorage.removeItem(WKEY);
      localStorage.setItem(BKEY, JSON.stringify(bend));
    } catch (e) {}
  }

  function guide(which, at) {
    const g = $(which === 'h' ? 'warpGH' : 'warpGV'); if (!g) return;
    g.style.display = at == null ? 'none' : 'block';
    if (at != null) g.style[which === 'h' ? 'top' : 'left'] = at + 'px';
  }

  // Move dot i to window pixel (x, y). With snap on, a corner lines up level / plumb with the
  // corner beside it, and an edge dot snaps back to a straight edge. Returns true if it snapped.
  function setPoint(i, x, y, snap) {
    let snapped = false;
    if (i < 4) {
      const a = warp[HPART[i]], b = warp[VPART[i]];
      guide('h', null); guide('v', null);
      if (snap && Math.abs(y - a[1] * innerHeight) < SNAP) { y = a[1] * innerHeight; guide('h', y); snapped = true; }
      if (snap && Math.abs(x - b[0] * innerWidth) < SNAP) { x = b[0] * innerWidth; guide('v', x); snapped = true; }
      warp[i] = [clamp(x / innerWidth, 0, 1), clamp(y / innerHeight, 0, 1)];
    } else if (Hm) {
      const k = i - 4, straight = proj(Hm, MIDS[k]);
      if (snap && Math.hypot(x - straight[0], y - straight[1]) < SNAP) { bend[k] = [0, 0]; snapped = true; }
      else {
        const g = proj(Hi, [x, y]), lim = PAD - 20;
        bend[k] = [clamp(g[0] - MIDS[k][0], -lim, lim), clamp(g[1] - MIDS[k][1], -lim, lim)];
      }
    }
    fit();
    return snapped;
  }

  function toggleWarpEdit() {
    warpEdit = !warpEdit;
    handles.forEach(h => h.remove()); handles = [];
    ['warpHelp', 'warpGH', 'warpGV'].forEach(id => { const n = $(id); if (n) n.remove(); });
    document.documentElement.style.cursor = document.body.style.cursor = warpEdit ? 'default' : '';
    if (warpEdit) {
      if (!warp) warp = defaultWarp();
      fit();
      ['TOP LEFT', 'TOP RIGHT', 'BOTTOM LEFT', 'BOTTOM RIGHT', 'TOP EDGE', 'BOTTOM EDGE', 'LEFT EDGE', 'RIGHT EDGE'].forEach((name, i) => {
        const h = document.createElement('div');
        h.className = 'warpH' + (i > 3 ? ' mid' : ''); h.title = name;
        h.addEventListener('pointerdown', e => {
          e.preventDefault(); warpSel = i; h.setPointerCapture(e.pointerId);
          const move = ev => h.classList.toggle('snap', setPoint(i, ev.clientX, ev.clientY, !ev.altKey));
          const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.classList.remove('snap'); guide('h', null); guide('v', null); saveWarp(); };
          h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); fit();
        });
        h.addEventListener('dblclick', e => e.stopPropagation());
        document.body.appendChild(h); handles.push(h);
      });
      ['warpGH', 'warpGV'].forEach(id => { const g = document.createElement('div'); g.id = id; g.className = 'warpG'; document.body.appendChild(g); });
      const help = document.createElement('div');
      help.id = 'warpHelp';
      help.innerHTML = 'SCREEN FIT &nbsp; Yellow dots = corners. Blue dots = middle of each edge: drag to fix a droop or bow.<br>' +
        'Dots snap level with the dot beside them (green line). Hold Alt to stop snapping.<br>' +
        'Fine tune: click a dot (or Tab to the next), then arrow keys, Shift for big steps. &nbsp; R = reset &nbsp; K = done';
      document.body.appendChild(help);
    }
    saveWarp(); fit();
  }

  addEventListener('keydown', e => {
    if (e.key === 'k' || e.key === 'K') { toggleWarpEdit(); return; }
    if (!warpEdit) return;
    if (e.key === 'r' || e.key === 'R') { warp = defaultWarp(); bend = MIDS.map(() => [0, 0]); saveWarp(); fit(); return; }
    if (e.key === 'Tab') { e.preventDefault(); warpSel = (warpSel + (e.shiftKey ? 7 : 1)) % 8; fit(); return; }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1, p = handlePos(warpSel);
      setPoint(warpSel, p[0] + d[0] * step, p[1] + d[1] * step, false);
      saveWarp();
    }
  });
  addEventListener('resize', fit); fit();

  // Press F (or double click) on this window for full screen.
  const goFull = () => { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen(); };
  addEventListener('keydown', e => { if (e.key === 'f' || e.key === 'F') goFull(); });
  addEventListener('dblclick', goFull);

  function setNum(el, target) {
    const from = el._v == null ? target : el._v;
    el._v = target;
    if (from === target) { el.textContent = target; return; }
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
    const t0 = performance.now();
    cancelAnimationFrame(el._raf);
    (function step(now) {
      const k = Math.min(1, (now - t0) / 600);
      el.textContent = Math.round(from + (target - from) * k);
      if (k < 1) el._raf = requestAnimationFrame(step);
    })(t0);
  }

  // Tie-dye spiral: three arms, wobbled so the bands look hand dyed. The colours heat up
  // for double (purple) and triple (orange) rounds.
  const DYES = {
    1: [[11, 79, 122], [20, 121, 168], [42, 170, 226], [127, 211, 245], [176, 228, 249], [127, 211, 245], [42, 170, 226], [20, 121, 168]],
    2: [[52, 20, 74], [115, 60, 128], [160, 90, 178], [205, 150, 222], [236, 208, 244], [205, 150, 222], [160, 90, 178], [115, 60, 128]],
    3: [[150, 36, 20], [224, 101, 53], [240, 156, 83], [255, 200, 110], [255, 232, 170], [255, 200, 110], [240, 156, 83], [224, 101, 53]]
  };
  function paintDye(key) {
    if (!DYES[key]) key = 1;
    if (key === dyeKey) return;
    dyeKey = key;
    const c = $('dye'), N = 800, g = c.getContext('2d'), P = DYES[key];
    c.width = c.height = N;
    const im = g.createImageData(N, N), d = im.data;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - N / 2, dy = y - N / 2, r = Math.sqrt(dx * dx + dy * dy), a = Math.atan2(dy, dx);
      const n = Math.sin(x * 0.021 + Math.sin(y * 0.017) * 2.2) * 0.5 + Math.sin(y * 0.026 + Math.sin(x * 0.014) * 2.6) * 0.5 + Math.sin((x + y) * 0.09) * 0.12;
      let t = a / (2 * Math.PI) * 3 + r * 0.0105 + n * 0.11;
      t = ((t % 1) + 1) % 1 * P.length;
      const i = Math.floor(t) % P.length, A = P[i], B = P[(i + 1) % P.length];
      let f = t - Math.floor(t); f = f * f * (3 - 2 * f);
      const o = (y * N + x) * 4;
      d[o] = A[0] + (B[0] - A[0]) * f; d[o + 1] = A[1] + (B[1] - A[1]) * f; d[o + 2] = A[2] + (B[2] - A[2]) * f; d[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
  }

  const COLS = ['#FFC216', '#2AAAE2', '#733C80', '#F09C53', '#E06535', '#fff'];

  // A burst of confetti from the middle of the screen.
  function burst(n) {
    const st = $('stage');
    for (let i = 0; i < n; i++) {
      const c = document.createElement('div');
      c.className = 'confb'; c.style.background = COLS[i % 6];
      c.style.left = (960 + (Math.random() - 0.5) * 500) + 'px';
      st.appendChild(c);
      const dx = (Math.random() - 0.5) * 1900, up = -(300 + Math.random() * 600), rot = (Math.random() - 0.5) * 1400;
      c.animate([
        { transform: 'translate(0,0) rotate(0deg)' },
        { transform: 'translate(' + dx * 0.6 + 'px,' + up + 'px) rotate(' + rot * 0.5 + 'deg)', offset: 0.35 },
        { transform: 'translate(' + dx + 'px,700px) rotate(' + rot + 'deg)' }
      ], { duration: 1600 + Math.random() * 1200, easing: 'cubic-bezier(.2,.6,.4,1)' }).onfinish = () => c.remove();
    }
  }

  // "+30" popping off a tile when it flips.
  function floatPts(tile, n) {
    const g = $('grid'), f = document.createElement('div');
    f.className = 'float'; f.textContent = '+' + n;
    f.style.left = (g.offsetLeft + tile.offsetLeft + tile.offsetWidth - 190) + 'px';
    f.style.top = (g.offsetTop + tile.offsetTop - 20) + 'px';
    $('s-board').appendChild(f);
    setTimeout(() => f.remove(), 1300);
  }

  // The pot flying over to the team that won it.
  function flyPot(team, n) {
    const f = document.createElement('div');
    f.className = 'fly'; f.textContent = '+' + n;
    $('s-board').appendChild(f);
    const end = 'translate(calc(-50% + ' + ((team === 0 ? 146 : 1774) - 960) + 'px), calc(-50% + 440px))';
    f.animate([
      { transform: 'translate(-50%,-50%) scale(.6)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(1.5)', opacity: 1, offset: 0.25 },
      { transform: end + ' scale(.8)', opacity: 1, offset: 0.9 },
      { transform: end + ' scale(.2)', opacity: 0 }
    ], { duration: 1200, easing: 'ease-in-out' }).onfinish = () => f.remove();
  }

  function buildGrid(r) {
    let h = '';
    for (let i = 0; i < 8; i++) {
      const a = r.answers[i];
      if (!a) { h += '<div class="tile empty"><div class="inner"><div class="front"></div></div></div>'; continue; }
      const cls = a.text.length > 24 ? 's' : a.text.length > 17 ? 'm' : '';
      h += '<div class="tile" data-i="' + i + '"><div class="inner"><div class="front"><span class="num">' + (i + 1) +
        '</span></div><div class="back"><span class="atext ' + cls + '">' + esc(a.text) + '</span><span class="apts">' + a.points + '</span></div></div></div>';
    }
    $('grid').innerHTML = h;
  }

  function render(s) {
    document.querySelectorAll('.screen').forEach(el => el.classList.toggle('on', el.id === 's-' + s.screen));
    if (s.screen !== lastScreen) {           // replay the entrance animation of the new screen
      const sc = $('s-' + s.screen);
      sc.classList.remove('enter'); void sc.offsetWidth; sc.classList.add('enter');
      lastScreen = s.screen;
      if (prev && (s.screen === 'winner' || s.screen === 'outro')) { burst(140); setTimeout(() => burst(100), 900); }
    }
    const r = DATA.rounds[s.roundIdx];

    if ($('t-title')._t !== DATA.title) {      // each word drops in on its own
      $('t-title')._t = DATA.title;
      $('t-title').innerHTML = DATA.title.split(' ').map((w, i) => '<span class="w" style="animation-delay:' + (0.55 + i * 0.22) + 's">' + esc(w) + '</span>').join(' ');
    }
    $('bk-title').textContent = DATA.title;
    $('t-sub').textContent = DATA.subtitle;
    $('t-tag').textContent = DATA.surveyLine;

    s.teams.forEach((t, i) => {
      $('ro-n' + i).textContent = t.name;
      $('ro-p' + i).innerHTML = t.players.map(p => '<li>' + esc(p) + '</li>').join('');
      const el = $('team' + i);
      el.querySelector('.tname').textContent = t.name;
      setNum(el.querySelector('.tscore'), t.score);
      const playing = s.phase === 'play' && s.control === i;
      const stealing = s.phase === 'steal' && s.control === 1 - i;
      el.classList.toggle('active', playing || stealing);
      el.classList.toggle('buzzed', s.buzzed === i);
      el.classList.toggle('lead', t.score > s.teams[1 - i].score);
      el.querySelector('.tstatus').textContent = stealing ? 'STEAL' : playing ? 'PLAYING' : '';
    });

    const pg = (DATA.rulesPages || [])[s.rulesPage || 0] || { title: '', items: [] };
    $('ru-title').textContent = pg.title;
    if (rulesKey !== (s.rulesPage || 0)) {
      rulesKey = s.rulesPage || 0;
      $('ru-list').className = pg.items.length > 6 ? 'tight' : '';
      $('ru-list').innerHTML = pg.items.map((t, i) => '<div class="rule"><b>' + (i + 1) + '</b><span>' + esc(t) + '</span></div>').join('');
      void $('ru-list').offsetWidth;
    }
    Array.prototype.forEach.call($('ru-list').children, (el, i) => el.classList.toggle('show', i < (s.rulesShown || 0)));

    $('rc-label').textContent = r.label;
    $('rc-mult').textContent = r.multiplier === 2 ? 'DOUBLE POINTS' : r.multiplier === 3 ? 'TRIPLE POINTS' : '';

    const fo = s.teams.map(t => t.players[s.roundIdx % t.players.length]);
    $('rc-face').textContent = DATA.showFaceoffNames === false || fo.some(n => /^Player \d+$/.test(n)) ? '' : 'FACE-OFF: ' + fo[0] + ' vs ' + fo[1];
    paintDye(s.screen === 'roundcard' || s.screen === 'board' ? r.multiplier : 1);

    const fresh = boardKey !== s.roundIdx;
    if (fresh) { buildGrid(r); boardKey = s.roundIdx; }
    document.querySelectorAll('#grid .tile[data-i]').forEach(t => {
      const on = !!s.revealed[+t.dataset.i];
      if (on && !t.classList.contains('rev') && !fresh) {
        t.classList.remove('pop'); void t.offsetWidth; t.classList.add('pop');
        const got = (s.counted || [])[+t.dataset.i];
        if (got > 0) floatPts(t, got);
      }
      t.classList.toggle('rev', on);
    });
    $('roundlabel').textContent = r.label + (r.multiplier > 1 ? '  x' + r.multiplier : '');
    setNum($('pot'), s.pot);
    if (prev && prev.roundIdx === s.roundIdx && prev.awardedTo == null && s.awardedTo != null && s.pot > 0) flyPot(s.awardedTo, s.pot);
    $('question').textContent = r.question;
    $('question').classList.toggle('on', !!s.showQuestion);
    $('strikes').classList.toggle('on', s.phase === 'play' || s.phase === 'steal' || s.strikes > 0);
    document.querySelectorAll('#strikes .sx').forEach((x, i) => x.classList.toggle('hit', i < s.strikes));

    // Lightning round
    $('fm-title').textContent = DATA.fastMoney.label;
    s.fm.answers.forEach((col, p) => {
      $('fm-c' + p).innerHTML = col.map((a, q) => {
        const hide = p === 0 && s.fm.hideP1;
        return '<div class="fmrow"><div class="fmtext">' + (a.text && !hide ? esc(a.said) : '') + '</div><div class="fmpts">' +
          (a.pts && !hide ? Engine.fmPoints(s, DATA, p, q) : '') + '</div></div>';
      }).join('');
    });
    const tl = s.fm.timeLeft;
    $('fm-tnum').textContent = tl == null ? '' : tl;
    const tfull = DATA.fastMoney.times[s.fm.stage || 0] || 20;
    $('fm-timer').style.background = 'conic-gradient(var(--ink) ' + (tl == null ? 0 : (1 - tl / tfull) * 100) + '%, ' + (tl != null && tl <= 5 ? 'var(--red)' : 'var(--gold)') + ' 0)';
    $('fm-timer').style.visibility = tl == null ? 'hidden' : 'visible';
    $('fm-timer').classList.toggle('low', tl != null && tl <= 5);
    const total = Engine.fmTotal(s, DATA);
    $('fm-total').innerHTML = 'TOTAL <b>' + total + '</b>';
    $('fm-total').classList.toggle('won', !!s.fm.won);

    $('o-title').textContent = DATA.closingTitle || 'THANKS FOR PLAYING!';
    $('o-line').textContent = DATA.closingLine || '';
    $('o-result').textContent = s.fm.won ? 'LIGHTNING ROUND WON WITH ' + total + ' POINTS'
      : s.fm.lost ? 'LIGHTNING ROUND: ' + total + ' POINTS' : '';

    const w = s.winner == null ? (s.teams[0].score >= s.teams[1].score ? 0 : 1) : s.winner;
    $('w-name').textContent = s.teams[w].name;
    $('w-name').style.color = w === 1 ? 'var(--orange)' : 'var(--gold)';
    $('w-score').textContent = s.teams[w].score + ' POINTS';
    $('o-champ').textContent = 'CHAMPIONS: ' + s.teams[w].name;
    prev = s;
  }

  function fx(f) {
    if (f.delay) { const g = Object.assign({}, f, { delay: 0 }); setTimeout(() => fx(g), f.delay); return; }
    if (f.type === 'confetti') { burst(f.n || 80); return; }
    if (f.type === 'banner') {
      const b = $('banner');
      b.textContent = f.text;
      b.className = 'on' + (f.team === 1 ? ' t1' : '');
      void b.offsetWidth; b.classList.add('go');
      clearTimeout(bTimer);
      bTimer = setTimeout(() => { b.className = ''; }, 2600);
      return;
    }
    const o = $('xoverlay'), st = $('stage');
    if (f.type === 'strike') o.innerHTML = Array(f.n + 1).join('<div class="bigx">X</div>');
    else if (f.type === 'dup') o.innerHTML = '<div class="bigmsg">TRY AGAIN</div>';
    else return;
    o.classList.add('on');
    st.classList.remove('shake'); void st.offsetWidth; st.classList.add('shake');
    clearTimeout(xTimer);
    xTimer = setTimeout(() => o.classList.remove('on'), 1400);
  }

  function onMsg(m) {
    if (!m || m.type !== 'state' || m.id === lastId) return;
    lastId = m.id;
    render(m.state);
    (m.fx || []).forEach(fx);
  }
  addEventListener('message', e => onMsg(e.data));
  if (bc) bc.onmessage = e => onMsg(e.data);

  // Confetti for the winner screen.
  const cols = COLS;
  let ch = '';
  for (let i = 0; i < 70; i++) ch += '<div class="conf" style="left:' + (Math.random() * 100) + '%;background:' + cols[i % 6] +
    ';animation-duration:' + (3 + Math.random() * 4) + 's;animation-delay:-' + (Math.random() * 6) + 's"></div>';
  $('confetti').innerHTML = ch;

  // Spiky starburst behind the round card.
  let star = [];
  for (let i = 0; i < 40; i++) {
    const rr = i % 2 ? 50 : 41, an = i / 40 * 2 * Math.PI;
    star.push((50 + rr * Math.cos(an)).toFixed(2) + '% ' + (50 + rr * Math.sin(an)).toFixed(2) + '%');
  }
  document.querySelectorAll('.star').forEach(el => { el.style.clipPath = 'polygon(' + star.join(',') + ')'; });

  // Chasing marquee bulbs along the top and bottom edges.
  let bulbs = '';
  for (let i = 0; i < 48; i++) bulbs += '<i style="animation-delay:' + (i % 4) * 0.2 + 's"></i>';
  document.querySelectorAll('.bulbs').forEach(el => { el.innerHTML = bulbs; });

  // First paint: last saved game if there is one, then ask the control panel for the live state.
  let first = Engine.newState(DATA);
  try {
    const saved = JSON.parse(localStorage.getItem('cbf_state_v3'));
    if (saved && saved.sig === JSON.stringify(DATA).length) first = saved.state;
  } catch (e) {}

  const demo = new URLSearchParams(location.search).get('demo');
  if (demo) {
    first = Engine.newState(DATA);
    first.screen = demo;
    first.teams[0].score = 142; first.teams[1].score = 87;
    Engine.act(first, DATA, { t: 'reveal', i: 0 }); Engine.act(first, DATA, { t: 'control', team: 0 });
    Engine.act(first, DATA, { t: 'reveal', i: 3 }); Engine.act(first, DATA, { t: 'strike' }); Engine.act(first, DATA, { t: 'strike' });
    first.showQuestion = true; first.screen = demo;
    ['Bearded dragon', 'Crickets', 'No heat lamp', 'Goldfish', 'Zeus'].forEach((t, q) => {
      first.fm.answers[0][q] = { said: t, match: q % 3, text: true, pts: q < 4 };
    });
    first.fm.timeLeft = 4; first.rulesShown = 7; first.rulesPage = +(new URLSearchParams(location.search).get('page') || 0); if (demo === 'outro') first.fm.won = true;
  }
  render(first);
  if (demo && new URLSearchParams(location.search).get('x')) { $('xoverlay').innerHTML = Array(4).join('<div class="bigx">X</div>'); $('xoverlay').classList.add('on'); $('banner').textContent = 'TEAM CRABS CAN STEAL!'; $('banner').className = 'on t1'; }

  const hello = { type: 'hello' };
  if (window.opener) { try { window.opener.postMessage(hello, '*'); } catch (e) {} }
  if (bc) bc.postMessage(hello);
})();
