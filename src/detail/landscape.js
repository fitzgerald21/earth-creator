// Landscape evolution inside a square window on the globe.
//
// The planet model works on 39 km cells. When the camera comes down, a window around it is
// refined by actually eroding it: drainage is routed (priority-flood), rivers cut down by the
// implicit stream-power law, hillsides fail at their threshold slope, valleys fill with
// alluvium, and the mean height is held to what isostasy dictates. Three nested levels
// (2.4 km, 300 m, 37 m cells) each inherit terrain and river inflow from the one above.
import { Grid, R, noise3, hash3, rng } from '../sim/grid.js';
import { runoff } from '../sim/surface.js';

export const LEVELS = [{ dx: 2.4 }, { dx: 0.3 }, { dx: 0.0375 }];
const M = 96;                    // lattice for smooth fields and the isostatic controller
const K = 55;                    // stream-power erodibility, km/Myr per sqrt(km^3/yr), typical fractured rock
const mix = (a, b, t) => a + (b - a) * t, clamp = (x, a, b) => x < a ? a : x > b ? b : x, sstep = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };

export class Landscape {
  constructor(n = 768) { this.n = n; this.res = [null, null, null]; this.g = new Grid(256); this.img = null; }
  setState(s) { this.s = s; for (let l = 0; l < 3; l++) if (this.res[l]) Object.assign(this.res[l], this.axes(this.res[l].job)); }
  axes(job) { // windows are fixed to their crust: turn the stored axes to where the plate is now
    const m = this.s.mats, o = job.frame * 9, t = v => [0, 1, 2].map(k => m[o + k] * v[0] + m[o + 3 + k] * v[1] + m[o + 6 + k] * v[2]); return { w: t(job.lw), e1: t(job.l1), e2: t(job.l2) };
  }

  detail(x, y, z) { // surveyed relief finer than the sim grid (present-day Earth), in crust coordinates
    const im = this.img; if (!im) return 0; const la = Math.asin(clamp(y, -1, 1)), lo = Math.atan2(-z, x);
    const u = ((lo / Math.PI + 1) * 0.5 * im.w - 0.5 + im.w) % im.w, v = clamp((0.5 - la / Math.PI) * im.h - 0.5, 0, im.h - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, i1 = (i + 1) % im.w, D = im.d;
    return mix(mix(D[j * im.w + i], D[j * im.w + i1], a), mix(D[(j + 1) * im.w + i], D[(j + 1) * im.w + i1], a), b);
  }

  run(job) {
    const { n, s, g } = this, L = job.level, dx = LEVELS[L].dx, { w, e1, e2 } = this.axes(job), F = job.frame, inv = s.mats, o9 = F * 9, sea = s.sea;
    const prev = this.res[L], warm = job.warm && prev && prev.key === job.key, dt = clamp(job.dt || 0, 0, 3);
    const dirAt = (x, y, o) => { const a = x / R, b = y / R, X = w[0] + e1[0] * a + e2[0] * b, Y = w[1] + e1[1] * a + e2[1] * b, Z = w[2] + e1[2] * a + e2[2] * b, l = 1 / Math.sqrt(1 + a * a + b * b); o[0] = X * l; o[1] = Y * l; o[2] = Z * l; };
    const local = (d, o) => { o[0] = inv[o9] * d[0] + inv[o9 + 1] * d[1] + inv[o9 + 2] * d[2]; o[1] = inv[o9 + 3] * d[0] + inv[o9 + 4] * d[1] + inv[o9 + 5] * d[2]; o[2] = inv[o9 + 6] * d[0] + inv[o9 + 7] * d[1] + inv[o9 + 8] * d[2]; };
    const half = n * dx / 2, d = [0, 0, 0], p = [0, 0, 0], cell = n * dx / M;

    // smooth fields on the M x M lattice
    const f = () => new Float32Array(M * M), h0 = f(), T = f(), P = f(), V = f(), fr = f(), fx = f(), fy = f(), fa = f(), sed = f(), lk = f();
    const fold = s.fold, tr = [0, 0, 0];
    for (let j = 0, c = 0; j < M; j++) for (let i = 0; i < M; i++, c++) {
      dirAt((i + 0.5) * cell - half, (j + 0.5) * cell - half, d); T[c] = g.sample(s.T, ...d); P[c] = g.sample(s.P, ...d); V[c] = g.sample(s.vol, ...d); fr[c] = g.sample(s.fresh, ...d); sed[c] = g.sample(s.S, ...d);
      const k = g.index(...d); const q = s.frame[k] * 9; // fold axis: crust frame -> world -> window
      const X = fold[3 * k], Y = fold[3 * k + 1], Z = fold[3 * k + 2]; tr[0] = inv[q] * X + inv[q + 3] * Y + inv[q + 6] * Z; tr[1] = inv[q + 1] * X + inv[q + 4] * Y + inv[q + 7] * Z; tr[2] = inv[q + 2] * X + inv[q + 5] * Y + inv[q + 8] * Z;
      fx[c] = tr[0] * e1[0] + tr[1] * e1[1] + tr[2] * e1[2]; fy[c] = tr[0] * e2[0] + tr[1] * e2[1] + tr[2] * e2[2]; fa[c] = Math.hypot(fx[c], fy[c]);
      if (L === 0) { h0[c] = g.sample(s.z, ...d); if (fr[c] > 0.02) { local(d, p); h0[c] += this.detail(p[0], p[1], p[2]) * fr[c]; } }
    }
    if (L === 0) { if (!(fr[0] > 0.3 && this.img)) blur(h0, M, 1); breach(h0, T, P, half * 2 / M, half, sea); lk.fill(-99); }
    else { // the lattice matches the parent's cells: keep its mean heights
      const pr = this.res[L - 1]; for (let j = 0, c = 0; j < M; j++) for (let i = 0; i < M; i++, c++) { dirAt((i + 0.5) * cell - half, (j + 0.5) * cell - half, d); h0[c] = this.sampleRes(pr, pr.z, d); lk[c] = this.nearest(pr, pr.water, d); }
    }

    let m, z, hard = null, Q, flow; const lat = (A, x, y) => { x = clamp(x * M - 0.5, 0, M - 1.001); y = clamp(y * M - 0.5, 0, M - 1.001); const i = x | 0, j = y | 0, a = x - i, b = y - j, c = j * M + i; return mix(mix(A[c], A[c + 1], a), mix(A[c + M], A[c + M + 1], a), b); };
    const expand = (A, m) => { const o = new Float32Array(m * m); for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) o[c] = lat(A, (i + .5) / m, (j + .5) / m); return o; };
    // roughness scale: how much local relief this ground can carry
    const amp = f(), foot = f(); { const lo = h0.slice(), hi = h0.slice(); extent(lo, hi, M, L ? 2 : 3); for (let c = 0; c < M * M; c++) { const r = hi[c] - lo[c], a = h0[c] - sea; amp[c] = L === 0 ? (a > 0 ? 0.03 + 0.10 * Math.min(1, a) + 0.38 * r : 0.05 + 0.06 * r) * (1 - 0.6 * Math.min(1, sed[c])) : 0.004 / (L * L) + 0.30 * r; if (L === 0 && a > 0 && a < 0.12) amp[c] *= 0.35 + a * 5; foot[c] = lo[c]; } blur(amp, M, 1); }
    const inflow = this.inflows(L, dirAt, w, e1, e2, half);

    const noiseAt = (m, lam, seed, gain) => { // one band of crust-anchored relief at wavelength lam (km)
      const st = n * dx / m, k = R / lam; for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) { const x = (i + .5) * st - half, y = (j + .5) * st - half; dirAt(x, y, d); local(d, p); const a = lat(amp, (i + .5) / m, (j + .5) / m); let v = noise3(p[0] * k + seed, p[1] * k - seed, p[2] * k); v = L ? v : mix(v, 1 - 2.6 * Math.abs(v), 0.5); z[c] += v * a * gain; }
    };
    const strata = m => { // folded, tilted beds of alternating strength, stretched along the strike of each orogen
      const st = n * dx / m, h = new Float32Array(m * m), lam = [13, 2.6, 0.5][L], k = R / lam;
      for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) {
        const u = (i + .5) / m, v = (j + .5) / m, a = lat(fa, u, v), x = (i + .5) * st - half, y = (j + .5) * st - half; dirAt(x, y, d); local(d, p); if (a < 0.06) { h[c] = 0.5 * noise3(p[0] * k * .5, p[1] * k * .5, p[2] * k * .5); continue; }
        const X = -lat(fy, u, v) / a, Y = lat(fx, u, v) / a; let s = 0; for (let q = -3; q <= 3; q++) { dirAt(x + X * q * lam * 1.1, y + Y * q * lam * 1.1, d); local(d, p); s += noise3(p[0] * k, p[1] * k, p[2] * k); }
        h[c] = clamp(s * 0.42, -1, 1) * Math.min(1, a * 1.6 + 0.2);
      } return h;
    };

    const erode = (iters, dtE, sf) => {
      const st = n * dx / m, tz = expand(T, m), pr = expand(P, m), run = new Float32Array(m * m), k0 = new Float32Array(m * m); let hd = hard; if (hd && hd.length !== m * m) hd = resize(hd, m);
      for (let c = 0; c < m * m; c++) { const t = tz[c] - 6.5 * Math.max(0, z[c] - sea); run[c] = runoff(pr[c], t) * 1e-3 * st * st; k0[c] = K * (hd ? Math.exp(-0.9 * hd[c]) : 1); }
      for (let it = 0; it < iters; it++) {
        if (sf > 0) this.hold(z, m, h0, sf, sea); flow = route(z, m, sea, h0, inflow, run, half, st); Q = flow.Q; const { order, rcv, fill, no } = flow, Sc = [0.19, 0.46, 0.68][L], Qc = [0, 0.004, 0.0065][L]; // below ~0.1 km2 of catchment there is no channel, only hillslope
        for (let i = 0; i < no; i++) {
          const c = order[i], r = rcv[c]; if (r < 0) continue; const diag = ((r - c) % m === 0 || Math.abs(r - c) === 1) ? 1 : 1.41421, dd = st * diag, zr = Math.max(z[r], sea - 0.002); if (fill[c] > z[c] + 1e-5) { z[c] = Math.min(fill[c], z[c] + (fill[c] - z[c]) * 0.6); continue; }
          const A = k0[c] * Math.max(0, Math.sqrt(Q[c]) - Qc) * dtE / dd, zn = (z[c] + A * zr) / (1 + A); z[c] = Math.min(zn, zr + Sc * dd * (1 + 0.35 * (hd ? hd[c] : 0) + 0.3 * JIT[(c * 7 + (c >> 9)) & 4095]));
        }
        for (let r = L === 2 ? 2 : 1; r > 0; r--) creep(z, m, sea, L === 2 ? 0.38 : L === 1 ? 0.2 : 0.06, Q);
      }
    };

    if (warm) { // same window, later in time: carry the existing landscape forward
      m = n; z = prev.z; hard = prev.hard; const dh = f(); for (let c = 0; c < M * M; c++) dh[c] = h0[c] - prev.h0[c]; const D = expand(dh, n); for (let c = 0; c < n * n; c++) z[c] += D[c]; erode(L ? 1 : 2, Math.max(0.01, dt), 0.35);
    } else if (L === 0) {
      m = n / 8; z = h0.slice(); if (m !== M) z = resize(z, m); noiseAt(m, 90, 3.1, 0.9); noiseAt(m, 45, 7.7, 0.6); erode(6, 2.0, 0.7);
      m *= 2; z = up2(z, m); noiseAt(m, 22, 1.3, 0.42); hard = strata(m); for (let c = 0; c < m * m; c++) if (z[c] > sea) z[c] += hard[c] * 0.55 * lat(amp, (c % m + .5) / m, ((c / m | 0) + .5) / m); this.cones(z, m, dirAt, local, V, lat, half, inv, o9, w, e1, e2); erode(6, 1.4, 0.6);
      m *= 2; z = up2(z, m); noiseAt(m, 10, 5.9, 0.2); erode(5, 0.9, 0.5);
      m *= 2; z = up2(z, m); noiseAt(m, 5, 2.2, 0.09); erode(4, 0.6, 0.4); hard = resize(hard, m);
    } else {
      const lam = L === 1 ? 6 : 0.75; m = n / 4; z = new Float32Array(m * m); const pr = this.res[L - 1], st = n * dx / m; for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) { dirAt((i + .5) * st - half, (j + .5) * st - half, d); z[c] = this.sampleRes(pr, pr.z, d, true); }
      hard = strata(m); noiseAt(m, lam, 4.1, 0.55); for (let c = 0; c < m * m; c++) if (z[c] > sea) z[c] += hard[c] * 0.18 * lat(amp, (c % m + .5) / m, ((c / m | 0) + .5) / m); erode(5, L === 1 ? 0.5 : 0.12, 0.6);
      m *= 2; z = up2(z, m); noiseAt(m, lam / 2.2, 8.4, 0.2); erode(4, L === 1 ? 0.3 : 0.06, 0.45);
      m *= 2; z = up2(z, m); noiseAt(m, lam / 5, 6.3, 0.07); erode(3, L === 1 ? 0.2 : 0.04, 0.35); hard = resize(hard, m);
    }

    { // drainage of the finished surface
      const tz = expand(T, n), pr = expand(P, n), run = new Float32Array(n * n); for (let c = 0; c < n * n; c++) run[c] = runoff(pr[c], tz[c] - 6.5 * Math.max(0, z[c] - sea)) * 1e-3 * dx * dx;
      flow = route(z, n, sea, h0, inflow, run, half, dx);
    }
    const out = this.finish(z, n, flow, { L, dx, sea, half, T, P, lk, sed, lat, expand, hard, amp }), r = { job, key: job.key, level: L, w, e1, e2, half, dx, n, z, h0, hard, Q: flow.Q, rcv: flow.rcv, water: out.water };
    if (!warm) for (let k = L + 1; k < 3; k++) this.res[k] = null; this.res[L] = r;
    return { height: z, water: out.water, aux: out.aux, half };
  }

  sampleRes(r, A, d, smooth) {
    const c = d[0] * r.w[0] + d[1] * r.w[1] + d[2] * r.w[2], x = (d[0] * r.e1[0] + d[1] * r.e1[1] + d[2] * r.e1[2]) / c * R, y = (d[0] * r.e2[0] + d[1] * r.e2[1] + d[2] * r.e2[2]) / c * R, n = r.n;
    const u = clamp((x + r.half) / r.dx - 0.5, 1, n - 2.001), v = clamp((y + r.half) / r.dx - 0.5, 1, n - 2.001), i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * n + i;
    if (!smooth) return mix(mix(A[k], A[k + 1], a), mix(A[k + n], A[k + n + 1], a), b);
    const w = t => [((1 - t) ** 3) / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6], p = w(a), q = w(b); let s = 0; for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) s += p[x] * q[y] * A[Math.min(n - 1, j + y - 1) * n + Math.min(n - 1, i + x - 1)]; return s;
  }

  nearest(r, A, d) { const c = d[0] * r.w[0] + d[1] * r.w[1] + d[2] * r.w[2], x = (d[0] * r.e1[0] + d[1] * r.e1[1] + d[2] * r.e1[2]) / c * R, y = (d[0] * r.e2[0] + d[1] * r.e2[1] + d[2] * r.e2[2]) / c * R, n = r.n; return A[clamp(((y + r.half) / r.dx) | 0, 0, n - 1) * n + clamp(((x + r.half) / r.dx) | 0, 0, n - 1)]; }

  // rivers that enter the window from outside
  inflows(L, dirAt, w, e1, e2, half) {
    const out = [], s = this.s, g = this.g, proj = (d) => { const c = d[0] * w[0] + d[1] * w[1] + d[2] * w[2]; if (c < 0.3) return null; return [(d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2]) / c * R, (d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2]) / c * R]; }, lim = half * 0.985, inside = q => q && Math.abs(q[0]) < lim && Math.abs(q[1]) < lim;
    if (L === 0) { const p = g.pos, at = c => [p[3 * c], p[3 * c + 1], p[3 * c + 2]]; for (let c = 0; c < g.n; c++) { const r = s.rcv[c]; if (r < 0 || s.Q[c] < 4) continue; if (p[3 * c] * w[0] + p[3 * c + 1] * w[1] + p[3 * c + 2] * w[2] < 0.9) continue; const a = proj(at(c)), b = proj(at(r)); if (!inside(a) && inside(b)) out.push([b[0], b[1], s.Q[c]]); } }
    else { const r = this.res[L - 1], n = r.n, d = [0, 0, 0], at = c => { const x = ((c % n) + .5) * r.dx - r.half, y = ((c / n | 0) + .5) * r.dx - r.half, l = 1 / Math.sqrt(1 + (x * x + y * y) / R / R); for (let k = 0; k < 3; k++) d[k] = (r.w[k] + (r.e1[k] * x + r.e2[k] * y) / R) * l; return proj(d); }; const q0 = L === 1 ? 0.05 : 0.002; for (let c = 0; c < n * n; c++) { if (r.Q[c] < q0 || r.rcv[c] < 0) continue; const a = at(c); if (inside(a)) continue; if (!a || Math.abs(a[0]) > half * 1.2 || Math.abs(a[1]) > half * 1.2) continue; const b = at(r.rcv[c]); if (inside(b)) out.push([b[0], b[1], r.Q[c]]); } }
    return out;
  }

  hold(z, m, h0, gain, sea) { // isostasy sets the regional mean: rebound whatever erosion took off
    const k = m / M, a = new Float32Array(M * M); for (let j = 0, c = 0; j < m; j++) { const J = Math.min(M - 1, j / k | 0) * M; for (let i = 0; i < m; i++, c++) a[J + Math.min(M - 1, i / k | 0)] += z[c]; }
    const q = 1 / (k * k); for (let c = 0; c < M * M; c++) a[c] = (h0[c] - a[c] * q) * gain; blur(a, M, 1);
    for (let j = 0, c = 0; j < m; j++) { const y = clamp((j + .5) / k - .5, 0, M - 1.001), J = y | 0, b = y - J; for (let i = 0; i < m; i++, c++) { const x = clamp((i + .5) / k - .5, 0, M - 1.001), I = x | 0, t = x - I, o = J * M + I; z[c] += mix(mix(a[o], a[o + 1], t), mix(a[o + M], a[o + M + 1], t), b); } }
  }

  cones(z, m, dirAt, local, V, lat, half, inv, o9, w, e1, e2) { // stratovolcanoes strung along active arcs, fixed to the crust
    const st = 2 * half / m, G = R / 46, seen = new Set(), d = [0, 0, 0], p = [0, 0, 0];
    for (let j = 0; j < 72; j++) for (let i = 0; i < 72; i++) {
      dirAt((i + .5) / 72 * 2 * half - half, (j + .5) / 72 * 2 * half - half, d); const v = lat(V, (i + .5) / 72, (j + .5) / 72); if (v < 0.12) continue; local(d, p); const X = Math.floor(p[0] * G), Y = Math.floor(p[1] * G), Z = Math.floor(p[2] * G), key = X + ',' + Y + ',' + Z; if (seen.has(key)) continue; seen.add(key);
      const h = hash3(X, Y, Z), r = k => ((Math.imul(h, 2654435761 + k * 7919) >>> 0) / 4294967296); if (r(1) > 0.35 + v) continue; let q = [(X + r(2)) / G, (Y + r(3)) / G, (Z + r(4)) / G]; const l = Math.hypot(...q); q = q.map(a => a / l);
      const W = [inv[o9] * q[0] + inv[o9 + 3] * q[1] + inv[o9 + 6] * q[2], inv[o9 + 1] * q[0] + inv[o9 + 4] * q[1] + inv[o9 + 7] * q[2], inv[o9 + 2] * q[0] + inv[o9 + 5] * q[1] + inv[o9 + 8] * q[2]], c = W[0] * w[0] + W[1] * w[1] + W[2] * w[2], cx = (W[0] * e1[0] + W[1] * e1[1] + W[2] * e1[2]) / c * R, cy = (W[0] * e2[0] + W[1] * e2[1] + W[2] * e2[2]) / c * R;
      const H = (0.7 + 2.3 * r(5) * r(6)) * Math.min(1, v * 1.8), rad = 7 + H * 6, i0 = Math.max(0, ((cx - rad * 2 + half) / st) | 0), i1 = Math.min(m - 1, ((cx + rad * 2 + half) / st) | 0), j0 = Math.max(0, ((cy - rad * 2 + half) / st) | 0), j1 = Math.min(m - 1, ((cy + rad * 2 + half) / st) | 0);
      for (let b = j0; b <= j1; b++) for (let a = i0; a <= i1; a++) { const D = Math.hypot((a + .5) * st - half - cx, (b + .5) * st - half - cy); z[b * m + a] += H * Math.exp(-D / (rad * 0.42)) * sstep(rad * 2, rad * 1.3, D); }
    }
  }

  // turn the last drainage solution into water surfaces, river channels and surface texture
  finish(z, n, flow, o) {
    const { L, dx, sea, T, P, lk, sed, lat, hard, amp } = o, { Q, rcv, fill, order, no } = flow, N2 = n * n, water = new Float32Array(N2).fill(-99), aux = new Uint8Array(N2 * 4), sdf = new Float32Array(N2).fill(9), zr = new Float32Array(N2);
    const Tn = o.expand(T, n), Pn = o.expand(P, n), deep = [0.02, 0.008, 0.004][L];
    // depressions that survive: lakes where it is wet enough, playas where it is not
    for (let i = 0; i < no; i++) { const c = order[i], dp = fill[c] - z[c]; if (dp > deep) { const t = Tn[c] - 6.5 * Math.max(0, z[c] - sea), wet = Pn[c] / Math.max(0.12, 0.0589 * Math.max(0, t)); if (wet > 0.55) water[c] = fill[c]; else z[c] += dp * 0.7; } else if (dp > 0) z[c] = fill[c]; }
    { // lakes known to the planet model: spread each level outwards a little and let the terrain draw the shore
      const G = lk.slice(); for (let r = 0; r < 3; r++) { const q = G.slice(); for (let j = 1; j < M - 1; j++) for (let i = 1; i < M - 1; i++) { const c = j * M + i; if (q[c] < -5) G[c] = Math.max(q[c - 1], q[c + 1], q[c - M], q[c + M]); } }
      for (let c = 0; c < N2; c++) { const v = G[Math.min(M - 1, ((c / n | 0) * M / n) | 0) * M + Math.min(M - 1, ((c % n) * M / n) | 0)]; if (v > -5 && v > z[c] && z[c] > sea - 0.4) water[c] = Math.max(water[c], v); } }
    { // give every shore a real bank, so the waterline follows a smooth contour instead of cell edges
      const e = [0.008, 0.004, 0.0012][L]; for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { const c = j * n + i; if (water[c] > z[c]) { z[c] = Math.min(z[c], water[c] - e); continue; } const w = Math.max(water[c - 1], water[c + 1], water[c - n], water[c + n], water[c - n - 1], water[c - n + 1], water[c + n - 1], water[c + n + 1]); if (w > -50 && z[c] < w + e) z[c] = w + e; }
    }
    // river polylines: smooth the staircase of the grid, add meanders on flat ground
    const Qmin = [1.6, 0.07, 0.006][L], X = new Float32Array(N2), Y = new Float32Array(N2), up = new Int32Array(N2).fill(-1), list = [];
    for (let i = no - 1; i >= 0; i--) { const c = order[i]; X[c] = (c % n) + .5; Y[c] = ((c / n) | 0) + .5; if (Q[c] < Qmin) continue; list.push(c); const r = rcv[c]; if (r >= 0 && (up[r] < 0 || Q[c] > Q[up[r]])) up[r] = c; }
    for (const c of list) { const r = rcv[c]; if (r >= 0 && !X[r]) { X[r] = (r % n) + .5; Y[r] = ((r / n) | 0) + .5; } }
    for (const c of list) { const r = rcv[c], s = r >= 0 ? Math.max(0, z[c] - z[r]) / dx : 0, a = 0.75 * Math.exp(-s * 160) + 0.25; X[c] += a * 1.1 * noise3(X[c] * .21, Y[c] * .21, 3.3); Y[c] += a * 1.1 * noise3(X[c] * .21, Y[c] * .21, 9.7); }
    for (let k = 0; k < 3; k++) for (const c of list) { const r = rcv[c], u = up[c]; if (r < 0 || u < 0) continue; X[c] = X[c] * .5 + (X[r] + X[u]) * .25; Y[c] = Y[c] * .5 + (Y[r] + Y[u]) * .25; }
    const fl = new Float32Array(N2).fill(99); // distance to the river in units of floodplain half-width
    const rq = new Float32Array(N2); // discharge of the nearest channel
    for (const c of list) {
      const r = rcv[c]; if (r < 0 || water[c] > z[c]) continue; const q = Q[c] * 31.7, real = 0.0036 * Math.sqrt(q) / dx, hw = Math.max(real, [0.26, 0.2, 0.22][L] * clamp(0.6 + 0.35 * Math.log10(Q[c] / Qmin), 0.5, 1.7)), fp = L ? hw * 5 + 0.6 : hw * 2, rad = Math.min(14, Math.max(hw + 2.2, fp + 1));
      const ax = X[c], ay = Y[c], bx = X[r] - ax, by = Y[r] - ay, ll = bx * bx + by * by + 1e-9, x0 = Math.max(0, Math.floor(Math.min(ax, X[r]) - rad)), x1 = Math.min(n - 1, Math.ceil(Math.max(ax, X[r]) + rad)), y0 = Math.max(0, Math.floor(Math.min(ay, Y[r]) - rad)), y1 = Math.min(n - 1, Math.ceil(Math.max(ay, Y[r]) + rad)), za = z[c], zb = Math.max(sea, z[r]);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const px = x + .5 - ax, py = y + .5 - ay, t = clamp((px * bx + py * by) / ll, 0, 1), D = Math.hypot(px - bx * t, py - by * t), k = y * n + x; if (D - hw < sdf[k]) { sdf[k] = D - hw; rq[k] = Q[c]; } const e = D / fp; if (e < fl[k]) { fl[k] = e; zr[k] = mix(za, zb, t); } }
    }
    for (let c = 0; c < N2; c++) { // floodplains and channel beds
      if (fl[c] < 1.6 && z[c] > sea) { const flat = L ? sstep(1.6, 0.5, fl[c]) : 0, tgt = zr[c] + 0.0015 * dx; if (z[c] < tgt + dx * 0.12) z[c] = mix(z[c], Math.min(z[c], tgt), flat * 0.85); if (sdf[c] < 0.4) z[c] = Math.min(z[c], zr[c] - (L ? dx * 0.02 : 0)); }
    }
    for (let c = 0; c < N2; c++) {
      const k = c * 4; aux[k] = clamp(128 + sdf[c] * 48, 0, 255); aux[k + 1] = clamp(Math.log2(1 + Math.max(Q[c], sdf[c] < 2.7 ? rq[c] : 0) / Qmin * 4) * 22, 0, 255);
      aux[k + 2] = clamp((fl[c] < 2 ? (2 - fl[c]) * 90 : 0) + 160 * Math.min(1, lat(sed, ((c % n) + .5) / n, ((c / n | 0) + .5) / n) * 0.5), 0, 255); aux[k + 3] = clamp(128 + (hard ? hard[c] : 0) * 110, 0, 255);
    }
    return { water, aux };
  }
}

// Wet basins do not stay closed: their rivers have cut a gorge through the lowest rim (the Danube's
// Iron Gate, the Yangtze's Three Gorges). Dry ones keep their inland drainage; some lakes survive.
function breach(z, T, P, st, half, sea) {
  const f = route(z, M, sea, z, [], new Float32Array(M * M).fill(1), half, st);
  for (let i = 0; i < f.no; i++) {
    const c = f.order[i]; if (f.fill[c] - z[c] < 0.004 || P[c] < 0.35 * 0.0589 * Math.max(4, T[c] - 6.5 * z[c])) continue; if (hash3(c, 7, (z[c] * 1000) | 0) % 9 === 0 && f.fill[c] - z[c] < 0.3) continue;
    let h = z[c], q = f.rcv[c], n = 0; while (q >= 0 && z[q] >= h - 1e-5 && n++ < 200) { h -= 2e-4; z[q] = Math.max(sea - 0.01, h); q = f.rcv[q]; }
  }
}
function blur(a, m, r) { const t = new Float32Array(m * m); for (let k = 0; k < r; k++) { for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { const c = j * m + i; t[c] = 0.25 * (a[i ? c - 1 : c] + 2 * a[c] + a[i < m - 1 ? c + 1 : c]); } for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { const c = j * m + i; a[c] = 0.25 * (t[j ? c - m : c] + 2 * t[c] + t[j < m - 1 ? c + m : c]); } } }
function extent(lo, hi, m, r) { const a = new Float32Array(m * m), b = a.slice(); for (let k = 0; k < r; k++) { for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) { let l = lo[c], h = hi[c]; if (i) { l = Math.min(l, lo[c - 1]); h = Math.max(h, hi[c - 1]); } if (i < m - 1) { l = Math.min(l, lo[c + 1]); h = Math.max(h, hi[c + 1]); } if (j) { l = Math.min(l, lo[c - m]); h = Math.max(h, hi[c - m]); } if (j < m - 1) { l = Math.min(l, lo[c + m]); h = Math.max(h, hi[c + m]); } a[c] = l; b[c] = h; } lo.set(a); hi.set(b); } }
function up2(z, m) { // cubic 2x upsample, cell-centred
  const h = m / 2, t = new Float32Array(m * h), o = new Float32Array(m * m), W = [-0.0703, 0.8672, 0.2266, -0.0234];
  for (let j = 0; j < h; j++) for (let i = 0; i < m; i++) { const a = i >> 1, s = i & 1 ? 1 : -1, x = k => z[j * h + clamp(a + s * k, 0, h - 1)]; t[j * m + i] = W[0] * x(-1) + W[1] * x(0) + W[2] * x(1) + W[3] * x(2); }
  for (let j = 0; j < m; j++) { const a = j >> 1, s = j & 1 ? 1 : -1, r = k => clamp(a + s * k, 0, h - 1) * m, A = r(-1), B = r(0), C = r(1), D = r(2); for (let i = 0; i < m; i++) o[j * m + i] = W[0] * t[A + i] + W[1] * t[B + i] + W[2] * t[C + i] + W[3] * t[D + i]; } return o;
}
function resize(a, m) { const h = Math.round(Math.sqrt(a.length)), o = new Float32Array(m * m); for (let j = 0, c = 0; j < m; j++) { const y = clamp((j + .5) * h / m - .5, 0, h - 1.001), J = y | 0, b = y - J; for (let i = 0; i < m; i++, c++) { const x = clamp((i + .5) * h / m - .5, 0, h - 1.001), I = x | 0, t = x - I, k = J * h + I; o[c] = mix(mix(a[k], a[k + 1], t), mix(a[k + h], a[k + h + 1], t), b); } } return o; }
function creep(z, m, sea, k, Q) { // soil creep rounds hilltops, leaves channels alone
  const t = creep.t && creep.t.length === m * m ? creep.t : (creep.t = new Float32Array(m * m)); t.set(z);
  for (let j = 1; j < m - 1; j++) for (let i = 1; i < m - 1; i++) { const c = j * m + i; if (t[c] < sea) continue; const l = (t[c - 1] + t[c + 1] + t[c - m] + t[c + m]) * 0.25 - t[c]; z[c] += l * (l < 0 ? k * 1.4 : k * 0.4); }
}

// Priority-flood with 1 m buckets, picking each cell's receiver among already-drained neighbours,
// then accumulate runoff. O(n).
const JIT = new Float32Array(4096); { const r = rng(77); for (let i = 0; i < 4096; i++) JIT[i] = r() * 2 - 1; }
const NB = 24000; const head = new Int32Array(NB), tail = new Int32Array(NB); // first in, first out: water crosses flats by the shortest way
function route(z, m, sea, h0, inflow, run, half, st) {
  const N2 = m * m, next = new Int32Array(N2), fill = new Float32Array(N2), rcv = new Int32Array(N2).fill(-1), order = new Int32Array(N2), st8 = new Uint8Array(N2), Q = new Float32Array(N2); head.fill(-1); const bk = v => clamp(((v + 11.5) * 1000) | 0, 0, NB - 1); let lo = NB, no = 0;
  const push = (c, v) => { fill[c] = v; st8[c] = 1; const b = bk(v); next[c] = -1; if (head[b] < 0) head[b] = c; else next[tail[b]] = c; tail[b] = c; if (b < lo) lo = b; };
  const hm = Math.round(Math.sqrt(h0.length)), kk = hm / m;
  for (let j = 0, c = 0; j < m; j++) for (let i = 0; i < m; i++, c++) if (z[c] <= sea && h0[Math.min(hm - 1, (j * kk) | 0) * hm + Math.min(hm - 1, (i * kk) | 0)] < sea + 0.03) push(c, z[c]); else if (i === 0 || j === 0 || i === m - 1 || j === m - 1) push(c, z[c]);
  const D = [-1, 1, -m, m, -m - 1, -m + 1, m - 1, m + 1], G = [1, 1, 1, 1, .7071, .7071, .7071, .7071];
  for (let b = lo; b < NB; b++) {
    lo = b;
    while (head[b] >= 0) {
      const c = head[b]; head[b] = next[c]; st8[c] = 2; order[no++] = c; const i = c % m, j = (c / m) | 0, f = fill[c], ocean = z[c] <= sea, edge = i === 0 || j === 0 || i === m - 1 || j === m - 1; let best = 1e-9, r = rcv[c];
      for (let k = 0; k < 8; k++) {
        if ((i === 0 && (k === 0 || k === 4 || k === 6)) || (i === m - 1 && (k === 1 || k === 5 || k === 7)) || (j === 0 && (k === 2 || k === 4 || k === 5)) || (j === m - 1 && (k === 3 || k === 6 || k === 7))) continue; const e = c + D[k];
        if (st8[e] === 0) { rcv[e] = c; push(e, Math.max(z[e], f + 1e-6)); if (lo < b) { b = lo; } } else if (st8[e] === 2 && !ocean && !edge) { const s = (f - fill[e]) * G[k] * (1 + 0.45 * JIT[(c * 8 + k * 13 + (c >> 7) * 3) & 4095]); if (s > best) { best = s; r = e; } }
      }
      rcv[c] = edge || ocean ? -1 : r; if (head[b] < 0) break;
    }
  }
  for (let c = 0; c < N2; c++) Q[c] = z[c] > sea ? run[c] : 0;
  for (const [x, y, q] of inflow) { const i = clamp(((x + half) / st) | 0, 2, m - 3), j = clamp(((y + half) / st) | 0, 2, m - 3); let b = j * m + i; for (let a = -2; a <= 2; a++) for (let e = -2; e <= 2; e++) { const c = (j + a) * m + i + e; if (c >= 0 && c < N2 && z[c] < z[b]) b = c; } Q[b] += q; }
  for (let i = no - 1; i >= 0; i--) { const c = order[i], r = rcv[c]; if (r >= 0) Q[r] += Q[c]; }
  return { Q, rcv, fill, order, no };
}
