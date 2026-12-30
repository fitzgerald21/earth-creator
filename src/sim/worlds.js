// Starting worlds: the replay of real Earth history, Earth today, and invented planets.
import { R, ll2v, fbm, noise3, rng, qmul, qnorm, qfromw, wfromq } from './grid.js';
import { Tectonics, KIND, thicknessFor, ageForDepth, isostasy, T_OCEAN, norm, MAXF } from './tectonics.js';
import { Surface } from './surface.js';

const CM = R / 10;
export async function loadData(base, read) {
  const [e, p, h] = await Promise.all(['earth-elev.bin.gz', 'earth-plates.bin.gz', 'history.bin.gz'].map(f => read(base + f)));
  const hl = new DataView(h.buffer, h.byteOffset).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(h.subarray(4, 4 + hl)));
  let o = 4 + hl; const F = head.frames.length, S = head.w * head.h, quat = new Float32Array(h.slice(o, o += F * (head.tmax + 1) * 16).buffer);
  const blocks = h.subarray(o, o += S), mosaic = h.subarray(o, o += S * head.slices), age = h.subarray(o, o += S);
  return { elev: new Int16Array(e.slice().buffer), plates: p, head, quat, blocks, mosaic, age };
}
function pixelMap(g) { const m = new Int32Array(g.n), p = g.pos; for (let c = 0; c < g.n; c++) { const la = Math.asin(p[3 * c + 1]), lo = Math.atan2(-p[3 * c + 2], p[3 * c]); m[c] = Math.min(511, ((0.5 - la / Math.PI) * 512) | 0) * 1024 + Math.min(1023, ((lo / Math.PI + 1) * 512) | 0); } return m; }
function earthElevation(g, D) { // box average of the 0.35 degree grid over each cell, in km
  const out = new Float32Array(g.n), p = g.pos, r = g.cell / 2 / R;
  for (let c = 0; c < g.n; c++) {
    const la = Math.asin(p[3 * c + 1]), lo = Math.atan2(-p[3 * c + 2], p[3 * c]), cw = r / Math.max(0.05, Math.cos(la)); let s = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const y = Math.min(510.999, Math.max(0, (0.5 - (la + i * r * 0.66) / Math.PI) * 512 - 0.5)), x = ((((lo + j * cw * 0.66) / Math.PI + 1) * 512 - 0.5) % 1024 + 1024) % 1024;
      const y0 = y | 0, x0 = x | 0, x1 = (x0 + 1) % 1024, fy = y - y0, fx = x - x0;
      s += (D.elev[y0 * 1024 + x0] * (1 - fx) + D.elev[y0 * 1024 + x1] * fx) * (1 - fy) + (D.elev[y0 * 1024 + 1024 + x0] * (1 - fx) + D.elev[y0 * 1024 + 1024 + x1] * fx) * fy;
    }
    out[c] = s / 9000;
  }
  return out;
}

export const HOTSPOTS = [['Hawaii', 19.2, -155.3, 1], ['Iceland', 64.4, -17.3, 1.1], ['Galápagos', -0.4, -91.5, .6], ['Réunion', -21.2, 55.7, .7], ['Tristan', -37.1, -12.3, .5], ['Easter', -27.1, -109.3, .4],
  ['Louisville', -52, -139, .4], ['Kerguelen', -49.4, 69.3, .7], ['Canary', 28, -17.5, .5], ['Cape Verde', 15, -24, .5], ['Yellowstone', 44.4, -110.6, .3], ['Afar', 11.5, 41.5, .5], ['Samoa', -14.3, -169, .5], ['Society', -17.9, -148.3, .4], ['Azores', 38, -28, .4], ['Marion', -46.9, 37.8, .4]];
const PLATE_NAMES = { 101: 'North America', 102: 'Greenland', 201: 'South America', 224: 'Caribbean', 301: 'Eurasia', 304: 'Iberia', 501: 'India', 503: 'Arabia', 505: 'Neo-Tethys', 602: 'North China', 603: 'Sibumasu', 604: 'Indochina', 608: 'Philippine Sea', 614: 'Borneo', 701: 'Africa', 702: 'Madagascar', 801: 'Australia', 802: 'Antarctica', 804: 'West Antarctica', 833: 'Zealandia', 901: 'Pacific', 902: 'Farallon', 903: 'Juan de Fuca', 909: 'Cocos', 911: 'Nazca', 918: 'Kula', 919: 'Phoenix', 926: 'Izanagi', 380: 'Meso-Tethys', 530: 'Meso-Tethys South', 534: 'Tethys', 605: 'Mongol-Okhotsk', 103: 'Arctic Alaska', 406: 'Siberian Arctic', 607: 'South China Sea' };
// Global temperature anomaly through time (Myr BP, deg C), after Scotese et al. 2021
const GMT = [[0, 0], [2.6, 1], [5, 2.5], [15, 4.5], [23, 3.5], [33, 4], [34.5, 7], [50, 11], [56, 11], [66, 8], [80, 10], [92, 13], [110, 9], [125, 7], [145, 5], [165, 6], [185, 7], [200, 8], [220, 9], [245, 12], [252, 9]];
export function paleoTemp(t) { for (let i = 1; i < GMT.length; i++) if (t <= GMT[i][0]) { const [a, x] = GMT[i - 1], [b, y] = GMT[i]; return x + (y - x) * (t - a) / (b - a); } return 9; }

export class History {
  constructor(tec, D) { this.D = D; this.F = D.head.frames.length; this.pix = pixelMap(tec.grid); this.slice = -1; this.mos = new Uint8Array(tec.grid.n); }
  q(f, t) {
    const T = this.D.head.tmax; t = Math.max(0, Math.min(T, t)); const i = Math.min(T - 1, Math.floor(t)), u = t - i, o = (f * (T + 1) + i) * 4, a = this.D.quat;
    return qnorm([0, 1, 2, 3].map(k => a[o + k] * (1 - u) + a[o + 4 + k] * u));
  }
  // Arriving at 0 Ma: every continental block is already in place, so swap the simulated crust for the
  // surveyed one (removing debris in the collision zones) but keep the sea floor the replay grew.
  present(tec) {
    const { blocks, age } = this.D, { grid, owner, src, own } = tec, pos = grid.pos;
    for (let c = 0; c < grid.n; c++) {
      const px = this.pix[c], f = blocks[px], a = age[px], cont = f !== 255 && this.el[c] > -3.4, has = src[c] >= 0 && tec.pC[src[c]] > 0.5, g = cont ? f : has ? this.mos[c] : owner[c]; if (!tec.frames[g]) continue;
      for (let o = 0; o < tec.frames.length; o++) { if (!tec.frames[o] || (!cont && !has)) continue; const k = tec.peek(o, tec.localIndex(o, pos[3 * c], pos[3 * c + 1], pos[3 * c + 2])); if (k >= 0) own[k] = 0; }
      const T = cont ? tec.T0[c] : 0, A = cont ? 600 : has ? (a < 255 ? a : ageForDepth(-this.el[c])) : 0;
      if (cont || has) { const k = tec.slot(g, c); tec.put(k, cont ? T : thicknessFor(this.el[c], 0, A), cont ? 1 : 0, A); tec.owner[c] = g; src[c] = k; }
      else if (this.el[c] > -2.2 && src[c] >= 0) tec.pT[src[c]] = thicknessFor(this.el[c] - tec.pS[src[c]] * .4, 0, tec.pA[src[c]]);
    }
    tec.recount();
  }
  pose(tec, t, dt) {
    for (let f = 0; f < this.F; f++) {
      if (!tec.frames[f]) continue; tec.setQ(f, this.q(f, t));
      const a = this.q(f, t + 0.5), b = this.q(f, t - 0.5), span = Math.min(this.D.head.tmax, t + 0.5) - Math.max(0, t - 0.5), w = wfromq(qmul(b, [-a[0], -a[1], -a[2], a[3]]));
      for (let k = 0; k < 3; k++) tec.omega[f * 3 + k] = w[k] / span;
    }
    const s = Math.min(this.D.head.slices - 1, Math.round(t / this.D.head.dt));
    if (s !== this.slice) { this.slice = s; const S = this.D.head.w * this.D.head.h, M = this.D.mosaic, m = this.mos; for (let c = 0; c < m.length; c++) m[c] = M[s * S + this.pix[c]]; }
    tec.mos = this.mos;
  }
}

function settle(sim) { // first composite + climate + drainage for a freshly laid-out world
  const { tec, surf } = sim; tec.recount(); tec.sample(); tec.boundaries(1); tec.build(0); tec.dT.fill(0); tec.dC.fill(0); tec.dV.fill(0); tec.gain.fill(0);
  surf.elevation(0); surf.seaLevel(sim.seaLimit); surf.climate(150); surf.rivers(0);
}
// sea-floor age from distance to the nearest spreading ridge / half spreading rate
function agesFromRidges(tec, max = 170, blend = null) {
  const { grid, owner, plateOf, bkind, bconv, bsrc } = tec, { nb, pos, n } = grid; tec.sample(); tec.boundaries(1); const src = new Int32Array(n).fill(-1), q = []; const age = new Float32Array(n).fill(max);
  for (let c = 0; c < n; c++) if (bsrc[c] === c && bkind[c] === KIND.DIV) { src[c] = c; q.push(c); age[c] = 0; }
  for (let h = 0; h < q.length; h++) { const c = q[h], s = src[c]; for (let k = 0; k < 8; k++) { const d = nb[c * 8 + k]; if (src[d] >= 0 || plateOf[owner[d]] !== plateOf[owner[c]]) continue; src[d] = s; const l = R * Math.hypot(pos[3 * d] - pos[3 * s], pos[3 * d + 1] - pos[3 * s + 1], pos[3 * d + 2] - pos[3 * s + 2]); age[d] = Math.min(max, l / Math.max(8, bconv[s] * 5)); q.push(d); } }
  for (let c = 0; c < n; c++) { const f = owner[c]; if (tec.C[c] > 0.5) continue; tec.addAt(f, c, () => {}); const l0 = tec.localIndex(f, pos[3 * c], pos[3 * c + 1], pos[3 * c + 2]); for (let k = -1; k < 8; k++) { const l = k < 0 ? l0 : nb[l0 * 8 + k], s = tec.peek(f, l); if (s >= 0 && tec.own[s] && tec.pC[s] < 0.5 && tec.worldIndex(f, l) === c) { tec.pA[s] = age[c]; tec.pS[s] = 0.0035 * age[c]; } } }
}

export function earthHistory(sim, D, start = 250) {
  const { tec, surf } = sim, g = tec.grid, H = tec.history = new History(tec, D), el = earthElevation(g, D), T0 = tec.T0 = new Float32Array(g.n), own = tec.own;
  for (let f = 0; f < H.F; f++) tec.addFrame([0, 0, 0, 1], null, PLATE_NAMES[D.head.frames[f]] || 'Microplate ' + D.head.frames[f]);
  H.el = el; tec.time = -start; sim.seaLimit = [-0.08, 0.22];
  const IND = D.head.frames.indexOf(501);
  for (let l = 0; l < g.n; l++) {
    const f = D.blocks[H.pix[l]], X = g.pos[3 * l], Y = g.pos[3 * l + 1], Z = g.pos[3 * l + 2], la = Math.asin(Y) * 57.29578, lo = Math.atan2(-Z, X) * 57.29578; T0[l] = thicknessFor(el[l], 1, 0);
    if (f !== 255) { // wind the mountains back: everything raised since the Triassic starts as low ground, and the margins unstretched
      const h = el[l], h0 = h > 0.45 ? 0.45 + (h - 0.45) * 0.12 : h; let T = Math.max(34.4, thicknessFor(h0, 1, 0)) + noise3(X * 9, Y * 9, Z * 9) * 1.5;
      if (la > 48 && la < 68) T += 7 * Math.exp(-(((lo - 59.5) * Math.cos(la / 57.3) * 111 / 130) ** 2)); // Urals
      tec.put(tec.slot(f, l), T, 1, 600);
    }
    // Greater India: the ~1000 km of thin northern India that has since gone into and under Tibet
    if (IND >= 0 && f !== IND && lo > 72 && lo < 97 && la > 26 && la < 37.5 + 1.2 * noise3(X * 8, Y * 8, Z * 8)) tec.put(tec.slot(IND, l), 29, 1, 600, 1, 0, 2);
  }
  H.pose(tec, start, 0); tec.mos = null;
  tec.maskLo.fill(0xffffffff); tec.maskHi.fill(0xffffffff);
  // composite only the continents, close the seams of the Pangaea fit, then flood the rest with ocean plates
  const fg = tec.fillGaps; let gaps; tec.fillGaps = x => { gaps = x; }; tec.compose(); tec.fillGaps = fg; tec.polHit.fill(0); tec.gain.fill(0); tec.act.fill(0);
  const isGap = new Uint8Array(g.n); for (const c of gaps) { isGap[c] = 1; tec.owner[c] = 255; }
  for (let r = 0; r < 5; r++) { const add = []; for (const c of gaps) { if (!isGap[c]) continue; let k = 0, o = -1; for (let q = 0; q < 8; q++) { const m = g.nb[c * 8 + q]; if (!isGap[m]) { k++; o = m; } } if (k >= 5) add.push(c, o); } for (let i = 0; i < add.length; i += 2) { const c = add[i], f = tec.owner[add[i + 1]]; isGap[c] = 0; tec.owner[c] = f; tec.src[c] = tec.addAt(f, c, s => tec.put(s, 34, 1, 600, 1, 0, 2)); } }
  for (const c of gaps) if (isGap[c]) { const f = H.mos[c]; tec.owner[c] = f; tec.addAt(f, c, s => tec.put(s, T_OCEAN + noise3(s, 1, 2) * .5, 0, 100)); }
  // the Central Pangean Mountains: Laurussia sutured to Gondwana not long before
  const fr = D.head.frames, north = new Set([101, 102, 301, 304].map(i => fr.indexOf(i))), south = new Set([701, 201].map(i => fr.indexOf(i))), src = new Int32Array(g.n).fill(-1), q = [];
  for (let c = 0; c < g.n; c++) if (!isGap[c] && north.has(tec.owner[c])) for (let k = 0; k < 8; k++) { const m = g.nb[c * 8 + k]; if (!isGap[m] && south.has(tec.owner[m])) { if (src[c] < 0) { src[c] = c; q.push(c); } if (src[m] < 0) { src[m] = m; q.push(m); } } }
  for (let h = 0; h < q.length; h++) { const c = q[h], s = src[c], d = R * Math.hypot(g.pos[3 * c] - g.pos[3 * s], g.pos[3 * c + 1] - g.pos[3 * s + 1], g.pos[3 * c + 2] - g.pos[3 * s + 2]); if (d > 480) continue; const k = tec.src[c]; if (k >= 0 && !tec.flag2?.has(k)) { (tec.flag2 ||= new Set()).add(k); tec.pT[k] += 15 * Math.exp(-((d / 210) ** 2)); } for (let j = 0; j < 4; j++) { const m = g.nb[c * 8 + j]; if (src[m] < 0 && !isGap[m]) { src[m] = s; q.push(m); } } }
  tec.flag2 = null;
  tec.mos = H.mos; tec.buildMasks(); tec.compose(); tec.act.fill(0); tec.regroupHistory(); agesFromRidges(tec); tec.gain.fill(0);
  tec.hotspots = HOTSPOTS.map(([name, la, lo, s]) => ({ name, p: ll2v(la, lo), s }));
  surf.dTemp = paleoTemp(start); settle(sim); sim.detail = 1;
}

// NNR-MORVEL56 (Argus et al. 2011): latitude, longitude, deg/Myr
const MORVEL = [['Africa', 47.68, -68.44, .292], ['Somalia', 49.95, -84.52, .339], ['Antarctica', 65.42, -118.11, .25], ['Arabia', 48.88, -8.49, .559], ['Australia', 33.86, 37.94, .632], ['Caribbean', 35.2, -92.62, .286], ['Cocos', 26.93, -124.31, 1.198], ['Eurasia', 48.85, -106.5, .223], ['India', 50.37, -3.29, .544], ['Juan de Fuca', -38.31, 60.04, .951], ['North America', -4.85, -80.64, .209], ['Nazca', 46.23, -101.06, .696], ['Pacific', -63.58, 114.7, .651], ['Philippine Sea', -46.02, -31.36, .91], ['South America', -22.62, -112.83, .109], ['Scotia', 22.52, -106.15, .146], ['Sunda', 50.06, -95.02, .337]];
export function earthToday(sim, D) {
  const { tec, surf } = sim, g = tec.grid, pix = pixelMap(g), el = earthElevation(g, D);
  MORVEL.forEach(([name, la, lo, r]) => { const f = tec.addFrame([0, 0, 0, 1], null, name), p = ll2v(la, lo), w = r * Math.PI / 180; for (let k = 0; k < 3; k++) { tec.omega[f * 3 + k] = p[k] * w; tec.frames[f].drive[k] = p[k] * w; } });
  for (let l = 0; l < g.n; l++) {
    const f = D.plates[pix[l]], a = D.age[pix[l]], cont = D.blocks[pix[l]] !== 255 && el[l] > -3.4, age = cont ? 600 : a < 255 ? a : ageForDepth(-el[l]); const S = cont ? 0 : Math.min(1, 0.0035 * age);
    const k = tec.slot(f, l), T = thicknessFor(el[l] - S * (el[l] < 0 ? .44 : .3), cont ? 1 : 0, age); tec.put(k, T, cont ? 1 : 0, age, S); tec.owner[l] = f; tec.src[l] = k;
  }
  tec.time = 0; tec.hotspots = HOTSPOTS.map(([name, la, lo, s]) => ({ name, p: ll2v(la, lo), s })); sim.detail = 1; sim.seaLimit = [0, 0];
  settle(sim); tec.slabLen.fill(0); { const m = new Map(), k = tec.contacts; for (let i = 0; i < k.length; i += 5) if (k[i + 3] === KIND.SUB) { const j = k[i + 1] * MAXF + k[i + 2], e = m.get(j) || [0, 0]; e[0] += k[i + 4]; e[1]++; m.set(j, e); } for (const [j, e] of m) if (e[0] / e[1] > 1.5 && e[1] > 12) tec.slabLen[j] = 700; } // today's trenches already have slabs
  tec.dyn.fill(0); sim.seaLimit = null; surf.volume = surf.oceanVolumeAt(0);
  // the surveyed heights already contain trenches and rifts, so fade the modelled ones in from here
  surf.dyn.fill(0); surf.elevation(0); surf.seaLevel(); surf.climate(20); surf.rivers(0);
}

const NAMES = ['Vaalen', 'Orrin', 'Tamsin', 'Kesh', 'Ulmar', 'Pelagia', 'Sorrel', 'Ixion', 'Marrow', 'Halcyon', 'Dorne', 'Eskar', 'Quill', 'Brae', 'Thule', 'Ondine', 'Rusk', 'Calder', 'Lys', 'Nerin'];
export function inventedWorld(sim, seed, superc = false) {
  const { tec, surf } = sim, g = tec.grid, rnd = rng(seed), P = superc ? 11 : 13 + ((rnd() * 4) | 0), rv = () => norm([rnd() - .5, rnd() - .5, rnd() - .5].map(v => v * 2)), off = [rnd() * 99, rnd() * 99, rnd() * 99];
  const names = NAMES.slice().sort(() => rnd() - .5), seeds = [], c0 = rv(); c0[1] *= 0.4;
  for (let i = 0; i < P; i++) { let b = rv(), bd = -1; for (let t = 0; t < 8; t++) { const v = rv(); let d = 9; for (const s of seeds) d = Math.min(d, Math.hypot(v[0] - s[0], v[1] - s[1], v[2] - s[2])); if (d > bd) { bd = d; b = v; } } seeds.push(b); tec.addFrame([0, 0, 0, 1], null, names[i % names.length]); }
  const wt = seeds.map(() => rnd() * 0.35), cent = norm(c0), cf = new Float32Array(g.n);
  for (let l = 0; l < g.n; l++) {
    const x = g.pos[3 * l], y = g.pos[3 * l + 1], z = g.pos[3 * l + 2], n = fbm(x * 1.5 + off[0], y * 1.5 + off[1], z * 1.5 + off[2], 6, .55);
    cf[l] = superc ? 1.05 - Math.hypot(x - cent[0], y - cent[1], z - cent[2]) + n * 1.1 : n + 0.25 * noise3(x * 0.9 + off[2], y * 0.9, z * 0.9);
  }
  const sorted = Float32Array.from(cf).sort(), th = sorted[(g.n * (superc ? 0.70 : 0.68)) | 0];
  for (let l = 0; l < g.n; l++) {
    const x = g.pos[3 * l], y = g.pos[3 * l + 1], z = g.pos[3 * l + 2], wx = x + .22 * fbm(x * 2.5, y * 2.5, z * 2.5 + 7, 5), wy = y + .22 * fbm(x * 2.5 + 31, y * 2.5, z * 2.5, 5), wz = z + .22 * fbm(x * 2.5, y * 2.5 + 57, z * 2.5, 5);
    let f = 0, bd = 9; for (let i = 0; i < P; i++) { const d = Math.hypot(wx - seeds[i][0], wy - seeds[i][1], wz - seeds[i][2]) - wt[i]; if (d < bd) { bd = d; f = i; } }
    const m = cf[l] - th, k = tec.slot(f, l), cont = m > 0;
    if (cont) { const belt = Math.pow(Math.max(0, 1 - Math.abs(fbm(x * 2.2 + 9, y * 2.2 + off[1], z * 2.2, 4)) * 5), 2); tec.put(k, 24 + 13 * Math.min(1, m / 0.07) + 9 * belt * Math.min(1, m / .1) + 2.5 * fbm(x * 7, y * 7, z * 7, 4), 1, 800); }
    else tec.put(k, T_OCEAN + .5 * noise3(x * 30, y * 30, z * 30), 0, 100);
    tec.owner[l] = f; tec.src[l] = k;
  }
  for (let f = 0; f < P; f++) { // superplates drift apart from the middle of the supercontinent; others wander
    const s = seeds[f], a = superc ? norm([cent[1] * s[2] - cent[2] * s[1], cent[2] * s[0] - cent[0] * s[2], cent[0] * s[1] - cent[1] * s[0]]) : rv(), v = (superc ? 3 + rnd() * 3 : 2.5 + rnd() * 5) / CM;
    for (let k = 0; k < 3; k++) { tec.omega[f * 3 + k] = a[k] * v; tec.frames[f].drive[k] = a[k] * v; }
  }
  tec.time = 0; agesFromRidges(tec); for (let i = 0; i < 6; i++) tec.hotspots.push({ name: 'Plume ' + (i + 1), p: rv(), s: .4 + rnd() * .8 });
  sim.detail = 0; surf.dTemp = 1.5; sim.seaLimit = [0, 0]; settle(sim); sim.seaLimit = null;
  // enough water to cover ~70 % of the planet, just lapping the shelves
  surf.volume = surf.oceanVolumeAt(-0.05); surf.seaLevel(); surf.climate(100); surf.rivers(0);
}

export class Simulation {
  constructor(grid) { this.grid = grid; this.tec = new Tectonics(grid); this.surf = new Surface(this.tec); this.seaLimit = null; this.detail = 0; }
  step(dtMax) {
    const { tec, surf } = this, hist = !!tec.history, dt = tec.move(dtMax); if (!(dt > 0)) return 0;
    if (hist) surf.dTemp = paleoTemp(-tec.time);
    surf.elevation(dt);
    if (hist) { const k = Math.min(1, -tec.time / 20); surf.seaLevel([this.seaLimit[0] * k, this.seaLimit[1] * k]); if (tec.time > -1e-6) surf.volume = surf.oceanVolumeAt(surf.sea); } else surf.seaLevel(this.seaLimit);
    // rivers respond far faster than plates move: solve them on a coarser clock when time runs quickly
    this.lag = (this.lag || 0) + dt; this.skip = (this.skip || 0) + 1;
    if (this.lag >= 0.7 || this.skip >= 2) { surf.climate(5); surf.rivers(this.lag); this.lag = this.skip = 0; }
    tec.finish(dt); if (hist && !tec.history) { tec.buildMasks(); tec.compose(); tec.act.fill(0); tec.sample(); surf.dyn.fill(0); tec.dyn.fill(0); surf.elevation(0); surf.volume = surf.oceanVolumeAt(0); surf.seaLevel(); surf.climate(30); surf.rivers(0); this.seaLimit = null; this.reachedPresent = true; }
    return dt;
  }
}
