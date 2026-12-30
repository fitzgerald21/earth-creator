// Everything that happens on top of the plates: sea level, winds and rain, rivers and lakes,
// erosion, sediment. Heights in km, discharge in km^3/yr, precipitation in m/yr.
import { Grid, R, rng } from './grid.js';
import { isostasy, AIRY } from './tectonics.js';

export const K_EROSION = 5.0;   // km/Myr per sqrt(km^3/yr) of discharge per unit slope
// Moisture-budget coefficients, calibrated against annual rainfall at 46 present-day stations (tools/calibrate-climate.mjs)
export const CLIM = { sub: 0.0225, itcz: 0.024, storm: 0.132, conv: 0.0693, recyc: 0.92, evap: 0.034, oro: 0.0452, lee: 0.244, eddy: 0.435, eddyT: 0.0765, mon: 0.1, gyre: 0.756, cold: 0.569, warm: 0.104, scale: 6, rh: 0.122, turn: 0.698, sink: 0.241, shift: 0.28, dry: 0.31, wet: 1.37 };
export function seaLevelTemp(latSin, dT) { // annual mean at sea level, polar-amplified warming
  const s = Math.abs(latSin); return 27.5 - 44.5 * Math.pow(s, 3.25) + dT * (0.6 + 1.3 * s * s);
}
export function pet(T) { return 0.0589 * Math.max(0, Math.min(30, T)); }               // Holdridge
export function runoff(P, T) { const e = pet(T); return P - P * e / Math.sqrt(P * P + e * e + 1e-9); } // Budyko

export class Surface {
  constructor(tec) {
    this.tec = tec; const g = this.grid = tec.grid, n = g.n, N = g.N; const f32 = () => new Float32Array(n);
    this.sea = 0; this.volume = 1.335e9; this.dTemp = 0; this.seaOffset = 0;
    this.z = f32(); this.P = f32(); this.Tsl = f32(); this.Q = f32(); this.lake = f32(); this.rcv = new Int32Array(n).fill(-1); this.Qs = f32();
    this.fill = f32(); this.order = new Int32Array(n); this.state = new Uint8Array(n); this.basin = new Int32Array(n);
    this.hz = new Float32Array(n + 1); this.hc = new Int32Array(n + 1); this.erate = f32();
    // climate runs on a grid four times as coarse, one season per step, carrying its state forward
    const c = this.cg = new Grid(N / 4), m = c.n; const g32 = () => new Float32Array(m);
    this.ch = g32(); this.co = g32(); this.ct = g32(); this.land = g32(); this.q = [g32(), g32()]; this.cp = [g32(), g32()]; this.cpa = g32(); this.cold = g32(); this.lee = g32(); this.tmp = g32();
    this.w = [new Float32Array(m * 8), new Float32Array(m * 8)]; this.conv = [new Float32Array(m).fill(1), new Float32Array(m).fill(1)]; this.wind = [new Float32Array(m * 2), new Float32Array(m * 2)]; this.itcz = [g32(), g32()]; this.tick = 0;
    this.c2 = new Int32Array(n); for (let k = 0; k < n; k++) { const f = (k / (N * N)) | 0, r = k - f * N * N; this.c2[k] = (f * N / 4 + (((r / N) | 0) >> 2)) * N / 4 + ((r % N) >> 2); }
    this.jit = new Float32Array(8192); const rr = rng(5); for (let k = 0; k < 8192; k++) this.jit[k] = 0.8 + 0.4 * rr();
    this.lat = g32(); for (let k = 0; k < m; k++) this.lat[k] = Math.asin(c.pos[3 * k + 1]) * 180 / Math.PI;
  }

  elevation(dt = 0) {
    const { tec, z, grid } = this, { T, C, A, S, dyn } = tec, n = grid.n;
    if (!this.dyn) { this.dyn = new Float32Array(n); this.dyn.set(dyn); }
    const k = dt ? 1 - Math.exp(-dt / 1.2) : 1, d = this.dyn; // trenches and swells settle in rather than flicker
    for (let c = 0; c < n; c++) { d[c] += (dyn[c] - d[c]) * k; z[c] = isostasy(T[c], C[c], A[c], S[c]) + d[c]; }
    // flexure: a range bends the plate under its neighbours, making a foreland basin
    if (!this.load) { this.load = new Float32Array(n); this.lt = new Float32Array(n); }
    const { load, lt } = this, nb = grid.nb;
    for (let c = 0; c < n; c++) load[c] = C[c] > 0.5 ? Math.max(0, z[c] - 1.2) : 0;
    for (let r = 0; r < 4; r++) { for (let c = 0; c < n; c++) { const b = c * 8; lt[c] = load[c] * 0.4 + 0.15 * (load[nb[b]] + load[nb[b + 1]] + load[nb[b + 2]] + load[nb[b + 3]]); } load.set(lt); }
    for (let c = 0; c < n; c++) { const s = load[c] - Math.max(0, z[c] - 1.2); if (s > 0 && C[c] > 0.5) z[c] -= Math.min(0.5, 0.22 * s); }
  }

  // sea level from a fixed volume of water poured onto the current relief
  seaLevel(limit) {
    const { z, grid } = this, B = 2400, h = this.hist || (this.hist = new Float64Array(B)); h.fill(0);
    for (let c = 0; c < grid.n; c++) h[Math.max(0, Math.min(B - 1, ((z[c] + 13) * 100) | 0))] += grid.area[c];
    let V = 0, A = 0, i = 0; for (; i < B - 1; i++) { A += h[i]; V += A * 0.01; if (V >= this.volume) break; }
    let s = (i + 1) / 100 - 13 - (V - this.volume) / Math.max(1, A); s = Math.max(-4, Math.min(4, s));
    if (limit) { const t = Math.max(limit[0], Math.min(limit[1], s)); s = t; }
    this.sea = this.seaOffset + s; return this.sea;
  }
  oceanVolumeAt(level) { let v = 0; for (let c = 0; c < this.grid.n; c++) v += Math.max(0, level - this.z[c]) * this.grid.area[c]; return v; }

  climate(iter) {
    const { cg, c2, ch, co, ct, lat, land, tmp, z, sea, grid } = this, dTemp = this.dTemp + (this.dUser || 0), m = cg.n, n = grid.n, nb = cg.nb, K = CLIM;
    ch.fill(0); co.fill(0); for (let c = 0; c < n; c++) { const h = z[c] - sea; if (h > 0) ch[c2[c]] += h * 0.0625; else co[c2[c]] += 0.0625; }
    const rebuild = this.tick % 6 === 0 || iter > 20;
    if (rebuild) {
      // continentality: land fraction felt over ~600 km, relaxed onwards from the last step
      for (let r = iter > 20 ? 90 : 10; r > 0; r--) { for (let c = 0; c < m; c++) { const b = c * 8; tmp[c] = 0.044 * (1 - co[c]) + 0.239 * (land[nb[b]] + land[nb[b + 1]] + land[nb[b + 2]] + land[nb[b + 3]]); } land.set(tmp); }
    }
    for (let c = 0; c < m; c++) { // annual mean sea-level temperature; oceans even out the poles
      const s = Math.abs(cg.pos[3 * c + 1]); ct[c] = seaLevelTemp(s, dTemp) + (1 - land[c]) * 6.5 * s * s - Math.max(0, land[c] - 0.6) * 12 * s * s + 5.5 * land[c] * Math.exp(-(((Math.abs(lat[c]) - 21) / 11) ** 2)); // hot subtropical interiors
    }
    const seasons = iter > 20 ? [0, 1] : [(this.tick >> 0) & 1];
    for (const s of seasons) {
      if (rebuild || iter > 20 || this.tick % 6 === 1) this.winds(s);
      const q = this.q[s], P = this.cp[s], W = this.w[s], conv = this.conv[s], sg = s ? -1 : 1, itcz = this.itcz[s];
      const r = this.rr || (this.rr = new Float32Array(m)), cap = this.cap || (this.cap = new Float32Array(m)), dyn = this.dynP || (this.dynP = new Float32Array(m)), sst = this.sst || (this.sst = new Float32Array(m));
      for (let c = 0; c < m; c++) {
        const L = lat[c], a = L - itcz[c], e = Math.abs(a);
        const dry = this.cold[c] * Math.exp(-(((Math.abs(L) - 20) / 13) ** 2)); // cold upwelling and sinking air off subtropical west coasts
        r[c] = (K.sub + K.itcz * Math.exp(-((a / 11) ** 2)) + K.storm * Math.exp(-(((e - 48) / 17) ** 2))) * (1 - K.cold * dry) * (1 - Math.min(0.97, K.sink) * Math.exp(-(((e - 24) / 11) ** 2)) * this.lee[c]) * (1 + K.warm * (1 - co[c]) * Math.min(1, Math.max(0, (ct[c] + sg * Math.sign(L) * 8 * land[c] - 8) / 14)));
        const seas = sg * Math.sign(L) * Math.min(1, Math.abs(L) / 45) * (4 + 14 * land[c]), t = ct[c] + seas - 6.5 * ch[c];
        const band = Math.abs(L) - Math.max(0, itcz[c] * Math.sign(L)) + 5; // rain falls on the equatorward side of the convergence line; air sinks ~25 degrees away
        dyn[c] = (1 + K.wet * Math.exp(-((band / 9) ** 2))) * (1 - Math.min(0.97, K.dry) * Math.exp(-(((e - 25) / 11) ** 2)) * Math.min(1, 0.35 + this.lee[c] * 0.8)) * (1 - 0.8 * dry);
        cap[c] = Math.exp(0.065 * Math.min(32, t)); sst[c] = (0.84 - 0.4 * dry) * Math.exp(0.065 * Math.max(-1.8, ct[c] + seas * 0.25));
      }
      for (let it = 0; it < iter; it++) {
        for (let c = 0; c < m; c++) {
          const b = c * 8; let u = 0, hu = 0; for (let k = 0; k < 8; k++) { const w = W[b + k]; if (w > 0) { const d = nb[b + k]; u += w * q[d]; hu += w * ch[d]; } } u *= conv[c];
          const up = ch[c] - hu; const rh = Math.min(1.25, u / (cap[c] * 0.7)); let p = u * Math.pow(rh, K.rh) * (r[c] + Math.max(0, Math.min(0.3, up * K.oro))); if (up < 0) p *= Math.max(0.3, 1 + up * K.lee);
          let v = u - p; const x = v - cap[c]; if (x > 0) { p += x * 0.35; v -= x * 0.35; }
          const o = co[c]; v += o * K.evap * Math.max(0, sst[c] - v) + (1 - o) * p * K.recyc; tmp[c] = v; P[c] = p * dyn[c];
        }
        q.set(tmp);
      }
    }
    const a = this.cpa, p0 = this.cp[0], p1 = this.cp[1]; for (let c = 0; c < m; c++) a[c] = Math.min(7, (p0[c] + p1[c]) * K.scale);
    const pos = grid.pos, P = this.P, Tsl = this.Tsl; for (let c = 0; c < n; c++) {
      const X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2]; Tsl[c] = cg.sample(ct, X, Y, Z);
      const h = Math.max(0, z[c] - sea) - cg.sample(ch, X, Y, Z); // ground standing above its surroundings wrings out more rain, sheltered basins less
      P[c] = cg.sample(a, X, Y, Z) * Math.max(0.35, Math.min(2, 1 + 0.55 * h));
      const arid = P[c] / Math.max(0.3, pet(Tsl[c] - 6.5 * Math.max(0, z[c] - sea))); P[c] *= Math.min(1.2, 1.2 * Math.pow(arid, 0.75)); // virga: rain re-evaporates in dry air
    }
    this.tick++;
  }
  // Latitude of the summer rain belt at each longitude: heated subtropical land drags it poleward
  rainBelt(s) {
    const { cg, lat, land } = this, sg = s ? -1 : 1, B = 72, a = new Float32Array(B), w = new Float32Array(B), hi = new Float32Array(B), wh = new Float32Array(B), I = this.itcz[s];
    if (!this.lonb) { this.lonb = new Float32Array(cg.n); for (let c = 0; c < cg.n; c++) this.lonb[c] = (Math.atan2(-cg.pos[3 * c + 2], cg.pos[3 * c]) / Math.PI + 1) * B / 2; }
    for (let c = 0; c < cg.n; c++) { const L = lat[c] * sg; if (L > 16 && L < 40) { const b = Math.min(B - 1, this.lonb[c] | 0); if (L < 34) { a[b] += land[c]; w[b]++; } if (L > 24) { hi[b] += this.ch[c]; wh[b]++; } } }
    for (let i = 0; i < B; i++) a[i] = CLIM.shift * 40 * a[i] / Math.max(1, w[i]) + 3.2 * Math.max(0, hi[i] / Math.max(1, wh[i]) - 0.8); // plateaus heat the air aloft and strengthen the monsoon
    for (let r = 0; r < 4; r++) { const t = a.slice(); for (let i = 0; i < B; i++) a[i] = t[i] * .5 + (t[(i + 1) % B] + t[(i + B - 1) % B]) * .25; }
    for (let c = 0; c < cg.n; c++) { const x = this.lonb[c] - .5, i = Math.floor(x), f = x - i; I[c] = sg * Math.min(27, 5 + a[(i + B) % B] * (1 - f) + a[(i + 1) % B] * f); }
  }
  winds(s) { // trades, westerlies and polar easterlies, bent by the summer monsoon low over land
    const { cg, lat, land } = this, nb = cg.nb, pos = cg.pos, W = this.w[s], sg = s ? -1 : 1, K = CLIM, wn = this.wind[s], wv = this.wv || (this.wv = new Float32Array(cg.n * 3)), H = cg.cell / R, CG = 3 / H;
    this.rainBelt(s); const itcz = this.itcz[s];
    for (let c = 0; c < cg.n; c++) {
      const X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2], L = lat[c], I = itcz[c], ph = L - I, a = Math.abs(ph), h = Math.sign(ph) || 1; let u, v;
      if (a < 30) { u = -Math.cos(a / 30 * Math.PI / 2) * (0.3 + 0.7 * Math.min(1, a / 12)) - 0.1; v = -h * 0.55 * Math.sin(a / 30 * Math.PI); }
      else if (a < 62) { u = Math.sin((a - 30) / 32 * Math.PI) + 0.05; v = h * 0.28 * Math.sin((a - 30) / 32 * Math.PI); }
      else { u = -0.5 * Math.sin((a - 62) / 40 * Math.PI) - 0.05; v = -h * 0.25; }
      if (I * L > 0 && Math.abs(L) < Math.abs(I)) { const k = Math.sin(Math.PI * Math.min(1, Math.abs(L / I) * .9)) * Math.min(1, Math.abs(I) / 14); u += (1.0 - u) * k; v = Math.sign(I) * 0.45 * (.4 + .6 * k); } // air that crossed the equator turns westerly: the monsoon
      const cl = Math.max(1e-3, Math.hypot(X, Z)), ex = Z / cl, ez = -X / cl; // east = d/dlon
      const nx = -Y * X / cl, ny = cl, nz = -Y * Z / cl;                         // north
      let gx = 0, gy = 0, gz = 0; const b = c * 8;
      for (let k = 0; k < 4; k++) { const d = nb[b + k], q = land[d]; gx += (pos[3 * d] - X) * q; gy += (pos[3 * d + 1] - Y) * q; gz += (pos[3 * d + 2] - Z) * q; }
      const ge = (gx * ex + gz * ez) * CG, gn = (gx * nx + gy * ny + gz * nz) * CG, hem = Math.sign(L), al = Math.abs(L); // continental-scale land gradient, east and north
      this.cold[c] = Math.max(0, Math.min(1, (ge * 1.5 - 0.2) * (1 - 2 * Math.max(0, gn * hem))));                             // land close by to the east
      this.lee[c] = Math.max(0, Math.min(1, 1 + ge * 1.6 - 0.8 * Math.max(0, gn * hem)));                 // subsiding dry air, except where maritime air feeds in from the east or the monsoon
      const summer = hem === sg ? 1 : -0.35, mon = summer * Math.exp(-(((al - 16) / 15) ** 2)) * K.mon * (1 - this.cold[c]); // onshore in local summer
      u += ge * mon * 0.7 + Math.max(0, gn * hem) * Math.max(0, mon) * K.turn; v += gn * mon;
      v -= hem * ge * K.gyre * Math.exp(-(((al - 30) / 13) ** 2));                              // subtropical highs: poleward flow on east coasts, equatorward on west
      const sp = Math.hypot(u, v); if (sp > 1.4) { u *= 1.4 / sp; v *= 1.4 / sp; } wn[2 * c] = u; wn[2 * c + 1] = v;
      const wx = u * ex + v * nx, wy = v * ny, wz = u * ez + v * nz; let t = 0; wv[3 * c] = wx; wv[3 * c + 1] = wy; wv[3 * c + 2] = wz;
      const eddy = 0.02 + K.eddy * Math.exp(-(((al - 46) / 15) ** 2)) + K.eddyT * Math.exp(-((al / 12) ** 2));             // storms stir moisture both ways
      for (let k = 0; k < 8; k++) {
        const d = nb[b + k], dx = X - pos[3 * d], dy = Y - pos[3 * d + 1], dz = Z - pos[3 * d + 2], q = Math.max(0, (dx * wx + dy * wy + dz * wz) / Math.hypot(dx, dy, dz));
        W[b + k] = (q * q + eddy) * Math.exp(-1.6 * Math.max(0, this.ch[d] - this.ch[c] - 0.5)); t += W[b + k]; // low-level air flows around high ground, not down off it
      }
      for (let k = 0; k < 8; k++) W[b + k] /= t;
    }
    // where the low-level wind converges it piles moisture up (ITCZ, monsoon troughs); where it diverges, deserts
const cv = this.conv[s];
    for (let c = 0; c < cg.n; c++) { // divergence by least squares over the 8 neighbours, so grid skew near cube edges does not matter
      const X = pos[3 * c], Y = pos[3 * c + 1], Z = pos[3 * c + 2], cl = Math.max(1e-3, Math.hypot(X, Z)), ex = Z / cl, ez = -X / cl, nx = -Y * X / cl, nz = -Y * Z / cl; let A = 0, B = 0, D = 0, p = 0, q = 0, r = 0, t = 0;
      for (let k = 0; k < 8; k++) {
        const m = nb[c * 8 + k], dx = pos[3 * m] - X, dy = pos[3 * m + 1] - Y, dz = pos[3 * m + 2] - Z, e = dx * ex + dz * ez, n = dx * nx + dy * cl + dz * nz;
        const vx = wv[3 * m] - wv[3 * c], vy = wv[3 * m + 1] - wv[3 * c + 1], vz = wv[3 * m + 2] - wv[3 * c + 2], ve = vx * ex + vz * ez, vn = vx * nx + vy * cl + vz * nz;
        A += e * e; B += e * n; D += n * n; p += ve * e; q += ve * n; r += vn * e; t += vn * n;
      }
      const det = A * D - B * B, d = (p * D - q * B + t * A - r * B) / det; cv[c] = Math.max(0.9, Math.min(1.09, 1 - d * K.conv * H));
    }
  }

  // Drainage by priority-flood (Barnes 2014) with evaporating lakes, then implicit stream-power
  // incision (Braun & Willett 2013) with sediment routed all the way to the deep sea.
  rivers(dt) {
    const { grid, z, sea, P, Tsl, Q, lake, rcv, fill, order, state, basin, hz, hc, Qs, tec, erate, jit } = this, { nb, nd, area, n } = grid, { S, T, C, dS, dT, owner } = tec;
    let hn = 0; const push = (c, v) => { let i = hn++; while (i > 0) { const p = (i - 1) >> 1; if (hz[p] <= v) break; hz[i] = hz[p]; hc[i] = hc[p]; i = p; } hz[i] = v; hc[i] = c; };
    const pop = () => { const r = hc[0], v = hz[--hn], c = hc[hn]; let i = 0; for (;;) { let k = 2 * i + 1; if (k >= hn) break; if (k + 1 < hn && hz[k + 1] < hz[k]) k++; if (hz[k] >= v) break; hz[i] = hz[k]; hc[i] = hc[k]; i = k; } hz[i] = v; hc[i] = c; return r; };
    state.fill(0); lake.fill(-99); Qs.fill(0); basin.fill(-1);
    for (let c = 0; c < n; c++) { rcv[c] = -1; Q[c] = 0; if (z[c] <= sea) state[c] = 2; }
    // ocean = connected to a large body; small sub-sea-level pits inland still count as sea for simplicity of coast
    for (let c = 0; c < n; c++) if (state[c] === 2) for (let k = 0; k < 8; k++) { const m = nb[c * 8 + k]; if (state[m] === 0) { state[m] = 1; rcv[m] = c; fill[m] = z[m]; push(m, z[m]); } }
    let no = 0, basins = [];
    while (hn) {
      const c = pop(); order[no++] = c; const f = fill[c];
      for (let k = 0; k < 8; k++) {
        const m = nb[c * 8 + k]; if (state[m]) continue; state[m] = 1; rcv[m] = c;
        if (z[m] < f - 0.002) { fill[m] = f + 1e-6; if (basin[c] >= 0 && fill[c] > z[c] + 0.001) basin[m] = basin[c]; else { basin[m] = basins.length; basins.push({ area: 0, min: 9, spill: f, entry: m, level: -99 }); } const b = basins[basin[m]]; b.area += area[m]; b.min = Math.min(b.min, z[m]); }
        else fill[m] = Math.max(z[m], f + 1e-6);
        push(m, fill[m]);
      }
    }
    // steepest descent wherever the ground really slopes; flood order guarantees no cycles
    for (let i = 0; i < no; i++) {
      const c = order[i]; if (basin[c] >= 0) continue; let best = 0, r = rcv[c];
      for (let k = 0; k < 8; k++) { const m = nb[c * 8 + k], h = state[m] === 2 ? sea : fill[m], s = (fill[c] - h) / nd[c * 8 + k] * jit[(c * 8 + k * 7 + (c >> 7)) & 8191]; if (fill[c] > h && s > best) { best = s; r = m; } }
      rcv[c] = r;
    }
    const hyp = new Float32Array(basins.length * 16); for (let i = 0; i < no; i++) { const c = order[i], b = basin[c]; if (b >= 0) { const B = basins[b]; hyp[b * 16 + Math.min(15, Math.max(0, ((z[c] - B.min) / Math.max(1e-4, B.spill - B.min) * 16) | 0))] += area[c]; } }
    let land = 0;
    for (let i = no - 1; i >= 0; i--) {
      const c = order[i], t = Tsl[c] - 6.5 * Math.max(0, z[c] - sea); land += area[c]; Q[c] += runoff(P[c], t) * 1e-3 * area[c]; let out = Q[c];
      const b = basin[c];
      if (b >= 0 && basins[b].entry === c) { // lake outlet: evaporation may keep it from ever spilling
        const B = basins[b], ev = Math.max(0.02, pet(t) * 1.15 - P[c]) * 1e-3 * B.area, f = Math.min(1, Q[c] / ev), g = f * 0.45; // part of the water soaks away
        // closed basins fill until evaporation balances inflow; an overflowing lake cuts its outlet down to a remnant
        let k = 0, w = 0; if (f < 1) { while (k < 15 && (w += hyp[b * 16 + k]) < g * B.area) k++; } else k = 3;
        B.level = B.min + (B.spill - B.min) * k / 16; out = Math.max(0, Q[c] - ev);
      }
      Q[rcv[c]] += out;
    }
    this.landArea = land;
    for (let i = 0; i < no; i++) { const c = order[i], b = basin[c]; if (b >= 0 && z[c] < basins[b].level - 0.001 && basins[b].spill - basins[b].min > 0.45) lake[c] = basins[b].level; } // shallower pits just mean the outlet gorge is narrower than a cell
    if (!(dt > 0)) return;
    // incision, downstream to upstream
    const zn = this.zn || (this.zn = new Float32Array(n)); zn.set(z);
    for (let i = 0; i < no; i++) {
      const c = order[i], r = rcv[c]; if (basin[c] >= 0) continue; const zr = state[r] === 2 ? sea : zn[r]; if (z[c] <= zr) continue;
      let d = 39; for (let k = 0; k < 8; k++) if (nb[c * 8 + k] === r) { d = nd[c * 8 + k]; break; }
      const ts = Tsl[c] - 6.5 * (z[c] - sea), ice = ts < -2 && ts > -14 ? 1.6 : ts <= -14 ? 0.25 : 1; // warm-based ice bites, polar ice protects
      const F = K_EROSION * AIRY * Math.sqrt(Q[c] + 0.15) * ice * dt / d; zn[c] = (z[c] + F * zr) / (1 + F);
    }
    // valleys are far narrower than a cell, so share each cell's incision with its surroundings
    const er = this.er || (this.er = new Float32Array(n)), e2 = this.e2 || (this.e2 = new Float32Array(n)); er.fill(0);
    for (let i = 0; i < no; i++) { const c = order[i]; er[c] = z[c] - zn[c]; }
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < no; i++) { const c = order[i], b = c * 8; let s = er[c] * 4, w = 4; for (let k = 0; k < 8; k++) { const m = nb[b + k], g = k < 4 ? 2 : 1; if (state[m] === 1) { s += g * er[m]; w += g; } } e2[c] = s / w; }
      for (let i = 0; i < no; i++) er[order[i]] = e2[order[i]];
    }
    for (let i = 0; i < no; i++) { const c = order[i]; zn[c] = z[c] - er[c]; }
    // sediment, upstream to downstream
    for (let i = no - 1; i >= 0; i--) {
      const c = order[i], r = rcv[c]; let q = Qs[c]; const e = er[c] / AIRY; erate[c] = e / dt;
      if (e > 0) { const s = Math.min(S[c], e); dS[c] -= s; dT[c] -= e - s; q += e * area[c]; }
      if (q > 0) {
        let room; if (basin[c] >= 0) room = (fill[c] - z[c]) / 0.3 * 0.5; else { const zr = state[r] === 2 ? sea : zn[r]; room = Math.max(0, zr + 0.004 - zn[c]) / 0.3; }
        const dep = Math.min(q / area[c], room, 0.12 * dt); if (dep > 0) { dS[c] += dep; q -= dep * area[c]; }
      }
      if (state[r] === 2) { if (q > 0) this.turbidite(r, q); } else Qs[r] += q;
    }
    for (let c = 0; c < n; c++) if (state[c] === 2) dS[c] += 0.0035 * dt; // pelagic rain
  }
  turbidite(c, q) { // fill the shelf to wave base, spill the rest down the slope
    const { z, grid, sea, tec } = this, { nb, area } = grid, dS = tec.dS; let r = (c * 2654435761) >>> 0;
    for (let i = 0; i < 22 && q > 1; i++) {
      const room = Math.max(0, sea - 0.06 - z[c]) / 0.44 - dS[c], d = Math.min(q / area[c] * (i > 18 ? 0.5 : 0.22), Math.max(0, room) * 0.6, 0.6); dS[c] += d; q -= d * area[c];
      let b = -1, bs = -1e9; for (let k = 0; k < 8; k++) { const m = nb[c * 8 + k]; if (z[m] > sea) continue; r = (Math.imul(r, 1664525) + 1013904223) >>> 0; const s = z[c] - z[m] + (r / 4294967296) * 0.35 - dS[m] * 0.3; if (s > bs) { bs = s; b = m; } } if (b < 0) break; c = b;
    }
  }
}
