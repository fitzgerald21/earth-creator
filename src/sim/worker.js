// Simulation worker: owns the planet, steps it on demand and ships render snapshots back.
import { Grid } from './grid.js';
import { Simulation, earthHistory, earthToday, inventedWorld, loadData } from './worlds.js';
import { boundaryLines, riverLines } from './outline.js';

const N = 256; let grid, sim, data, running = false, rate = 0, last = 0, budget = 0, busy = false, snaps = [], stepMs = 200, sent = 0, drawn = 0; // number of the newest snapshot sent, and of the newest one the page has drawn
const read = async url => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); const b = new Uint8Array(await r.arrayBuffer()); if (b[0] !== 0x1f || b[1] !== 0x8b) return b; return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); };

const half = new Float32Array(1), hi = new Int32Array(half.buffer);
function toHalf(v) { half[0] = v; const x = hi[0], s = (x >> 16) & 0x8000, e = ((x >> 23) & 255) - 112, m = (x >> 12) & 0x7ff; if (e <= 0) return s; if (e > 30) return s | 0x7bff; return s | (e << 10) + (m >> 1) + (m & 1); }

function snapshot(full) {
  const { tec, surf } = sim, n = grid.n, z = new Float32Array(n), A = new Uint16Array(n * 4), B = new Uint16Array(n * 4), C = new Uint16Array(n * 4), frame = new Uint8Array(n), plate = new Uint8Array(n);
  const { src, pfx, pfy, pfz, pV, pM, owner, plateOf } = tec, vol = new Float32Array(n), fresh = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const k = src[c], o = c * 4; z[c] = surf.z[c]; frame[c] = owner[c]; plate[c] = plateOf[owner[c]];
    A[o] = toHalf(surf.z[c]); A[o + 1] = toHalf(surf.Tsl[c]); A[o + 2] = toHalf(surf.P[c]); A[o + 3] = toHalf(Math.max(0, surf.lake[c] - surf.z[c]));
    vol[c] = k < 0 ? 0 : pV[k]; fresh[c] = k < 0 ? 0 : pM[k] * sim.detail;
    B[o] = toHalf(k < 0 ? 0 : pfx[k]); B[o + 1] = toHalf(k < 0 ? 0 : pfy[k]); B[o + 2] = toHalf(k < 0 ? 0 : pfz[k]); B[o + 3] = toHalf(vol[c]);
    C[o] = toHalf(tec.A[c]); C[o + 1] = toHalf(tec.T[c]); C[o + 2] = toHalf(tec.C[c]); C[o + 3] = toHalf(fresh[c]);
  }
  const mats = new Float32Array(64 * 9); mats.set(tec.inv);
  const msg = {
    type: 'snap', time: tec.time, history: !!tec.history, sea: surf.sea, z, A, B, C, frame, plate, mats, omega: tec.omega.slice(0, 192), river: riverLines(tec, surf), bounds: boundaryLines(tec), Q: surf.Q.slice(), plates: tec.plateList(), hotspots: tec.hotspots.map(h => ({ name: h.name, p: h.p, s: h.s })), temp: surf.dTemp + (surf.dUser || 0), events: tec.events.splice(0),
    // extra fields for the landscape worker
    T: surf.Tsl.slice(), P: surf.P.slice(), lake: surf.lake.slice(), rcv: surf.rcv.slice(), fold: new Float32Array(n * 3), vol, fresh, S: tec.S.slice(), thick: tec.T.slice(), cont: tec.C.slice(), age: tec.A.slice(),
    stats: { spread: tec.newCrust, sub: tec.subCells, stepMs }
  };
  for (let c = 0; c < n; c++) { const k = src[c]; if (k >= 0) { msg.fold[3 * c] = pfx[k]; msg.fold[3 * c + 1] = pfy[k]; msg.fold[3 * c + 2] = pfz[k]; } }
  let mx = -99, lo = 99, land = 0, area = 0; for (let c = 0; c < n; c++) { if (z[c] > mx) mx = z[c]; if (z[c] < lo) lo = z[c]; area += grid.area[c]; if (z[c] > surf.sea) land += grid.area[c]; } msg.stats.max = mx - surf.sea; msg.stats.min = lo - surf.sea; msg.stats.land = land / area;
  msg.n = ++sent; postMessage(msg, [z, A, B, C, frame, plate, mats, msg.river, msg.Q, msg.bounds, msg.T, msg.P, msg.lake, msg.rcv, msg.fold, vol, fresh, msg.S, msg.thick, msg.cont, msg.age].map(a => a.buffer));
}

// rewind: compact copies of the crust pool, thinned as they accumulate
function remember() {
  const t = sim.tec, last = snaps[snaps.length - 1]; if (last && Math.abs(t.time - last.time) < 9.5) return;
  const used = t.nblk, e = used * 256, f = {}; for (const k of ['T', 'C', 'A', 'S', 'fx', 'fy', 'fz', 'V', 'M']) f[k] = t['p' + k].slice(0, e);
  snaps.push({ time: t.time, used, f, own: t.own.slice(0, e), tiles: t.tiles.slice(), blkF: t.blkF.slice(0, used), blkT: t.blkT.slice(0, used), free: t.free.slice(), frames: structuredClone(t.frames), plateOf: t.plateOf.slice(), omega: t.omega.slice(), pol: t.pol.slice(), slab: t.slabLen.slice(), owner: t.owner.slice(), hist: t.history, hot: t.hotspots.slice(), sea: sim.surf.sea, volume: sim.surf.volume, dTemp: sim.surf.dTemp, seaLimit: sim.seaLimit, q: sim.surf.q.map(a => a.slice()), dyn: sim.surf.dyn.slice() });
  while (snaps.length > 14) { let b = 1, d = 1e9; for (let i = 1; i < snaps.length - 1; i++) { const g = snaps[i + 1].time - snaps[i - 1].time; if (g < d) { d = g; b = i; } } snaps.splice(b, 1); }
  postMessage({ type: 'marks', marks: snaps.map(s => s.time) });
}
function restore(time) {
  let s = snaps[0]; for (const x of snaps) if (x.time <= time + 0.01) s = x; if (!s) return; const t = sim.tec;
  if (s.used > t.cap) t.alloc(s.used); t.own.fill(0); for (const k in s.f) t['p' + k].set(s.f[k]); t.own.set(s.own); t.blkF.fill(-1); t.blkF.set(s.blkF); t.blkT.set(s.blkT); t.nblk = s.used; t.free = s.free.slice(); t.tiles.set(s.tiles);
  t.frames = structuredClone(s.frames); t.plateOf.set(s.plateOf); t.omega.set(s.omega); t.pol.set(s.pol); t.slabLen.set(s.slab); t.owner.set(s.owner); t.hotspots = s.hot.slice(); t.time = s.time; t.history = s.hist; t.mos = null; t.weld = new Map(); t.events = [];
  if (s.hist) { s.hist.slice = -1; s.hist.pose(t, -s.time, 0); } else t.frames.forEach((f, i) => f && t.setQ(i, f.q));
  t.maskLo.fill(0xffffffff); t.maskHi.fill(0xffffffff); t.gain.fill(0); t.dT.fill(0); t.dS.fill(0); t.dC.fill(0); t.dV.fill(0); t.compose(); t.sample(); t.boundaries(0.01); t.dyn.fill(0);
  Object.assign(sim.surf, { sea: s.sea, volume: s.volume, dTemp: s.dTemp }); sim.surf.q.forEach((a, i) => a.set(s.q[i])); sim.surf.dyn.set(s.dyn); t.dyn.set(s.dyn); sim.seaLimit = s.seaLimit; sim.surf.elevation(0); sim.surf.climate(8); sim.surf.rivers(0); t.dyn.fill(0);
  snaps = snaps.filter(x => x.time <= s.time + 0.01); postMessage({ type: 'marks', marks: snaps.map(x => x.time) }); budget = 0; snapshot();
}

function loop() {
  if (!running) { busy = false; return; } busy = true; if (sent - drawn > 1) { last = performance.now(); setTimeout(loop, 8); return; } // never outrun the display
  const now = performance.now(), el = Math.min(0.5, (now - last) / 1000); last = now; budget += el * rate;
  const small = rate < 1; // at human-scale rates take many short steps so rivers and coasts visibly move
  if (budget > (small ? Math.min(0.02, rate * 0.4) : Math.min(1, rate * 0.25))) {
    const wasHist = !!sim.tec.history, t0 = performance.now(), dt = sim.step(Math.min(budget, 1.2)); stepMs = stepMs * 0.8 + 0.2 * (performance.now() - t0); budget = Math.max(0, Math.min(budget - dt, rate * 0.5));
    remember(); snapshot(); if (wasHist && !sim.tec.history) postMessage({ type: 'present' });
  }
  setTimeout(loop, 0);
}
function start(m) {
  if (!grid) grid = new Grid(N); sim = new Simulation(grid); snaps = []; budget = 0;
  if (m.world === 'history') earthHistory(sim, data, 250); else if (m.world === 'today') earthToday(sim, data); else inventedWorld(sim, m.seed, m.world === 'super');
  remember(); snapshot(); last = performance.now(); if (running && !busy) loop();
}
onmessage = async ({ data: m }) => {
  const t = sim && sim.tec; if (!sim && m.type !== 'start' && m.type !== 'run') return;
  try {
    switch (m.type) {
      case 'start': if (!data) data = await loadData(m.base, read); start(m); break;
      case 'run': rate = m.rate; if (m.on && !running) { running = true; last = performance.now(); budget = 0; if (!busy && sim) loop(); } else running = m.on; break;
      case 'seen': drawn = Math.max(drawn, m.n); break;
      case 'diverge': case 'push': case 'split': case 'merge': {
        if (t.history) { t.leaveHistory(); sim.seaLimit = null; sim.surf.volume = sim.surf.oceanVolumeAt(sim.surf.sea); postMessage({ type: 'diverged', time: t.time }); }
        if (m.type === 'push') { const p = t.plateOf[t.owner[grid.index(...m.p)]]; t.setPush(p, m.p, m.v); }
        if (m.type === 'split') { const r = t.split(m.a, m.b); postMessage({ type: 'splitDone', ok: r != null }); }
        if (m.type === 'merge') t.mergePlates(m.a, m.b);
        snapshot(); break;
      }
      case 'plume': t.hotspots.push({ name: m.name || 'Plume', p: m.p, s: m.s || 1 }); snapshot(); break;
      case 'climate': if (m.sea != null) sim.surf.seaOffset = m.sea; if (m.temp != null) sim.surf.dUser = m.temp; sim.surf.seaLevel(sim.seaLimit); sim.surf.climate(12); sim.surf.rivers(0); if (!running) snapshot(); break;
      case 'natural': t.natural = m.on; break;
      case 'rewind': restore(m.time); break;
    }
  } catch (e) { postMessage({ type: 'error', message: e.message + '\n' + e.stack }); }
};
