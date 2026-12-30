// Plate tectonics on a sphere.
//
// Crust lives in rigid "frames": each frame has a quaternion and a sparse raster of crust in its
// own rotating coordinates, so drifting never blurs it. A "plate" is a set of frames that move
// together. Every step the frames are composited onto a fixed world grid; where two plates claim
// the same ground one of them subducts or is thrust under, where none does new crust forms.
import { Grid, R, locate, loc, qmul, qnorm, qfromw, wfromq, qmat, fbm, noise3 } from './grid.js';

export const MAXF = 64;
const CM = R / 10;            // rad/Myr -> cm/yr at 90 degrees from the pole
const FIELDS = ['T', 'C', 'A', 'S', 'fx', 'fy', 'fz', 'V', 'M'];
export const T_OCEAN = 7;     // km, normal oceanic crust

// --- isostasy ------------------------------------------------------------------------------
// Ocean: GDH1 plate-cooling depth (Stein & Stein 1992) on 7 km of basalt. Continent: Airy
// isostasy, rho_c 2830 / rho_m 3300. Sediment floats at 2300.
export function oceanDepth(age) { return age < 20 ? 2.6 + 0.365 * Math.sqrt(age) : 5.651 - 2.473 * Math.exp(-0.0278 * age); }
export const AIRY = 1 - 2.83 / 3.3;
export function isostasy(T, C, A, S) {
  const hc = 0.2 + (T - 35) * AIRY;
  let ho = -oceanDepth(A) + (T - T_OCEAN) * 0.176;
  if (ho > 0) ho *= 0.142 / 0.176;
  let h = C >= 1 ? hc : C <= 0 ? ho : hc * C + ho * (1 - C);
  return h + S * (h < 0 ? 0.44 : 0.3);
}
export function thicknessFor(h, C, A) { // inverse, for building worlds from topography
  if (C > 0.5) return Math.min(75, Math.max(8, 35 + (h - 0.2) / AIRY));
  return Math.min(32, Math.max(3, T_OCEAN + (h + oceanDepth(A)) / 0.176));
}
export function ageForDepth(d) { // inverse of oceanDepth
  if (d <= 2.6) return 0; if (d < 4.23) return ((d - 2.6) / 0.365) ** 2;
  return Math.min(180, -Math.log(Math.max(0.0067, (5.651 - d) / 2.473)) / 0.0278);
}

const KIND = { NONE: 0, OVER: 1, SUB: 2, COLL: 3, DIV: 4, TRANS: 5 };
const SUTURE = 6; // continents in contact but no longer converging
export { KIND };

export class Tectonics {
  constructor(grid) {
    const g = this.grid = grid, n = g.n, N = g.N;
    this.TN = N / 16; this.TT = 6 * this.TN * this.TN;
    // local cell <-> (tile, offset)
    this.tix = new Int32Array(n); this.tinv = new Int32Array(n);
    for (let l = 0, f = 0; f < 6; f++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, l++) {
      const s = ((f * this.TN + (j >> 4)) * this.TN + (i >> 4)) << 8 | (j & 15) << 4 | (i & 15);
      this.tix[l] = s; this.tinv[s] = l;
    }
    this.tiles = new Int32Array(MAXF * this.TT).fill(-1);
    this.nblk = 0; this.free = []; this.alloc(4600);
    this.frames = [];
    this.inv = new Float64Array(MAXF * 9);      // world -> frame
    this.omega = new Float64Array(MAXF * 3);    // rad/Myr, per frame
    this.plateOf = new Int32Array(MAXF).fill(-1);
    this.pol = new Float32Array(MAXF * MAXF);
    // world-grid state
    const f32 = () => new Float32Array(n);
    this.owner = new Uint8Array(n).fill(255); this.src = new Int32Array(n).fill(-1);
    this.act = new Uint8Array(n);
    this.T = f32(); this.C = f32(); this.A = f32(); this.S = f32();
    this.dT = f32(); this.dC = f32(); this.dS = f32(); this.dV = f32(); this.gain = f32(); this.tmp = f32();
    this.dyn = f32(); this.z = f32();
    this.bsrc = new Int32Array(n); this.bkind = new Uint8Array(n); this.bconv = f32(); this.bn = new Float32Array(3 * n);
    this.bdist = f32(); this.queue = new Int32Array(n);
    // 8x8 world tiles carrying the list of frames that may be present
    const W = this.WN = N / 8, wt = 6 * W * W; this.wt = wt;
    this.wtile = new Int32Array(n); this.wcells = new Int32Array(n); this.maskLo = new Uint32Array(wt); this.maskHi = new Uint32Array(wt);
    const fillc = new Int32Array(wt);
    for (let c = 0; c < n; c++) {
      const f = (c / (N * N)) | 0, r = c - f * N * N, j = (r / N) | 0, i = r % N, t = (f * W + (j >> 3)) * W + (i >> 3);
      this.wtile[c] = t; this.wcells[t * 64 + fillc[t]++] = c;
    }
    const sets = Array.from({ length: wt }, () => new Set());
    for (let c = 0; c < n; c++) for (let k = 0; k < 8; k++) sets[this.wtile[c]].add(this.wtile[g.nb[c * 8 + k]]);
    this.tnb = sets.map(s => [...s]);
    this.time = 0;              // Myr, forward; negative = before present
    this.hotspots = [];
    this.history = null; this.mos = null;
    this.natural = true; this.events = []; this.spread = 0; this.slab = 0;
    this.stepNo = 0; this.polHit = new Float32Array(MAXF * MAXF); this.slabLen = new Float32Array(MAXF * MAXF); this.subCells = this.colCells = 0;
  }

  // --- crust storage -------------------------------------------------------------------------
  alloc(nb) {
    const old = this.cap || 0; this.cap = nb;
    for (const k of FIELDS) { const a = new Float32Array(nb * 256); if (old) a.set(this['p' + k]); this['p' + k] = a; }
    const o = new Uint8Array(nb * 256); if (old) o.set(this.own); this.own = o; // 1 = crust, 2 = crust lost since (no present-day twin)
    const bf = new Int16Array(nb).fill(-1), bt = new Int32Array(nb); if (old) { bf.set(this.blkF); bt.set(this.blkT); }
    this.blkF = bf; this.blkT = bt; this.flag = new Uint8Array(nb);
  }
  slot(f, l) { // pool index of frame f's local cell l, allocating its block if needed
    const s = this.tix[l], t = f * this.TT + (s >> 8); let b = this.tiles[t];
    if (b < 0) {
      if (this.free.length) b = this.free.pop(); else { if (this.nblk >= this.cap) this.alloc(Math.ceil(this.cap * 1.4)); b = this.nblk++; }
      this.own.fill(0, b << 8, (b + 1) << 8); this.tiles[t] = b; this.blkF[b] = f; this.blkT[b] = s >> 8;
    }
    return b << 8 | (s & 255);
  }
  peek(f, l) { const s = this.tix[l], b = this.tiles[f * this.TT + (s >> 8)]; return b < 0 ? -1 : b << 8 | (s & 255); }
  put(k, T, C, A, S = 0, V = 0, own = 1) {
    this.own[k] = own; this.pT[k] = T; this.pC[k] = C; this.pA[k] = A; this.pS[k] = S; this.pV[k] = V;
    this.pfx[k] = this.pfy[k] = this.pfz[k] = 0; this.pM[k] = 1;
  }
  copy(k, s) { this.own[k] = this.own[s]; for (const f of FIELDS) { const a = this['p' + f]; a[k] = a[s]; } }

  addFrame(q = [0, 0, 0, 1], plate = null, name = '') {
    let f = this.frames.findIndex(x => !x); if (f < 0) f = this.frames.length;
    if (f >= MAXF) return -1;
    this.frames[f] = { q: q.slice(), name, drive: [0, 0, 0], hold: 0, age: 0, cells: 0 };
    this.plateOf[f] = plate == null ? f : plate; this.omega.fill(0, f * 3, f * 3 + 3);
    this.pol.fill(0, f * MAXF, (f + 1) * MAXF); for (let g = 0; g < MAXF; g++) this.pol[g * MAXF + f] = 0;
    this.setQ(f, q); return f;
  }
  setQ(f, q) {
    this.frames[f].q = q; const m = qmat(q), o = f * 9, v = this.inv;
    v[o] = m[0]; v[o + 1] = m[3]; v[o + 2] = m[6]; v[o + 3] = m[1]; v[o + 4] = m[4]; v[o + 5] = m[7]; v[o + 6] = m[2]; v[o + 7] = m[5]; v[o + 8] = m[8];
  }
  localIndex(f, x, y, z) { const v = this.inv, o = f * 9; return this.grid.index(v[o] * x + v[o + 1] * y + v[o + 2] * z, v[o + 3] * x + v[o + 4] * y + v[o + 5] * z, v[o + 6] * x + v[o + 7] * y + v[o + 8] * z); }
  worldIndex(f, l) {
    const p = this.grid.pos, x = p[3 * l], y = p[3 * l + 1], z = p[3 * l + 2], v = this.inv, o = f * 9;
    return this.grid.index(v[o] * x + v[o + 3] * y + v[o + 6] * z, v[o + 1] * x + v[o + 4] * y + v[o + 7] * z, v[o + 2] * x + v[o + 5] * y + v[o + 8] * z);
  }
  // give frame f crust at world cell x: every local cell whose centre lies in x
  addAt(f, x, set) {
    const p = this.grid.pos, l0 = this.localIndex(f, p[3 * x], p[3 * x + 1], p[3 * x + 2]); let r = -1;
    for (let k = -1; k < 8; k++) {
      const l = k < 0 ? l0 : this.grid.nb[l0 * 8 + k]; if (this.worldIndex(f, l) !== x) continue;
      const s = this.slot(f, l); if (!this.own[s]) set(s); r = s;
    }
    return r;
  }
  vel(f, x, o) { // cm/yr at world cell x
    const p = this.grid.pos, w = this.omega, a = f * 3, X = p[3 * x], Y = p[3 * x + 1], Z = p[3 * x + 2];
    o[0] = (w[a + 1] * Z - w[a + 2] * Y) * CM; o[1] = (w[a + 2] * X - w[a] * Z) * CM; o[2] = (w[a] * Y - w[a + 1] * X) * CM; return o;
  }

  // --- composite all frames onto the world grid -----------------------------------------------
  buildMasks() {
    const { maskLo, maskHi, owner, wtile, wt, grid } = this, n = grid.n, lo = new Uint32Array(wt), hi = new Uint32Array(wt);
    for (let c = 0; c < n; c++) { const o = owner[c]; if (o === 255) continue; if (o < 32) lo[wtile[c]] |= 1 << o; else hi[wtile[c]] |= 1 << (o - 32); }
    for (let t = 0; t < wt; t++) { let a = lo[t], b = hi[t]; for (const m of this.tnb[t]) { a |= lo[m]; b |= hi[m]; } maskLo[t] = a; maskHi[t] = b; }
  }
  compose() {
    const { grid, inv, tix, tiles, own, pC, pA, pT, owner, src, act, plateOf, wcells, maskLo, maskHi, wt, TT, pol, flag, mos } = this;
    const pos = grid.pos, N = grid.N, cf = new Int32Array(64), clF = new Int32Array(16), clK = new Int32Array(16);
    flag.fill(0); act.fill(0); const gaps = [], moves = []; this.polHit = new Float32Array(MAXF * MAXF);
    for (let t = 0; t < wt; t++) {
      let nc = 0; for (let b = 0; b < 32; b++) { if (maskLo[t] >>> b & 1) cf[nc++] = b; if (maskHi[t] >>> b & 1) cf[nc++] = b + 32; }
      for (let e = t * 64; e < t * 64 + 64; e++) {
        const c = wcells[e], X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2]; let m = 0;
        for (let q = 0; q < nc && m < 16; q++) {
          const f = cf[q], o = f * 9;
          locate(inv[o] * X + inv[o + 1] * Y + inv[o + 2] * Z, inv[o + 3] * X + inv[o + 4] * Y + inv[o + 5] * Z, inv[o + 6] * X + inv[o + 7] * Y + inv[o + 8] * Z);
          let i = ((loc.a + 1) * 0.5 * N) | 0, j = ((loc.b + 1) * 0.5 * N) | 0; if (i >= N) i = N - 1; if (j >= N) j = N - 1;
          const s = tix[(loc.f * N + j) * N + i], b = tiles[f * TT + (s >> 8)]; if (b < 0) continue;
          const k = b << 8 | (s & 255); if (own[k]) { clF[m] = f; clK[m++] = k; }
        }
        if (m === 0) { gaps.push(c); src[c] = -1; continue; }
        let w = 0;
        const want = mos ? mos[c] : 255;
        if (m > 1) {
          for (let q = 1; q < m; q++) if (this.beats(clF[q], clK[q], clF[w], clK[w], want, owner[c])) w = q;
          for (let q = 0; q < m; q++) if (q !== w) {
            flag[clK[q] >> 8] = 1; const a = plateOf[clF[w]], b = plateOf[clF[q]];
            if (a !== b) { act[c] = 1; this.polHit[a * MAXF + b]++; } else if (!act[c]) act[c] = 2;
          }
        }
        if (mos && want !== clF[w] && pC[clK[w]] < 0.5 && want < 255) { moves.push(c, clF[w], clK[w]); }
        owner[c] = clF[w]; src[c] = clK[w];
      }
    }
    // history mode: ocean floor changes hands when the published plate boundaries reorganise
    for (let i = 0; i < moves.length; i += 3) {
      const c = moves[i], k0 = moves[i + 2], f = mos[c]; if (!this.frames[f]) continue;
      const k = this.addAt(f, c, s => this.copy(s, k0));
      if (k >= 0) { this.flag[k0 >> 8] = 1; if (!act[c]) act[c] = 2; owner[c] = f; src[c] = k; }
    }
    this.fillGaps(gaps);
  }
  // does claim (f,k) win over claim (g,h)?
  beats(f, k, g, h, want, prev) {
    const { pC, pT, own, plateOf, pol } = this;
    const a = pC[k] > 0.5 || pT[k] > 22, b = pC[h] > 0.5 || pT[h] > 22;
    if (a !== b) return a;                                    // buoyant crust stays on top
    if (own[k] !== own[h]) return own[k] < own[h];
    if (want < 255) { if (f === want) return true; if (g === want) return false; }
    const p = plateOf[f], q = plateOf[g]; if (p === q) return f === prev;
    const s = pol[p * MAXF + q] - pol[q * MAXF + p];
    if (s !== 0) return s > 0;
    return f === prev;
  }
  fillGaps(gaps) {
    const { grid, owner, src, plateOf, mos } = this, nb = grid.nb, cnt = new Map(); let left = gaps; this.newCrust = 0;
    for (const c of gaps) owner[c] = 255;
    for (let pass = 0; pass < 12 && left.length; pass++) {
      const next = [], done = [];
      for (const c of left) {
        cnt.clear(); let cont = 0, tot = 0, sT = 0, any = -1;
        for (let k = 0; k < 8; k++) {
          const m = nb[c * 8 + k], o = owner[m]; if (o === 255 || src[m] < 0) continue; tot++; any = m;
          cnt.set(o, (cnt.get(o) || 0) + (k < 4 ? 1.4 : 1)); if (this.pC[src[m]] > 0.5) { cont++; sT += this.pT[src[m]]; }
        }
        if (!tot && !mos) { next.push(c); continue; }
        let f = -1, best = -1, plates = new Set();
        for (const [o, v] of cnt) { plates.add(plateOf[o]); const s = v + ((o + this.stepNo + c) % 2) * 0.7; if (s > best) { best = s; f = o; } }
        let same = plates.size === 1 && tot >= 5;
        if (!same && plates.size > 1 && f >= 0 && this.closing(c, plateOf[f])) same = 2; // a rounding hole on a convergent front, not a rift
        if (mos && !same && cont < 5 && this.frames[mos[c]]) f = mos[c];
        if (f < 0) { next.push(c); continue; }
        done.push(c, f, any, +same, cont, cont ? sT / cont : 0);
      }
      for (let i = 0; i < done.length; i += 6) {
        const c = done[i], f = done[i + 1], any = done[i + 2], cont = done[i + 4], aT = done[i + 5]; let k;
        if (done[i + 3] === 2) { owner[c] = f; src[c] = src[any]; for (let q = 0; q < 8; q++) { const m = nb[c * 8 + q]; if (owner[m] === f && src[m] >= 0) { src[c] = src[m]; break; } } continue; }
        if (done[i + 3] && any >= 0 && src[any] >= 0) { const s0 = src[any]; k = this.addAt(f, c, s => this.copy(s, s0)); }
        else if (cont >= 4 && aT > 15) { // continental rift: stretch what is there
          const t = aT * 0.62; k = this.addAt(f, c, s => this.put(s, t, 1, 0, 0.4, 0.3, 2)); this.newCrust++;
          for (let q = 0; q < 8; q++) { const m = nb[c * 8 + q]; this.dT[m] -= t / 10; }
        } else { k = this.addAt(f, c, s => this.put(s, T_OCEAN + noise3(s * 0.37, c * 0.11, 3.3) * 0.5, 0, 0)); this.newCrust++; }
        if (k < 0) { // no local cell centred here (sampling hole): borrow a neighbour for display
          const l = this.localIndex(f, grid.pos[3 * c], grid.pos[3 * c + 1], grid.pos[3 * c + 2]);
          for (let q = 0; q < 8 && k < 0; q++) { const s = this.peek(f, grid.nb[l * 8 + q]); if (s >= 0 && this.own[s]) k = s; }
          if (k < 0 && any >= 0) k = src[any];
        }
        owner[c] = f; src[c] = k;
      }
      left = next;
    }
  }

  closing(c, p) { // are plate p and its neighbours around gap c moving together rather than apart?
    const { grid, owner, plateOf } = this, { pos, nb } = grid, a = [0, 0, 0, 0], b = [0, 0, 0, 0], v1 = [0, 0, 0], v2 = [0, 0, 0]; let fa = -1, fb = -1;
    for (let k = 0; k < 8; k++) { const m = nb[c * 8 + k], o = owner[m]; if (o === 255) continue; const s = plateOf[o] === p ? (fa = o, a) : (fb = o, b); s[0] += pos[3 * m]; s[1] += pos[3 * m + 1]; s[2] += pos[3 * m + 2]; s[3]++; }
    if (fa < 0 || fb < 0) return false; this.vel(fa, c, v1); this.vel(fb, c, v2); let d = 0, l = 0;
    for (let i = 0; i < 3; i++) { const n = a[i] / a[3] - b[i] / b[3]; d += n * (v1[i] - v2[i]); l += n * n; }
    return d / Math.sqrt(l + 1e-12) < 0.15;
  }

  // crust that lost its claim is recycled (ocean) or its volume stacked into the orogen (continent)
  consume() {
    const { own, blkF, blkT, flag, tinv, act, owner, gain, pT, pC, pS, plateOf, dC } = this; let sub = 0, col = 0;
    for (let b = 0; b < this.nblk; b++) {
      if (!flag[b] || blkF[b] < 0) continue;
      const f = blkF[b], t = blkT[b] << 8; let live = 0;
      for (let k = b << 8, e = 0; e < 256; e++, k++) {
        if (!own[k]) continue; live++;
        const c = this.worldIndex(f, tinv[t | e]); const a = act[c]; if (!a || owner[c] === f) continue;
        if (a === 1 && plateOf[owner[c]] !== plateOf[f]) {
          if (pC[k] > 0.5) { gain[c] += pT[k] + pS[k] * 0.8; col++; }
          else { const x = Math.max(0, pT[k] - 8) * 0.8 + pS[k] * 0.4; gain[c] += x; if (x > 5) dC[c] += 0.5 * pC[k]; sub++; }
        }
        own[k] = 0; live--;
      }
      if (!live) { this.tiles[f * this.TT + blkT[b]] = -1; blkF[b] = -1; this.free.push(b); }
    }
    this.subCells = sub; this.colCells = col;
  }

  // smooth crust fields on the world grid (bilinear in the owning frame, ignoring foreign cells)
  sample() {
    const { grid, inv, tix, tiles, own, owner, src, pT, pC, pA, pS, T, C, A, S, TT } = this, pos = grid.pos, N = grid.N, n = grid.n;
    for (let c = 0; c < n; c++) {
      const f = owner[c], k0 = src[c], o = f * 9, X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2];
      if (k0 < 0) { T[c] = T_OCEAN; C[c] = 0; A[c] = 0; S[c] = 0; continue; }
      locate(inv[o] * X + inv[o + 1] * Y + inv[o + 2] * Z, inv[o + 3] * X + inv[o + 4] * Y + inv[o + 5] * Z, inv[o + 6] * X + inv[o + 7] * Y + inv[o + 8] * Z);
      const u = (loc.a + 1) * 0.5 * N - 0.5, v = (loc.b + 1) * 0.5 * N - 0.5, i = Math.floor(u), j = Math.floor(v);
      if (i < 0 || j < 0 || i >= N - 1 || j >= N - 1) { T[c] = pT[k0]; C[c] = pC[k0]; A[c] = pA[k0]; S[c] = pS[k0]; continue; }
      const fu = u - i, fv = v - j; let w = 0, t = 0, cc = 0, a = 0, s = 0; const cont = pC[k0] > 0.5;
      for (let q = 0; q < 4; q++) {
        const l = (loc.f * N + j + (q >> 1)) * N + i + (q & 1), x = tix[l], b = tiles[f * TT + (x >> 8)]; if (b < 0) continue;
        const k = b << 8 | (x & 255); if (!own[k] || (pC[k] > 0.5) !== cont) continue; // keep continental margins crisp
        const g = ((q & 1) ? fu : 1 - fu) * ((q >> 1) ? fv : 1 - fv); w += g; t += g * pT[k]; cc += g * pC[k]; a += g * pA[k]; s += g * pS[k];
      }
      if (w > 1e-3) { w = 1 / w; T[c] = t * w; C[c] = cc * w; A[c] = a * w; S[c] = s * w; } else { T[c] = pT[k0]; C[c] = pC[k0]; A[c] = pA[k0]; S[c] = pS[k0]; }
    }
  }

  // --- plate boundaries: classify by relative motion, then measure distance to them ---------------
  boundaries(dt) {
    const { grid, owner, plateOf, C, A, T, bsrc, bkind, bconv, bn, bdist, queue, pol } = this, { nb, pos, n } = { nb: grid.nb, pos: grid.pos, n: grid.n };
    bsrc.fill(-1); bkind.fill(0); let qt = 0; const v1 = [0, 0, 0], v2 = [0, 0, 0];
    const ageS = new Float32Array(MAXF * MAXF), ageN = new Float32Array(MAXF * MAXF); this.contacts = [];
    let spread = 0;
    for (let c = 0; c < n; c++) {
      const f = owner[c], b0 = c * 8;
      if (owner[nb[b0]] === f && owner[nb[b0 + 1]] === f && owner[nb[b0 + 2]] === f && owner[nb[b0 + 3]] === f) continue;
      const p = plateOf[f]; let nx = 0, ny = 0, nz = 0, vx = 0, vy = 0, vz = 0, m = 0, oc = 0, op = -1, oA = 0;
      for (let k = 0; k < 8; k++) {
        const d = nb[c * 8 + k], g = owner[d]; if (g === f || plateOf[g] === p) continue;
        nx += pos[3 * d] - pos[3 * c]; ny += pos[3 * d + 1] - pos[3 * c + 1]; nz += pos[3 * d + 2] - pos[3 * c + 2];
        this.vel(g, c, v2); vx -= v2[0]; vy -= v2[1]; vz -= v2[2]; m++; oc += C[d] > 0.5 || T[d] > 22 ? 1 : 0; op = plateOf[g]; oA += A[d];
      }
      if (!m) continue;
      this.vel(f, c, v1); vx = vx / m + v1[0]; vy = vy / m + v1[1]; vz = vz / m + v1[2];
      let l = Math.hypot(nx, ny, nz); if (l < 1e-9) l = 1; nx /= l; ny /= l; nz /= l;
      const conv = vx * nx + vy * ny + vz * nz, tot = Math.hypot(vx, vy, vz); let kind;
      const self = C[c] > 0.5 || T[c] > 22, other = oc > m / 2;
      if (conv > 0.25 && conv > 0.12 * tot) {
        if (self && other) kind = KIND.COLL; else if (self) kind = KIND.OVER; else if (other) kind = KIND.SUB;
        else {
          const i = p * MAXF + op; ageS[i] += A[c]; ageN[i]++;
          const s = pol[i] - pol[op * MAXF + p]; kind = s >= 0 ? KIND.OVER : KIND.SUB;
        }
      } else if (conv < -0.25 && conv < -0.12 * tot) { kind = KIND.DIV; spread -= conv; } else kind = KIND.TRANS;
      bsrc[c] = c; bkind[c] = kind; bconv[c] = kind === KIND.TRANS ? tot : Math.abs(conv); bn[3 * c] = nx; bn[3 * c + 1] = ny; bn[3 * c + 2] = nz; queue[qt++] = c; bdist[c] = 0;
      if (kind !== KIND.TRANS) this.contacts.push(c, p, op, kind, conv); else if (self && other) this.contacts.push(c, p, op, SUTURE, conv);
    }
    this.spread = spread;
    // slab length per (sinking, overriding) plate pair: pull only develops as lithosphere descends
    const sl = this.slabLen, sum = new Map();
    for (let i = 0; i < this.contacts.length; i += 5) if (this.contacts[i + 3] === KIND.SUB) { const k = this.contacts[i + 1] * MAXF + this.contacts[i + 2], e = sum.get(k) || [0, 0]; e[0] += this.contacts[i + 4]; e[1]++; sum.set(k, e); }
    for (let k = 0; k < sl.length; k++) if (sl[k] > 0 && !sum.has(k)) sl[k] *= Math.exp(-dt / 8);
    for (const [k, e] of sum) sl[k] = Math.min(900, sl[k] + Math.max(0, e[0] / e[1] - 1.5) * 10 * dt);
    // subduction polarity between two ocean plates: the older, denser one goes down, and stays down
    const decay = Math.exp(-dt / 12);
    for (let a = 0; a < MAXF; a++) for (let b = 0; b < a; b++) {
      const i = a * MAXF + b, j = b * MAXF + a; pol[i] *= decay; pol[j] *= decay;
      pol[i] += (this.polHit[i] || 0) * 0.05; pol[j] += (this.polHit[j] || 0) * 0.05;
      if (pol[i] < 0.01 && pol[j] < 0.01) pol[i] = pol[j] = 0;
      if (!pol[i] && !pol[j] && ageN[i] && ageN[j]) { if (ageS[i] / ageN[i] < ageS[j] / ageN[j]) pol[i] = 1; else pol[j] = 1; }
      const mx = Math.max(pol[i], pol[j]); if (mx > 5) { pol[i] *= 5 / mx; pol[j] *= 5 / mx; }
    }
    // breadth-first distance to the nearest boundary, staying on the same plate (~600 km)
    for (let h = 0, end = qt; h < end; h++) {
      const c = queue[h], s = bsrc[c]; if (bdist[c] > 620) continue;
      const p = plateOf[owner[c]];
      for (let k = 0; k < 4; k++) {
        const d = nb[c * 8 + k]; if (bsrc[d] >= 0 || plateOf[owner[d]] !== p) continue;
        bsrc[d] = s; bkind[d] = bkind[s];
        const x = pos[3 * d] - pos[3 * s], y = pos[3 * d + 1] - pos[3 * s + 1], z = pos[3 * d + 2] - pos[3 * s + 2]; bdist[d] = R * Math.sqrt(x * x + y * y + z * z);
        queue[end++] = d;
      }
      qt = end;
    }
    this.nearN = qt;
  }

  // --- mountain building, arcs, hotspots -> thickness changes --------------------------------------
  build(dt) {
    const { grid, owner, plateOf, C, A, T, S, bsrc, bkind, bconv, bn, bdist, queue, gain, tmp, dT, dC, dV, dyn, inv } = this, { nb, pos, n } = { nb: grid.nb, pos: grid.pos, n: grid.n };
    const v = [0, 0, 0]; dyn.fill(0);
    for (let h = 0; h < this.nearN; h++) {
      const c = queue[h], s = bsrc[c], kind = bkind[c], d = bdist[c], sp = bconv[s];
      const o = owner[c] * 9, X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2];
      if (kind === KIND.OVER) {
        // volcanic arc where the slab passes ~100 km depth, strung out as discrete centres
        const lx = (inv[o] * X + inv[o + 1] * Y + inv[o + 2] * Z) * 45, ly = (inv[o + 3] * X + inv[o + 4] * Y + inv[o + 5] * Z) * 45, lz = (inv[o + 6] * X + inv[o + 7] * Y + inv[o + 8] * Z) * 45;
        const patch = Math.max(0.25, 1 + 1.5 * noise3(lx, ly, lz));
        const arc = Math.exp(-(((d - 170) / 60) ** 2)), k = Math.min(1.4, sp / 7) * dt, cont = C[c] > 0.5;
        // overriding plate advancing on the trench -> Andean shortening; retreating -> thin back-arc
        this.vel(owner[c], s, v); const adv = Math.max(-1, Math.min(1.6, (v[0] * bn[3 * s] + v[1] * bn[3 * s + 1] + v[2] * bn[3 * s + 2]) / 2.5));
        const room = Math.max(0, 1 - Math.max(0, T[c] - (cont ? 55 : 20)) / 15);
        if (cont) {
          const belt = Math.exp(-(((d - 230) / 170) ** 2));
          dT[c] += k * room * (arc * 0.16 * patch + belt * (0.10 + 0.55 * Math.max(0, adv)));
          if (adv > 0) this.addFold(c, bn, s, k * belt * adv * 0.05);
        } else { dT[c] += k * room * arc * 0.62 * patch; dC[c] += k * arc * 0.012 * patch; }
        dV[c] += k * arc * 0.35 * patch;
        dyn[c] = -1.6 * Math.exp(-d / 45) * (cont ? 0.6 : 1) * Math.min(1, sp / 4); // forearc drag
      } else if (kind === KIND.SUB) {
        const w = Math.min(1, sp / 4); dyn[c] = w * (-(2.2 + 0.012 * A[c]) * Math.exp(-((d / 62) ** 2)) + 0.35 * Math.exp(-(((d - 150) / 60) ** 2))); // trench and outer rise
      } else if (kind === KIND.DIV && C[c] > 0.5) {
        dyn[c] = 0.75 * Math.exp(-(((d - 110) / 90) ** 2)) - 0.45 * Math.exp(-((d / 38) ** 2)); // hot rift shoulders, axial graben
        dV[c] += dt * 0.06 * Math.exp(-((d / 90) ** 2));
      } else if (kind === KIND.TRANS && C[c] > 0.5) {
        const k = Math.min(1, sp / 4) * dt * Math.exp(-((d / 70) ** 2));
        dT[c] += 0.12 * k * noise3(X * 60, Y * 60, Z * 60) * 2; this.addFold(c, bn, s, k * 0.006);
      }
    }
    // spread the crust consumed at collision fronts into a belt a few hundred km wide
    if (this.colCells + this.subCells) {
      const list = []; const mark = tmp; mark.fill(0);
      for (let c = 0; c < n; c++) if (gain[c] > 0) { list.push(c); mark[c] = 1; }
      for (let r = 0, a = 0; r < 9; r++) { const e = list.length; for (; a < e; a++) for (let k = 0; k < 4; k++) { const m = nb[list[a] * 8 + k]; if (!mark[m]) { mark[m] = 1; list.push(m); } } }
      const out = new Float32Array(list.length);
      for (let r = 0; r < 9; r++) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i], p = plateOf[owner[c]], cc = C[c] > 0.4; let s = 0;
          for (let k = 0; k < 4; k++) { const m = nb[c * 8 + k]; if (mark[m] && (cc ? C[m] > 0.4 : plateOf[owner[m]] === p && C[m] <= 0.4)) s += gain[m] - gain[c]; }
          out[i] = s * 0.2;
        }
        for (let i = 0; i < list.length; i++) gain[list[i]] += out[i];
      }
      for (let i = 0; i < list.length; i++) {
        const c = list[i], q = gain[c]; if (q <= 0) continue;
        dT[c] += q; gain[c] = 0; const s = bsrc[c]; if (s >= 0 && C[c] > 0.4) this.addFold(c, bn, s, q * 0.05);
      }
    }
    // thick hot crust flows: this is what caps ranges near 5-6 km and grows plateaus sideways
    for (let c = 0; c < n; c++) {
      if (T[c] < 52) continue;
      if (T[c] > 58) dT[c] -= Math.min(6, (T[c] - 58) * dt * 0.10); // dense roots founder into the mantle
      for (let k = 0; k < 4; k++) {
        const m = nb[c * 8 + k], d = T[c] - T[m]; if (d <= 0 || C[m] < 0.4) continue;
        const q = Math.min(d * 0.12, d * dt * 0.012 * Math.exp((Math.min(T[c], 80) - 60) / 6)); dT[c] -= q; dT[m] += q;
      }
    }
    for (const hs of this.hotspots) {
      const heat = hs.s || 1;
      if (!hs.cells) { const s = new Set([grid.index(...hs.p)]); for (const c of s) { if (s.size > 400) break; for (let k = 0; k < 4; k++) s.add(nb[c * 8 + k]); } hs.cells = [...s]; }
      for (const c of hs.cells) {
        const x = pos[3 * c] - hs.p[0], y = pos[3 * c + 1] - hs.p[1], z = pos[3 * c + 2] - hs.p[2], d = R * Math.hypot(x, y, z), g = Math.exp(-((d / 42) ** 2));
        const cap = Math.max(0, 1 - Math.max(0, T[c] - (C[c] > 0.5 ? 42 : 31)) / 6);
        dT[c] += heat * dt * (C[c] > 0.5 ? 0.5 : 9) * g * cap; dV[c] += heat * dt * 0.5 * Math.exp(-((d / 60) ** 2)); dyn[c] += heat * 0.8 * Math.exp(-((d / 420) ** 2)); // plume swell
      }
    }
  }
  addFold(c, bn, s, amt) { // accumulate shortening as a sign-free direction, in crust coordinates
    const k = this.src[c]; if (k < 0 || !(amt > 0)) return; const v = this.inv, o = this.owner[c] * 9, X = bn[3 * s], Y = bn[3 * s + 1], Z = bn[3 * s + 2];
    let x = v[o] * X + v[o + 1] * Y + v[o + 2] * Z, y = v[o + 3] * X + v[o + 4] * Y + v[o + 5] * Z, z = v[o + 6] * X + v[o + 7] * Y + v[o + 8] * Z;
    const F = this.pfx, G = this.pfy, H = this.pfz, sg = F[k] * x + G[k] * y + H[k] * z < 0 ? -amt : amt;
    F[k] += x * sg; G[k] += y * sg; H[k] += z * sg; const l = Math.hypot(F[k], G[k], H[k]); if (l > 1) { F[k] /= l; G[k] /= l; H[k] /= l; }
  }

  // write world-grid changes back into the crust they belong to
  apply(dt) {
    const { grid, own, blkF, blkT, tinv, owner, inv, dT, dS, dC, dV, pT, pS, pC, pA, pV, pM, frames } = this, pos = grid.pos, N = grid.N;
    for (const f of frames) if (f) f.cells = 0; const dv = Math.exp(-dt / 6), rem = -this.time, H = this.history, T0 = this.T0;
    for (let b = 0; b < this.nblk; b++) {
      const f = blkF[b]; if (f < 0) continue; const o = f * 9, t = blkT[b] << 8; let live = 0;
      for (let e = 0, k = b << 8; e < 256; e++, k++) {
        if (!own[k]) continue; live++; const l = tinv[t | e], x = pos[3 * l], y = pos[3 * l + 1], z = pos[3 * l + 2];
        pA[k] += dt; pV[k] *= dv;
        locate(inv[o] * x + inv[o + 3] * y + inv[o + 6] * z, inv[o + 1] * x + inv[o + 4] * y + inv[o + 7] * z, inv[o + 2] * x + inv[o + 5] * y + inv[o + 8] * z);
        const u = (loc.a + 1) * 0.5 * N - 0.5, v = (loc.b + 1) * 0.5 * N - 0.5; let i = Math.floor(u), j = Math.floor(v), w = 0, t1 = 0, s1 = 0, c1 = 0, v1 = 0;
        const base = loc.f * N;
        if (i >= 0 && j >= 0 && i < N - 1 && j < N - 1) {
          const fu = u - i, fv = v - j;
          for (let q = 0; q < 4; q++) {
            const c = (base + j + (q >> 1)) * N + i + (q & 1); if (owner[c] !== f) continue;
            const g = ((q & 1) ? fu : 1 - fu) * ((q >> 1) ? fv : 1 - fv); w += g; t1 += g * dT[c]; s1 += g * dS[c]; c1 += g * dC[c]; v1 += g * dV[c];
          }
          if (w > 0) { w = 1 / w; t1 *= w; s1 *= w; c1 *= w; v1 *= w; }
        } else {
          i = Math.min(N - 1, Math.max(0, Math.round(u))); j = Math.min(N - 1, Math.max(0, Math.round(v))); const c = (base + j) * N + i;
          if (owner[c] === f) { t1 = dT[c]; s1 = dS[c]; c1 = dC[c]; v1 = dV[c]; }
        }
        pT[k] = Math.min(76, Math.max(4, pT[k] + t1)); pS[k] = Math.max(0, pS[k] + s1); pC[k] = Math.min(1, pC[k] + c1); pV[k] = Math.min(1, pV[k] + v1);
        pM[k] *= Math.exp(-dt / 90 - Math.abs(t1) * 0.03);
        // replaying real history: continental crust relaxes onto its surveyed present-day thickness
        if (H && T0 && own[k] === 1 && pC[k] > 0.5 && rem > 0) {
          const on = T0[l] < 30 ? 185 : 60; if (rem < on) { pT[k] += (T0[l] - pT[k]) * Math.min(1, dt / (rem + dt)); pS[k] *= 1 - Math.min(1, dt / (rem + dt)); pM[k] = Math.max(pM[k], 1 - rem / on); }
        }
      }
      frames[f].cells += live;
      if (!live) { this.tiles[f * this.TT + blkT[b]] = -1; blkF[b] = -1; this.free.push(b); }
    }
    dT.fill(0); dS.fill(0); dC.fill(0); dV.fill(0);
  }

  // --- motion ------------------------------------------------------------------------------------
  // Free mode: each plate's rotation balances mantle traction, slab pull, trench drag and
  // collision resistance (all linear in velocity, so it is one 3x3 solve per plate).
  forces(dt) {
    const { frames, plateOf, omega, contacts, bn, grid, A, T, C, owner } = this, pos = grid.pos, P = new Map();
    for (let f = 0; f < frames.length; f++) if (frames[f] && plateOf[f] === f) P.set(f, { D: new Float64Array(9), b: [0, 0, 0], d: frames[f], hold: frames[f].hold > 0, off: [] });
    const addDrag = (M, c, k) => { const x = pos[3 * c], y = pos[3 * c + 1], z = pos[3 * c + 2]; M[0] += k * (1 - x * x); M[1] -= k * x * y; M[2] -= k * x * z; M[3] -= k * x * y; M[4] += k * (1 - y * y); M[5] -= k * y * z; M[6] -= k * x * z; M[7] -= k * y * z; M[8] += k * (1 - z * z); };
    for (let c = 0; c < grid.n; c += 3) { const p = P.get(plateOf[owner[c]]); if (p) addDrag(p.D, c, C[c] > 0.5 ? 6 : 3); }
    let slab = 0;
    for (const p of P.values()) {
      const w = p.hold ? 5 : 1; for (let i = 0; i < 9; i++) p.D[i] *= w;
      const d = p.d.drive, D = p.D; for (let i = 0; i < 3; i++) p.b[i] = D[i * 3] * d[0] + D[i * 3 + 1] * d[1] + D[i * 3 + 2] * d[2];
    }
    const pair = new Map();
    for (let i = 0; i < contacts.length; i += 5) {
      const c = contacts[i], a = P.get(contacts[i + 1]), b = P.get(contacts[i + 2]), kind = contacts[i + 3]; if (!a || !b) continue;
      if (kind === KIND.SUB && this.natural) { // slab pull, stronger for old cold lithosphere, limited by viscous drag on the slab
        const F = 1500 * Math.min(1, this.slabLen[contacts[i + 1] * MAXF + contacts[i + 2]] / 450) * Math.sqrt(Math.min(A[c], 100) / 60) / CM, x = pos[3 * c], y = pos[3 * c + 1], z = pos[3 * c + 2], nx = bn[3 * c], ny = bn[3 * c + 1], nz = bn[3 * c + 2];
        a.b[0] += F * (y * nz - z * ny); a.b[1] += F * (z * nx - x * nz); a.b[2] += F * (x * ny - y * nx); addDrag(a.D, c, 130 * Math.min(1, this.slabLen[contacts[i + 1] * MAXF + contacts[i + 2]] / 450) + 40); slab++;
      } else if (kind === KIND.COLL || kind === SUTURE) {
        const k = kind === SUTURE ? 80 : 25 + Math.max(0, T[c] - 38) * 14; // thick orogens push back; old sutures hold
        addDrag(a.D, c, k); const key = contacts[i + 1] * MAXF + contacts[i + 2]; let M = pair.get(key); if (!M) pair.set(key, M = new Float64Array(9)); addDrag(M, c, k);
      }
    }
    this.slab = slab;
    const sol = new Map([...P.keys()].map(f => [f, [omega[f * 3], omega[f * 3 + 1], omega[f * 3 + 2]]]));
    for (let it = 0; it < 6; it++) for (const [f, p] of P) {
      const b = p.b.slice();
      for (const [key, M] of pair) if (((key / MAXF) | 0) === f) { const w = sol.get(key % MAXF); if (w) for (let i = 0; i < 3; i++) b[i] += M[i * 3] * w[0] + M[i * 3 + 1] * w[1] + M[i * 3 + 2] * w[2]; }
      if (p.D[0] + p.D[4] + p.D[8] > 1) sol.set(f, solve3(p.D, b));
    }
    const k = 1 - Math.exp(-dt / 2.5);
    for (const [f, w] of sol) {
      const fr = frames[f], s = Math.hypot(...w) * CM, lim = s > 18 ? 18 / s : 1;
      for (let i = 0; i < 3; i++) omega[f * 3 + i] += (w[i] * lim - omega[f * 3 + i]) * k;
      fr.hold = Math.max(0, fr.hold - dt); fr.age += dt;
      const fade = Math.exp(-dt / (fr.hold > 0 ? 400 : 90)); for (let i = 0; i < 3; i++) fr.drive[i] *= fade; // mantle flow slowly forgets
    }
    for (let f = 0; f < frames.length; f++) if (frames[f] && plateOf[f] !== f) for (let i = 0; i < 3; i++) omega[f * 3 + i] = omega[plateOf[f] * 3 + i];
    // plates that have ground to a halt against each other weld together
    this.weld = this.weld || new Map(); const seen = new Map(), v1 = [0, 0, 0], v2 = [0, 0, 0];
    for (let i = 0; i < contacts.length; i += 5) if (contacts[i + 3] === KIND.COLL || contacts[i + 3] === SUTURE) {
      const c = contacts[i], a = contacts[i + 1], b = contacts[i + 2]; if (a > b) continue; this.vel(a, c, v1); this.vel(b, c, v2);
      const e = seen.get(a * MAXF + b) || [0, 0]; e[0] += Math.hypot(v1[0] - v2[0], v1[1] - v2[1], v1[2] - v2[2]); e[1]++; seen.set(a * MAXF + b, e);
    }
    for (const [key, e] of seen) if (e[1] > 12 && e[0] / e[1] < 0.6) this.weld.set(key, (this.weld.get(key) || 0) + dt); else this.weld.delete(key);
    for (const [key, t] of this.weld) if (!seen.has(key)) this.weld.delete(key); else if (t > 10) { this.weld.delete(key); this.mergePlates((key / MAXF) | 0, key % MAXF); }
  }
  plateCells(p) { let s = 0; this.frames.forEach((f, i) => { if (f && this.plateOf[i] === p) s += f.cells; }); return s; }
  mergePlates(a, b) {
    if (a === b || !this.frames[a] || !this.frames[b]) return; if (this.plateCells(b) > this.plateCells(a)) [a, b] = [b, a];
    this.events.push({ type: 'weld', a: this.frames[a].name, b: this.frames[b].name });
    for (let f = 0; f < MAXF; f++) if (this.plateOf[f] === b) { this.plateOf[f] = a; for (let i = 0; i < 3; i++) this.omega[f * 3 + i] = this.omega[a * 3 + i]; }
  }
  cleanup() {
    const { frames, plateOf } = this;
    for (let f = 0; f < frames.length; f++) {
      const fr = frames[f]; if (!fr || fr.cells > 0 || (this.history && !this.history.done)) continue;
      const heir = frames.findIndex((g, i) => g && i !== f && plateOf[i] === f);
      if (heir >= 0) { const h = frames[heir]; h.drive = fr.drive; h.hold = fr.hold; h.name = fr.name; for (let i = 0; i < MAXF; i++) if (plateOf[i] === f) plateOf[i] = heir; }
      else if (plateOf[f] === f) this.events.push({ type: 'gone', a: fr.name });
      for (let b = 0; b < this.nblk; b++) if (this.blkF[b] === f) { this.tiles[f * this.TT + this.blkT[b]] = -1; this.blkF[b] = -1; this.free.push(b); }
      frames[f] = null; plateOf[f] = -1;
    }
    // absorb slivers too small to resolve
    if (!this.history) for (let f = 0; f < frames.length; f++) if (frames[f] && plateOf[f] === f && frames[f].age > 3 && this.plateCells(f) < 45) {
      const cnt = new Map(); const nb = this.grid.nb;
      for (let c = 0; c < this.grid.n; c++) if (plateOf[this.owner[c]] === f) for (let k = 0; k < 4; k++) { const p = plateOf[this.owner[nb[c * 8 + k]]]; if (p !== f) cnt.set(p, (cnt.get(p) || 0) + 1); }
      let b = -1, m = 0; for (const [p, v] of cnt) if (v > m) { m = v; b = p; } if (b >= 0) this.mergePlates(b, f);
    }
  }
  setPush(plate, p, v, hold = 60) { // velocity v (cm/yr, tangent vector) at point p; the mantle keeps driving it
    const f = this.frames[plate]; if (!f) return; const w = [(p[1] * v[2] - p[2] * v[1]) / CM, (p[2] * v[0] - p[0] * v[2]) / CM, (p[0] * v[1] - p[1] * v[0]) / CM];
    f.drive = w; f.hold = hold; for (let i = 0; i < MAXF; i++) if (this.plateOf[i] === plate) for (let k = 0; k < 3; k++) this.omega[i * 3 + k] = w[k] * 0.6 + this.omega[i * 3 + k] * 0.4;
  }
  // cut the plate under a..b along the great circle through them; the halves start to rift apart
  split(a, b) {
    const { grid, owner, plateOf, frames, own, blkF, blkT, tinv, inv } = this, mid = norm([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
    const plate = plateOf[owner[grid.index(...mid)]]; if (plate == null || plate < 0) return null;
    const n = norm([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]); if (!isFinite(n[0])) return null;
    const total = this.plateCells(plate), made = []; let moved = 0, np = -1; const group = []; for (let f = 0; f < frames.length; f++) if (frames[f] && plateOf[f] === plate) group.push(f);
    const M = new Map();
    for (let bl = 0, end = this.nblk; bl < end; bl++) {
      const f = blkF[bl]; if (!group.includes(f)) continue; const o = f * 9;
      for (let e = 0, k = bl << 8; e < 256; e++, k++) {
        if (!this.own[k]) continue; const l = tinv[blkT[bl] << 8 | e], x = grid.pos[3 * l], y = grid.pos[3 * l + 1], z = grid.pos[3 * l + 2];
        const X = inv[o] * x + inv[o + 3] * y + inv[o + 6] * z, Y = inv[o + 1] * x + inv[o + 4] * y + inv[o + 7] * z, Z = inv[o + 2] * x + inv[o + 5] * y + inv[o + 8] * z;
        if (X * n[0] + Y * n[1] + Z * n[2] + 0.05 * fbm(X * 4, Y * 4, Z * 4, 4) < 0) continue; // rifts wander along old weaknesses
        let g = M.get(f); if (g == null) { g = this.addFrame(frames[f].q, np < 0 ? null : np, ''); if (g < 0) return null; if (np < 0) np = g; M.set(f, g); for (let i = 0; i < 3; i++) this.omega[g * 3 + i] = this.omega[f * 3 + i]; made.push(g); }
        const s = this.slot(g, l); this.copy(s, k); this.own[k] = 0; moved++; const w = this.worldIndex(g, l); if (owner[w] === f) { owner[w] = g; this.src[w] = s; }
      }
    }
    if (np < 0) return null;
    const A = frames[plate], B = frames[np]; if (moved > total * 0.98) { this.recount(); this.cleanup(); }
    B.name = this.newName(A.name); B.drive = A.drive.slice(); B.hold = 40; A.hold = 40;
    const h = [mid[1] * n[2] - mid[2] * n[1], mid[2] * n[0] - mid[0] * n[2], mid[0] * n[1] - mid[1] * n[0]]; // opening pole
    for (let i = 0; i < 3; i++) { B.drive[i] += h[i] * 1.8 / CM; A.drive[i] -= h[i] * 1.8 / CM; }
    this.recount(); this.buildMasks(); this.compose(); this.act.fill(0); this.gain.fill(0); this.polHit.fill(0); this.sample(); this.events.push({ type: 'split', a: A.name, b: B.name }); return np;
  }
  recount() { for (const f of this.frames) if (f) f.cells = 0; for (let b = 0; b < this.nblk; b++) if (this.blkF[b] >= 0) { let s = 0; for (let k = b << 8, e = k + 256; k < e; k++) s += this.own[k] ? 1 : 0; this.frames[this.blkF[b]].cells += s; } }
  newName(from) { const base = from.replace(/ (I|II|III|IV|V|VI|VII|VIII|IX|X)$/, ''), used = new Set(this.frames.filter(Boolean).map(f => f.name)); for (const r of ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']) if (!used.has(base + ' ' + r)) return base + ' ' + r; return base; }

  regroupHistory() { // in the replay, a frame belongs to whichever published plate it mostly lies on
    const { frames, plateOf, owner, mos, grid } = this, cnt = new Int32Array(MAXF * MAXF); if (!mos) return;
    for (let c = 0; c < grid.n; c++) if (owner[c] < MAXF) cnt[owner[c] * MAXF + mos[c]]++;
    const home = frames.map((_, f) => { let b = f, m = 0; for (let k = 0; k < MAXF; k++) if (cnt[f * MAXF + k] > m) { m = cnt[f * MAXF + k]; b = k; } return [b, m]; }), root = new Map();
    home.forEach(([h, m], f) => { if (frames[f] && (!root.has(h) || m > root.get(h)[1])) root.set(h, [f, m]); });
    for (let f = 0; f < frames.length; f++) if (frames[f]) plateOf[f] = root.get(home[f][0])[0];
  }
  leaveHistory() { // hand control from the published rotations to the force balance
    if (!this.history) return; const { frames, plateOf, omega } = this; this.recount();
    this.regroupHistory(); for (const p of this.plateList()) if (this.time < -1) frames[p.id].name = p.name;
    for (let f = 0; f < frames.length; f++) if (frames[f]) { const p = plateOf[f]; for (let i = 0; i < 3; i++) omega[f * 3 + i] = omega[p * 3 + i]; frames[f].drive = [omega[p * 3], omega[p * 3 + 1], omega[p * 3 + 2]]; frames[f].hold = 0; frames[f].age = 0; }
    this.history = null; this.mos = null; this.pol.fill(0); this.cleanup();
  }
  maxSpeed(min = 1) { let m = 0; for (let f = 0; f < this.frames.length; f++) if (this.frames[f] && this.frames[f].cells >= min) m = Math.max(m, Math.hypot(this.omega[f * 3], this.omega[f * 3 + 1], this.omega[f * 3 + 2]) * CM); return m; }

  // advance the plates; returns the time actually taken (limited so big plates move ~2 cells, small ones 5)
  move(dtMax) {
    const H = this.history, cell = this.grid.cell / 10; let dt = Math.min(dtMax, 2.1 * cell / Math.max(0.5, this.maxSpeed(4000)), 5 * cell / Math.max(0.5, this.maxSpeed()));
    if (H) {
      dt = Math.min(dt, 2, -this.time); if (dt < 1e-6) dt = Math.max(dt, 0);
      this.time += dt; if (this.time > -1e-6) this.time = 0; H.pose(this, -this.time, dt);
    } else {
      this.time += dt;
      for (let f = 0; f < this.frames.length; f++) if (this.frames[f]) this.setQ(f, qnorm(qmul(qfromw([this.omega[f * 3], this.omega[f * 3 + 1], this.omega[f * 3 + 2]], dt), this.frames[f].q)));
    }
    this.stepNo++; this.buildMasks();
    if (this.mos) { const { mos, wtile, maskLo, maskHi } = this; for (let c = 0; c < this.grid.n; c++) { const o = mos[c]; if (o < 32) maskLo[wtile[c]] |= 1 << o; else if (o < 64) maskHi[wtile[c]] |= 1 << (o - 32); } }
    this.compose(); this.consume(); this.sample();
    if (H && this.stepNo % 3 === 0) this.regroupHistory();
    this.boundaries(dt); this.build(dt);
    if (!H) this.forces(dt);
    return dt;
  }
  finish(dt) { this.apply(dt); if (this.history && this.time >= 0) this.history.present(this); if (!this.history) this.cleanup(); if (this.history && this.time >= 0) this.leaveHistory(); }

  plateList() {
    const out = [], { frames, plateOf, omega, C, owner, grid } = this, m = new Map();
    for (let c = 0; c < grid.n; c++) { const p = plateOf[owner[c]]; let e = m.get(p); if (!e) m.set(p, e = { n: 0, cont: 0, x: 0, y: 0, z: 0 }); e.n += grid.area[c]; if (C[c] > 0.5) e.cont += grid.area[c]; e.x += grid.pos[3 * c]; e.y += grid.pos[3 * c + 1]; e.z += grid.pos[3 * c + 2]; }
    for (const [p, e] of m) { if (!frames[p]) continue; const c = norm([e.x, e.y, e.z]), w = [omega[p * 3], omega[p * 3 + 1], omega[p * 3 + 2]]; out.push({ id: p, name: frames[p].name, area: e.n, cont: e.cont / e.n, c, w, speed: Math.hypot(w[1] * c[2] - w[2] * c[1], w[2] * c[0] - w[0] * c[2], w[0] * c[1] - w[1] * c[0]) * CM, held: frames[p].hold > 0 }); }
    if (this.history) { // name the great landmasses of the past
      const has = (p, n) => frames.some((f, i) => f && f.name === n && plateOf[i] === p && f.cells > 200);
      for (const o of out) { const af = has(o.id, 'Africa'), na = has(o.id, 'North America'), sa = has(o.id, 'South America'), eu = has(o.id, 'Eurasia'); if (af && na && sa) o.name = 'Pangaea'; else if (af && sa && has(o.id, 'Antarctica')) o.name = 'Gondwana'; else if (na && eu) o.name = 'Laurasia'; else if (af && sa) o.name = 'West Gondwana'; else if (has(o.id, 'Antarctica') && has(o.id, 'Australia')) o.name = has(o.id, 'India') ? 'East Gondwana' : 'Australia–Antarctica'; }
    }
    return out.sort((a, b) => b.area - a.area);
  }
}
export function norm(v) { const l = Math.hypot(...v); return v.map(x => x / l); }
function solve3(m, b) {
  const [a, c, d, e, f, g, h, i, j] = m, A = f * j - g * i, B = g * h - e * j, D = e * i - f * h, det = a * A + c * B + d * D; if (Math.abs(det) < 1e-12) return [0, 0, 0];
  return [(b[0] * A + b[1] * (d * i - c * j) + b[2] * (c * g - d * f)) / det, (b[0] * B + b[1] * (a * j - d * h) + b[2] * (d * e - a * g)) / det, (b[0] * D + b[1] * (c * h - a * i) + b[2] * (a * f - c * e)) / det];
}
