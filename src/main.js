import { Grid, locate, loc, faceDir } from './sim/grid.js';
import { Renderer, R, plateColor } from './render/renderer.js';
import { Camera, V, autoExag } from './render/camera.js';
import { PERIODS, STORY, VIEWS, WORLDS, RATES, epoch, biome } from './ui/story.js';

const $ = id => document.getElementById(id), q = new URLSearchParams(location.search), canvas = $('gl'), ink = $('ink'), cx = ink.getContext('2d'), BASE = new URL('../data/', import.meta.url).href;
const low = q.get('q') === 'low' || (q.get('q') !== 'high' && (matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency || 8) <= 4));
const S = { world: 'history', seed: 1, snap: null, prev: null, playing: false, rate: 3, tool: 'look', mode: 0, exMul: 1, sunEl: 36, sea: 0, temp: 0, bounds: true, labels: false, clouds: true, dry: false, hi: -1, tint: 0, disp: 0, marks: [], diverged: null, arrive: 0, gap: 400, end: 100, fresh: true, stepMs: 0 };
const grid = new Grid(256), cam = new Camera(); cam.aspect = innerWidth / innerHeight; let r;
try { r = new Renderer(canvas, { low }); } catch (e) { fail(e.message === 'no-webgl2' ? 'This browser or graphics driver has no WebGL 2, which the planet needs. Try a current version of Chrome, Edge, Firefox or Safari.' : 'The graphics driver rejected a shader. ' + e.message); throw e; }
function fail(t) { $('load').classList.remove('off'); $('load').innerHTML = '<p></p>'; $('load').firstChild.textContent = t; }
const sim = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' }), land = new Worker(new URL('./detail/worker.js', import.meta.url), { type: 'module' });
sim.onerror = land.onerror = e => { console.error(e.message); if (!S.snap) fail('A background worker could not start: ' + (e.message || 'unknown error')); };
land.postMessage({ type: 'init', url: BASE + 'earth-detail.webp' });
fetch(BASE + 'earth-detail.webp').then(x => x.blob()).then(b => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })).then(im => r.setDetail(im)).catch(e => console.warn('surface detail unavailable', e));

// ---- simulation messages --------------------------------------------------------------------------
sim.onmessage = ({ data: m }) => {
  if (m.type === 'snap') onSnap(m);
  else if (m.type === 'marks') { S.marks = m.marks; }
  else if (m.type === 'present') { setPlay(false); toast('This is today. Press play and the planet carries on by physics alone, with no script.', 9000); }
  else if (m.type === 'diverged') { S.diverged = m.time; toast(`You left real history ${fmtMa(-m.time)} million years ago. From here the planet follows its own physics.`, 7000); header(); }
  else if (m.type === 'splitDone') { if (!m.ok) toast('Draw the cut across the middle of a plate.'); }
  else if (m.type === 'error') { console.error(m.message); if (!S.snap) fail('The simulation could not start: ' + m.message.split('\n')[0]); else toast('The simulation hit an error: ' + m.message.split('\n')[0]); }
};
function onSnap(m) {
  const now = performance.now(), p = S.snap; m.grid = grid; m.id = (p?.id || 0) + 1; const jump = S.fresh || !p || m.time < p.time - 1e-9 || m.time - p.time > 5; m.dt = jump ? 0 : m.time - p.time;
  if (!jump && m.dt > 0) S.gap = S.gap * .6 + .4 * Math.min(1500, now - S.arrive); S.arrive = now; S.snap = m; S.disp = m.time - m.dt; S.stepMs = m.stats.stepMs; r.setSnap(m);
  if (jump) { r.clearWindows(); det.cur = [null, null, null]; det.epoch++; } if (S.fresh) { S.fresh = false; $('load').classList.add('off'); }
  if (!S.playing) S.disp = m.time; for (const e of m.events) if (e.type === 'weld' && !m.history && now - (S.welded || -1e9) > 4000 && !/Microplate/.test(e.a + e.b)) toast(`${e.a} and ${e.b} have locked together.`); else if (e.type === 'gone' && !m.history && !/^Microplate/.test(e.a) && m.time !== S.diverged && S.was === false) toast(`${e.a} has been swallowed completely.`);
  S.was = m.history; if (m.time > S.end * .92) S.end = Math.ceil((m.time * 1.35 + 20) / 50) * 50; if (S.card) card(S.card);
}
const post = (m, t) => sim.postMessage(m, t);
function start(world, seed = (Math.random() * 1e6) | 0) {
  Object.assign(S, { world, seed, fresh: true, diverged: null, card: null, disp: 0, marks: [], end: 100 }); $('card').hidden = true; $('load').firstChild.textContent = { history: 'Assembling Pangaea…', today: 'Reading today’s map…', super: 'Gathering a supercontinent…', random: 'Making a planet…' }[world]; $('load').classList.remove('off');
  post({ type: 'start', world, seed, base: BASE }); const c = { history: [8, 8], today: [18, 25], super: [5, 0], random: [15, 0] }[world], la = c[0] * Math.PI / 180, lo = c[1] * Math.PI / 180; cam.goal = null; cam.f = [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)]; cam.head = cam.hT = 0; cam.tilt = cam.tT = 0; cam.d = 30000; cam.dT = homeD(); setPlay(world === 'history');
}
const homeD = () => 15200 / Math.min(1, cam.aspect * 1.02);
function setPlay(on) { S.playing = on; $('playIcon').setAttribute('d', on ? 'M7 4h3.5v16H7zM14 4h3.5v16H14z' : 'M7 4l13 8-13 8z'); $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); post({ type: 'run', on, rate: S.rate }); }

// ---- landscape windows under the camera -------------------------------------------------------------
const HALF = [2.4, .3, .0375].map(d => d * 384), REACH = [3600, 620, 85], det = { busy: false, cur: [null, null, null], sent: 0, epoch: 0 };
land.onmessage = ({ data: m }) => { det.busy = false; if (m.type === 'error') { console.error('landscape', m.message); det.fail = performance.now(); return; } if (m.type !== 'win' || m.job.epoch !== det.epoch) return; const j = m.job; det.cur[j.level] = j; det.ms = m.ms; if (cam.d < REACH[j.level] * 1.15) r.setWindow(m, performance.now()); };
const mul = (m, f, v) => [0, 1, 2].map(k => m[f * 9 + k * 3] * v[0] + m[f * 9 + k * 3 + 1] * v[1] + m[f * 9 + k * 3 + 2] * v[2]);
const spin = (f, t) => { const o = S.snap.omega, a = f * 3; return [o[a] * t, o[a + 1] * t, o[a + 2] * t]; };
const back = p => { const s = S.snap, d = S.disp - s.time; if (!d) return p; const w = spin(s.frame[grid.index(...p)], d); return V.unit(V.add(p, V.cross(w, p), -1)); };
function windows(now) {
  const s = S.snap; for (let l = 0; l < 3; l++) if (det.cur[l] && cam.d > REACH[l] * 1.15) { r.dropWindow(l, now); det.cur[l] = null; }
  if (!s || det.busy || cam.d > REACH[0] || (det.fail && now - det.fail < 2000)) return; const p = back(cam.f), F = s.frame[grid.index(...p)]; let job = null, stale = null;
  for (let l = 0; l < 3 && !job; l++) {
    if (cam.d > REACH[l]) break; const c = det.cur[l], par = l ? det.cur[l - 1] : null, pk = par ? par.key : ''; let bad = !c || c.pk !== pk || !s.mats[c.frame * 9 + 8] && !s.mats[c.frame * 9];
    if (!bad) { const d = mul(s.mats, c.frame, p); bad = Math.acos(Math.min(1, V.dot(d, c.lw))) * R > HALF[l] * .38; }
    if (bad) { // snap centres to a lattice on the crust so a place looks the same each time you return
      const v = mul(s.mats, F, p); locate(...v); const st = HALF[l] * .5 / 5004, ia = Math.round(loc.a / st), ib = Math.round(loc.b / st), f = loc.f, lw = faceDir(f, Math.tan(Math.max(-1, Math.min(1, ia * st)) * Math.PI / 4), Math.tan(Math.max(-1, Math.min(1, ib * st)) * Math.PI / 4)); let l1 = V.cross([0, 1, 0], lw); if (Math.hypot(...l1) < .02) l1 = V.cross([1, 0, 0], lw); l1 = V.unit(l1); const l2 = V.cross(lw, l1).map(x => -x);
      job = { level: l, frame: F, lw, l1, l2, pk, key: `${pk}/${F}.${f}.${ia}.${ib}`, warm: false, dt: 0 };
    } else if (c.snap !== s.id && (!stale || c.snap < stale.snap)) stale = c;
  }
  if (!job && stale) job = { ...stale, warm: true, dt: s.time - stale.time }; if (!job) return; job.snap = s.id; job.time = s.time; job.epoch = det.epoch;
  if (det.sent !== s.id) { const k = ['fold', 'vol', 'fresh', 'S', 'lake', 'rcv', 'Q']; if (!s.fold) return; const st = { z: s.z, T: s.T, P: s.P, frame: s.frame, mats: s.mats, sea: s.sea }; for (const x of k) st[x] = s[x]; land.postMessage({ type: 'state', state: st }, k.map(x => s[x].buffer)); for (const x of k) s[x] = null; det.sent = s.id; }
  det.busy = true; land.postMessage({ type: 'job', job });
}
r.onrestore = () => { if (S.snap) { r.setSnap(S.snap); det.cur = [null, null, null]; det.epoch++; } };

// ---- pointer, touch, keyboard --------------------------------------------------------------------------
const ptr = new Map(); let mode = null, tool0 = null, tool1 = null, moved = 0, last = null, lastT = 0;
const W = () => innerWidth, H = () => innerHeight, pick = e => cam.pick(e.x, e.y, W(), H());
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); cam.goal = null; cam.vel = [0, 0]; closePops(); if (ptr.size === 1) { moved = 0; last = { x: e.clientX, y: e.clientY }; lastT = performance.now(); mode = e.button === 2 || e.button === 1 || e.ctrlKey || e.shiftKey ? 'orbit' : S.tool === 'look' ? 'pan' : 'tool'; if (mode === 'tool') { tool0 = pick({ x: e.clientX, y: e.clientY }); tool1 = tool0; } canvas.classList.toggle('grab', mode !== 'tool'); } else { mode = 'pinch'; tool0 = null; last = pinch(); }
});
const pinch = () => { const [a, b] = [...ptr.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x) }; };
canvas.addEventListener('pointermove', e => {
  const p = ptr.get(e.pointerId); if (!p) return; const x = e.clientX, y = e.clientY, now = performance.now(), dt = Math.max(1, now - lastT) / 1000; p.x = x; p.y = y;
  if (mode === 'pinch' && ptr.size === 2) { const n = pinch(), tw = Math.atan2(Math.sin(n.a - last.a), Math.cos(n.a - last.a)); cam.zoom(last.d / Math.max(10, n.d), null); cam.d = cam.dT; const dy = n.y - last.y; if (Math.abs(n.d - last.d) < 3 && Math.abs(dy) > 1 && cam.d < 6000) cam.tT = clamp(cam.tT - dy * .006, 0, cam.maxTilt); else cam.drag(n.x - last.x, dy, H()); cam.hT -= tw; last = n; moved = 99; return; }
  if (!last) return; const dx = x - last.x, dy = y - last.y; moved += Math.hypot(dx, dy); if (mode === 'pan' && moved > 4) { cam.drag(dx, dy, H()); const k = Math.min(2 * cam.tan * cam.d / H() / R, 2.4 / H()), a = .35; cam.vel = [cam.vel[0] * a - dx * k / dt * (1 - a), cam.vel[1] * a + dy * k / dt * (1 - a)]; }
  else if (mode === 'orbit') { cam.hT += dx * .005; cam.tT = clamp(cam.tT - dy * .005, 0, cam.maxTilt); } else if (mode === 'tool') { const t = pick({ x, y }); if (t) tool1 = t; } last = { x, y }; lastT = now;
});
const up = e => {
  if (!ptr.delete(e.pointerId)) return; if (ptr.size) { if (mode === 'pinch') { mode = 'pan'; const p = [...ptr.values()][0]; last = { x: p.x, y: p.y }; moved = 99; } return; } canvas.classList.remove('grab'); if (performance.now() - lastT > 70) cam.vel = [0, 0]; if (e.type !== 'pointercancel') { if (mode === 'pan' && moved <= 4) { const p = pick({ x: e.clientX, y: e.clientY }); p ? card(p) : hideCard(); } if (mode === 'tool' && tool0) act(); } mode = null; tool0 = tool1 = null;
};
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => { e.preventDefault(); const k = Math.exp(Math.max(-1, Math.min(1, e.deltaY * (e.deltaMode ? 30 : 1) * (e.ctrlKey ? .01 : .0018)))); cam.zoom(k, k < 1 ? pick({ x: e.clientX, y: e.clientY }) : null); closePops(); }, { passive: false });
canvas.addEventListener('dblclick', e => { if (S.tool !== 'look') return; const p = pick({ x: e.clientX, y: e.clientY }); if (p) cam.flyTo(p, Math.max(1.2, cam.d * .28), Math.min(cam.maxTilt, cam.d < 900 ? 1 : .3), null, 1200); });
const keys = new Set(), clamp = (x, a, b) => Math.max(a, Math.min(b, x));
addEventListener('keydown', e => { if (e.target.matches('input,select') || $('worlds').open) return; const k = e.key; if (k === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); setPlay(!S.playing); } else if (k === 'Escape') { closePops(); hideCard(); setTool('look'); } else if (k === 'n') { cam.hT = 0; cam.tT = 0; } else if ('12345'.includes(k)) setTool(['look', 'push', 'split', 'weld', 'plume'][k - 1]); else if (/^Arrow|^[+=\-_]$|^[wasdqe]$/.test(k) && !e.ctrlKey && !e.metaKey) { keys.add(k); if (k[0] === 'A') e.preventDefault(); cam.goal = null; } });
addEventListener('keyup', e => keys.delete(e.key)); addEventListener('blur', () => keys.clear());
function keyMove(dt) { const h = (a, b) => (keys.has(a) || keys.has(b) ? 1 : 0), s = Math.min(1.1, cam.d / R * .9) * dt; const x = h('ArrowRight', 'd') - h('ArrowLeft', 'a'), y = h('ArrowUp', 'w') - h('ArrowDown', 's'); if (x || y) cam.move(x * s, y * s); const z = h('-', '_') - h('+', '='); if (z) cam.zoom(Math.exp(z * dt * 1.6)); const t = h('e', 'e') - h('q', 'q'); if (t) cam.hT += t * dt * 1.2; }

// ---- tools ----------------------------------------------------------------------------------------------
const HINT = { push: 'Drag across a plate to push it. A longer drag pushes faster.', split: 'Draw a line across a plate to crack it in two.', weld: 'Drag from one plate to its neighbour to fuse them.', plume: 'Tap to start a mantle plume. The plate drifts over it, leaving a chain of volcanoes.' };
const plateAt = p => { const s = S.snap; return s.plates.find(x => x.id === s.plate[grid.index(...back(p))]); };
function pushVec(a, b) { const A = cam.project(a, W(), H()), B = cam.project(b, W(), H()); let t = V.add(b, a, -V.dot(a, b)); const l = Math.hypot(...t); if (l < 1e-6 || !A || !B) return null; const sp = Math.min(15, Math.hypot(A[0] - B[0], A[1] - B[1]) / 16); return sp < .6 ? null : { v: t.map(x => x / l * sp), sp }; }
function act() {
  if (!S.snap) return; const a = back(tool0), b = tool1; if (S.tool === 'plume') { post({ type: 'plume', p: tool0, s: 1.1 }); toast('A plume is rising here.'); }
  else if (S.tool === 'push') { const u = pushVec(tool0, b), p = plateAt(tool0); if (!u) { toast('Drag further to give the plate a push.'); return; } post({ type: 'push', p: a, v: u.v }); toast(`${p?.name || 'Plate'}: pushed ${bearing(tool0, u.v)} at ${u.sp.toFixed(1)} cm a year.`); if (!S.playing) setPlay(true); }
  else if (S.tool === 'split') { if (V.dot(tool0, b) > .9995) toast('Draw a longer line across the plate.'); else { post({ type: 'split', a, b: back(b) }); if (!S.playing) setPlay(true); } }
  else if (S.tool === 'weld') { const p = plateAt(tool0), o = plateAt(b); if (p && o && p !== o) { S.welded = performance.now(); post({ type: 'merge', a: p.id, b: o.id }); toast(`${p.name} and ${o.name} now move as one.`); } else toast('Start on one plate and finish on another.'); }
}
function bearing(p, v) { const l = Math.hypot(p[0], p[2]) || 1, e = (v[0] * p[2] - v[2] * p[0]) / l, n = v[1] / l; return ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((Math.atan2(e, n) / Math.PI * 4) + 8) % 8) % 8]; }
function setTool(t) { S.tool = t; document.querySelectorAll('#tools button').forEach(b => { const on = b.dataset.tool === t; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }); canvas.classList.toggle('tool', t !== 'look'); $('hint').hidden = t === 'look'; $('hint').textContent = HINT[t] || ''; if (t !== 'look') hideCard(); if (t !== 'look' && cam.dT < 2500) cam.flyTo(cam.f, 6500, 0); }
$('tools').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTool(b.dataset.tool); }); $('tools').addEventListener('keydown', e => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); const a = [...$('tools').children], i = (a.findIndex(b => b.dataset.tool === S.tool) + d + a.length) % a.length; setTool(a[i].dataset.tool); a[i].focus(); });

// ---- panels ------------------------------------------------------------------------------------------------
const minus = s => String(s).replace('-', '−');
function toast(t, ms = 4200) { const p = document.createElement('p'); p.textContent = t; $('toasts').append(p); while ($('toasts').children.length > 2) $('toasts').firstChild.remove(); setTimeout(() => p.remove(), ms); }
function hideCard() { S.card = null; S.tint = 0; $('card').hidden = true; }
function card(p) { // what is at this spot
  const s = S.snap; if (!s) return; S.card = p; const b = back(p), c = grid.index(...b), pl = s.plates.find(x => x.id === s.plate[c]), z = r.height(p, false) - s.sea, sm = (a) => grid.sample(a, ...b), T = sm(s.T) - 6.5 * Math.max(0, z), P = sm(s.P), la = Math.asin(p[1]) * 57.2958, lo = Math.atan2(-p[2], p[0]) * 57.2958, cont = s.cont[c] > .5;
  const kind = z < 0 ? (cont ? 'Flooded continental shelf' : z < -7 ? 'Deep-sea trench' : s.age[c] < 6 ? 'Mid-ocean ridge' : s.age[c] > 1 && z > -2.5 ? 'Seamount or plateau' : 'Deep ocean floor') : biome(T, P, z), v = pl ? V.cross(pl.w, p).map(x => x * R / 10) : [0, 0, 0], sp = Math.hypot(...v);
  const rows = [[z < 0 ? 'Depth' : 'Elevation', Math.round(Math.abs(z) * 1000).toLocaleString('en') + ' m'], ['Plate', pl?.name || 'Unknown'], ['Moving', sp < .15 ? 'almost still' : `${sp.toFixed(1)} cm/yr ${bearing(p, v)}`], ['Crust', cont ? `continental, ${s.thick[c].toFixed(0)} km thick` : `oceanic, ${s.age[c] < 1 ? 'brand new' : s.age[c].toFixed(0) + ' Myr old'}`]]; if (z >= 0) rows.push(['Mean temperature', minus(T.toFixed(0)) + ' °C'], ['Rain and snow', Math.round(P * 1000 / 10) * 10 + ' mm/yr']);
  const el = $('card'); el.replaceChildren(); const add = (t, x, k) => { const n = document.createElement(t); n.textContent = x; if (k) n.className = k; el.append(n); return n; }; add('h3', kind); add('p', `${Math.abs(la).toFixed(1)}° ${la < 0 ? 'S' : 'N'}, ${Math.abs(lo).toFixed(1)}° ${lo < 0 ? 'W' : 'E'}`, 'sub'); const dl = add('dl', ''); for (const [a, x] of rows) { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = a; dd.textContent = x; dl.append(dt, dd); }
  if (cam.d > 60) { const g = add('button', 'Fly down here', 'go'); g.onclick = () => { cam.flyTo(S.card || p, 26, 1.12, null, 3600); hideCard(); }; } const x = add('button', '×', 'x'); x.setAttribute('aria-label', 'Close'); x.onclick = hideCard; el.hidden = false; S.hi = pl ? pl.id : -1; S.tint = .6;
}
function closePops() { for (const [a, b] of [['views', 'bView'], ['settings', 'bSet']]) { $(a).hidden = true; $(b).setAttribute('aria-expanded', false); } legend(); }
for (const [a, b] of [['views', 'bView'], ['settings', 'bSet']]) $(b).onclick = () => { const o = $(a).hidden; closePops(); $(a).hidden = !o; $(b).setAttribute('aria-expanded', o); legend(); };
VIEWS.forEach(([n], i) => { const b = document.createElement('button'); b.textContent = n; b.onclick = () => { S.mode = i; $('viewName').textContent = n; [...$('views').children].forEach((x, j) => x.setAttribute('aria-pressed', i === j)); closePops(); }; b.setAttribute('aria-pressed', i === 0); $('views').append(b); });
function legend() { const L = VIEWS[S.mode][1], e = $('legend'); e.hidden = !L || !$('views').hidden || !$('settings').hidden; if (!L) return; e.innerHTML = L.lines ? L.lines.map(([c, t]) => `<p><b style="background:${c}"></b>${t}</p>`).join('') : `<i style="background:${L.css}"></i><div><span>${L.a}</span><span>${L.b}</span></div>`; }
const bind = (id, f) => { $(id).addEventListener('input', () => f($(id))); f($(id), true); };
bind('sEx', e => { S.exMul = 2 ** +e.value; $('oEx').textContent = +e.value ? '×' + S.exMul.toFixed(1) : 'automatic'; }); bind('sSun', e => { S.sunEl = +e.value; $('oSun').textContent = e.value + '°'; });
let cT; const climate = init => { clearTimeout(cT); if (!init) cT = setTimeout(() => post({ type: 'climate', sea: S.sea / 1000, temp: S.temp }), 120); };
bind('sSea', (e, i) => { S.sea = +e.value; $('oSea').textContent = S.sea ? (S.sea > 0 ? '+' : '−') + Math.abs(S.sea) + ' m' : 'natural'; climate(i); }); bind('sTemp', (e, i) => { S.temp = +e.value; $('oTemp').textContent = S.temp ? (S.temp > 0 ? '+' : '−') + Math.abs(S.temp) + ' °C' : 'natural'; climate(i); });
bind('cBounds', e => { S.bounds = e.checked; }); bind('cLabels', e => { S.labels = e.checked; }); bind('cClouds', e => { S.clouds = e.checked; }); bind('cDry', e => { S.dry = e.checked; }); bind('cNat', (e, i) => { if (!i) post({ type: 'natural', on: e.checked }); });
WORLDS.forEach(([id, n, d]) => { const b = document.createElement('button'), t = document.createElement('b'), s = document.createElement('span'); t.textContent = n; s.textContent = d; b.append(t, s); b.onclick = () => { $('worlds').close(); start(id); for (const k of ['sSea', 'sTemp']) { $(k).value = 0; $(k).dispatchEvent(new Event('input')); } }; $('cards').append(b); });
$('bWorlds').onclick = () => { closePops(); $('worlds').showModal(); }; $('closeW').onclick = () => $('worlds').close(); $('worlds').addEventListener('click', e => { if (e.target === $('worlds')) $('worlds').close(); });
RATES.forEach(([v, n]) => $('rate').add(new Option(n, v, v === 3, v === 3))); $('rate').onchange = e => { S.rate = +e.target.value; post({ type: 'run', on: S.playing, rate: S.rate }); }; $('play').onclick = () => setPlay(!S.playing);

// ---- time ------------------------------------------------------------------------------------------------------
const fmtMa = t => t < 1 ? t.toFixed(2) : t < 10 ? t.toFixed(1) : t.toFixed(0), span = () => S.world === 'history' ? [-250, S.snap && S.snap.time > 0 ? Math.max(50, S.end) : 0] : [0, S.end];
let capT = null; function header() {
  const t = S.disp, h = S.world === 'history' || S.world === 'today', a = Math.abs(t); $('world').textContent = S.diverged != null ? 'Your alternate Earth' : { history: t > .005 ? 'Earth’s future' : 'Real Earth history', today: t > .005 ? 'Earth’s future' : 'Earth today', super: 'New supercontinent', random: 'Planet ' + S.seed }[S.world];
  if (h && a < .005) { $('time').textContent = 'Today'; $('unit').textContent = ''; } else { $('time').textContent = a < .1 ? Math.round(a * 1e6 / 1e3).toLocaleString('en') : S.rate < 1 ? a.toFixed(2) : fmtMa(a); $('unit').textContent = (a < .1 ? 'thousand' : 'million') + ' years' + (h ? t < 0 ? ' ago' : ' from now' : ' in'); }
  $('period').textContent = S.world === 'history' && t < -.005 ? epoch(-t) : ''; let c = ''; if (S.world === 'history' && S.diverged == null && t < -.3) for (const [m, s] of STORY) if (-t <= m + .2) c = s; if (c !== capT) { capT = c; $('caption').textContent = c; }
}
const tl = $('tl'), tx = tl.getContext('2d'); function timeline() {
  const w = tl.clientWidth, h = tl.clientHeight, k = Math.min(2, devicePixelRatio); if (tl.width !== Math.round(w * k)) { tl.width = Math.round(w * k); tl.height = Math.round(h * k); } tx.setTransform(k, 0, 0, k, 0, 0); tx.clearRect(0, 0, w, h); const [a, b] = span(), X = t => (t - a) / (b - a) * (w - 12) + 6, y = 20;
  tx.fillStyle = 'rgba(255,255,255,.16)'; tx.fillRect(6, y, w - 12, 6); if (a < 0) PERIODS.forEach(([m, n, c], i) => { const x0 = X(Math.max(a, -m)), x1 = X(-(PERIODS[i + 1]?.[0] ?? 0)); tx.fillStyle = c; tx.globalAlpha = S.disp >= -m ? 1 : .42; tx.fillRect(x0, y, x1 - x0 - 1, 6); tx.globalAlpha = 1; tx.font = '11px system-ui, sans-serif'; if (tx.measureText(n).width < x1 - x0 - 6) { tx.fillStyle = 'rgba(238,242,240,.75)'; tx.fillText(n, x0 + 1, y - 6); } }); else { tx.fillStyle = '#ffb63d'; tx.fillRect(6, y, X(S.disp) - 6, 6); }
  if (a < 0 && b > 0) { tx.fillStyle = '#eef2f0'; tx.fillRect(X(0), y - 4, 1, 14); tx.font = '11px system-ui, sans-serif'; tx.fillText('Today', X(0) + 4, y - 6); } tx.fillStyle = 'rgba(238,242,240,.6)'; for (const m of S.marks) { tx.beginPath(); tx.arc(X(m), y + 14, 1.8, 0, 7); tx.fill(); } const x = X(clamp(S.disp, a, b)); tx.fillStyle = '#fff'; tx.beginPath(); tx.arc(x, y + 3, 7, 0, 7); tx.fill(); if (document.activeElement !== $('scrub')) $('scrub').value = (S.disp - a) / (b - a) * 1000;
}
$('scrub').addEventListener('change', e => { const [a, b] = span(), t = a + e.target.value / 1000 * (b - a); e.target.blur(); if (t >= S.snap.time - 1) { toast('The future has to be simulated. Press play to get there.'); return; } if (!S.marks.length) return; const was = S.playing; setPlay(false); S.fresh = true; if (S.diverged != null && t < S.diverged) S.diverged = null; post({ type: 'rewind', time: t }); if (was) setPlay(true); });

// ---- ink overlay: tool strokes, plate names, plumes -----------------------------------------------------------------
function arrow(x0, y0, x1, y1, c, w) { const a = Math.atan2(y1 - y0, x1 - x0), l = Math.hypot(x1 - x0, y1 - y0), h = Math.min(l, 5 + w * 2.6); cx.strokeStyle = cx.fillStyle = c; cx.lineWidth = w; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x1 - Math.cos(a) * h * .8, y1 - Math.sin(a) * h * .8); cx.stroke(); cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x1 - Math.cos(a - .45) * h, y1 - Math.sin(a - .45) * h); cx.lineTo(x1 - Math.cos(a + .45) * h, y1 - Math.sin(a + .45) * h); cx.fill(); }
function overlay() {
  const w = W(), h = H(), k = Math.min(2, devicePixelRatio); if (ink.width !== Math.round(w * k) || ink.height !== Math.round(h * k)) { ink.width = Math.round(w * k); ink.height = Math.round(h * k); } cx.setTransform(k, 0, 0, k, 0, 0); cx.clearRect(0, 0, w, h); const s = S.snap; if (!s) return; const P = p => cam.project(p, w, h, 3);
  if (S.labels || S.mode === 1 || S.tool === 'push' || S.tool === 'weld') { cx.textAlign = 'center'; const boxes = []; for (const p of s.plates) { if (p.area < 2.2e6) continue; const a = P(p.c); if (!a) continue; const v = V.cross(p.w, p.c).map(x => x * R / 10), b = P(V.unit(V.add(p.c, v, .028))); if (b && p.speed > .3) arrow(a[0], a[1], b[0], b[1], p.held ? '#ffb63d' : 'rgba(255,255,255,.92)', 2.4); if (boxes.some(q => Math.abs(q[0] - a[0]) < 90 && Math.abs(q[1] - a[1]) < 30)) continue; boxes.push(a); cx.lineJoin = 'round'; cx.lineWidth = 3.5; cx.strokeStyle = 'rgba(3,6,11,.8)'; cx.fillStyle = '#eef2f0'; const y = a[1] + (b && b[1] > a[1] ? -13 : 19); cx.font = '600 13px system-ui, sans-serif'; const t = `${p.name}  ${p.speed.toFixed(1)}`; cx.strokeText(t, a[0], y); cx.fillText(t, a[0], y); } cx.textAlign = 'left'; }
  if (cam.d > 700) for (const p of s.hotspots) { const a = P(p.p); if (!a) continue; const on = S.tool === 'plume' || S.labels || S.mode === 1; if (!on) continue; cx.strokeStyle = '#ff8a4c'; cx.lineWidth = 1.6; cx.beginPath(); cx.arc(a[0], a[1], 3 + 4 * p.s, 0, 7); cx.stroke(); cx.fillStyle = '#ff8a4c'; cx.beginPath(); cx.arc(a[0], a[1], 1.8, 0, 7); cx.fill(); }
  if (S.card) { const a = P(S.card); if (a) { cx.strokeStyle = '#fff'; cx.lineWidth = 2; cx.beginPath(); cx.arc(a[0], a[1], 6, 0, 7); cx.stroke(); } }
  if (tool0 && tool1 && mode === 'tool') { const a = P(tool0), b = P(tool1); if (a && b) { if (S.tool === 'push') { const u = pushVec(tool0, tool1); arrow(a[0], a[1], b[0], b[1], '#ffb63d', 5); if (u) { cx.font = '600 15px system-ui, sans-serif'; cx.lineWidth = 4; cx.strokeStyle = 'rgba(3,6,11,.8)'; cx.fillStyle = '#ffb63d'; const t = u.sp.toFixed(1) + ' cm/yr'; cx.strokeText(t, b[0] + 14, b[1] - 10); cx.fillText(t, b[0] + 14, b[1] - 10); } } else if (S.tool !== 'plume') { cx.strokeStyle = S.tool === 'split' ? '#ff5a48' : '#ffb63d'; cx.lineWidth = 3; cx.setLineDash([9, 7]); cx.lineCap = 'round'; cx.beginPath(); for (let i = 0; i <= 24; i++) { const c = P(V.unit(V.add(tool0.map(v => v * (1 - i / 24)), tool1, i / 24))); if (c) i ? cx.lineTo(...c) : cx.moveTo(...c); } cx.stroke(); cx.setLineDash([]); } } }
}
function scaleBar(ex) { const km = 2 * cam.tan * cam.d / H(), want = km * 90, p = 10 ** Math.floor(Math.log10(want)), n = [1, 2, 5, 10].filter(x => x * p <= want * 1.25).pop() * p; $('sBar').style.width = n / km + 'px'; $('sText').textContent = n >= 1 ? n.toLocaleString('en') + ' km' : Math.round(n * 1000) + ' m'; $('exNote').textContent = ex > 1.15 ? `Heights ×${ex < 3 ? ex.toFixed(1) : ex.toFixed(0)}` : 'True heights'; }

// ---- frame ------------------------------------------------------------------------------------------------------------
let tPrev = performance.now(), fps = 60, uiT = 0, frames = 0; const height = p => S.snap ? r.height(p) : 0;
function frame(now) {
  requestAnimationFrame(frame); const raw = (now - tPrev) / 1000, dt = Math.min(.1, raw); tPrev = now; if (r.lost) return; frames++; if (raw < .5) { fps += (1 / Math.max(.004, raw) - fps) * .05; if (frames % 90 === 0) { if (fps < 32 && r.scale > .5) r.scale = Math.max(.5, r.scale * .84); else if (fps > 56 && r.scale < 1) r.scale = Math.min(1, r.scale * 1.08); } }
  cam.aspect = W() / H(); keyMove(dt); const s = S.snap;
  if (s) { const d0 = S.disp, want = s.time - s.dt * Math.max(0, 1 - (now - S.arrive) / Math.max(60, S.gap)); S.disp = Math.max(d0, Math.min(s.time, want)); const adv = S.disp - d0; if (adv > 0 && adv < 5 && cam.d < 5000) { const w = spin(s.frame[grid.index(...back(cam.f))], adv); cam.f = V.unit(V.add(cam.f, V.cross(w, cam.f))); if (S.card) { const w2 = spin(s.frame[grid.index(...back(S.card))], adv); S.card = V.unit(V.add(S.card, V.cross(w2, S.card))); } } }
  const ex = autoExag(cam.d) * S.exMul; cam.update(dt, height, ex); if (!s) return; windows(now); r.resize(W(), H(), devicePixelRatio);
  const o = cam.frame(), l = Math.hypot(cam.f[0], cam.f[2]) || 1, E = [cam.f[2] / l, 0, -cam.f[0] / l], N = V.cross(cam.f, E), el = (S.sunEl + Math.max(0, 54 - S.sunEl) * clamp((Math.log(cam.d) - 8) / 1.4, 0, 1)) * Math.PI / 180, az = -.85, sun = V.unit(V.add(V.add(cam.f.map(v => v * Math.sin(el)), N, Math.cos(az) * Math.cos(el)), E, Math.sin(az) * Math.cos(el)));
  const far = clamp((Math.log(cam.d) - Math.log(500)) / (Math.log(4000) - Math.log(500)), 0, 1); r.draw(cam, { sun, ex, delta: S.disp - s.time, mode: S.mode, dry: S.dry, clouds: S.clouds && !S.mode && !S.dry ? far * .85 : 0, hi: S.hi, tint: S.tint, air: .34 + .66 * clamp((Math.log(cam.d) - 5) / 3.7, 0, 1), rivers: S.mode ? .8 : .75, bounds: S.bounds || S.mode === 1 ? (S.mode === 1 ? 1 : .8) * clamp((cam.d - 130) / 500, 0, 1) : 0, cssH: H() }, now); overlay(); if (s.seen !== true) { s.seen = true; post({ type: 'seen', n: s.n }); } if (now - uiT > 90) { uiT = now; header(); timeline(); scaleBar(ex); if (S.tint && !S.card) S.tint = 0; }
}
if (low) S.sunEl = 36; legend(); setTool('look'); start(['history', 'today', 'super', 'random'].includes(q.get('world')) ? q.get('world') : 'history', q.get('seed') ? +q.get('seed') : undefined); requestAnimationFrame(frame);
globalThis.app = { S, cam, r, det, setPlay, setTool, start, post };
