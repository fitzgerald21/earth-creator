// Equiangular cube-sphere grid. Faces and orientation follow the GL cube-map convention,
// so any per-cell field uploads directly as a cube texture. World axes: +y = north pole,
// +x = (0N, 0E), -z = (0N, 90E).
export const R = 6371; // km
const Q = Math.PI / 4;

export function faceDir(f, s, t, o = [0, 0, 0]) {
  let x, y, z;
  switch (f) {
    case 0: x = 1; y = -t; z = -s; break;
    case 1: x = -1; y = -t; z = s; break;
    case 2: x = s; y = 1; z = t; break;
    case 3: x = s; y = -1; z = -t; break;
    case 4: x = s; y = -t; z = 1; break;
    default: x = -s; y = -t; z = -1;
  }
  const l = 1 / Math.sqrt(1 + s * s + t * t);
  o[0] = x * l; o[1] = y * l; o[2] = z * l;
  return o;
}

// minimax atan on [-1,1], in units of pi/4 (error ~1e-6): this runs millions of times per step
export function atq(x) {
  const y = x * x;
  return x * (1.27320948 + y * (-0.42350816 + y * (0.24642716 + y * (-0.14824695 + y * (0.06704035 - y * 0.01492188)))));
}

export const loc = { f: 0, a: 0, b: 0 }; // result of locate(): face and angular coords in [-1,1]
export function locate(x, y, z) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let s, t, f;
  if (ax >= ay && ax >= az) { if (x > 0) { f = 0; s = -z / ax; t = -y / ax; } else { f = 1; s = z / ax; t = -y / ax; } }
  else if (ay >= az) { if (y > 0) { f = 2; s = x / ay; t = z / ay; } else { f = 3; s = x / ay; t = -z / ay; } }
  else if (z > 0) { f = 4; s = x / az; t = -y / az; } else { f = 5; s = -x / az; t = -y / az; }
  loc.f = f; loc.a = atq(s); loc.b = atq(t);
}

export class Grid {
  constructor(N) {
    this.N = N; const n = this.n = 6 * N * N;
    const pos = this.pos = new Float32Array(n * 3), area = this.area = new Float32Array(n);
    const o = [0, 0, 0];
    for (let f = 0, c = 0; f < 6; f++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, c++) {
      const s = Math.tan(((2 * i + 1) / N - 1) * Q), t = Math.tan(((2 * j + 1) / N - 1) * Q);
      faceDir(f, s, t, o); pos[3 * c] = o[0]; pos[3 * c + 1] = o[1]; pos[3 * c + 2] = o[2];
      const w = 2 * Q / N;
      area[c] = R * R * w * w * (1 + s * s) * (1 + t * t) / Math.pow(1 + s * s + t * t, 1.5);
    }
    // 8 neighbours: E,W,S,N then diagonals (duplicates possible at the 8 cube corners)
    const nb = this.nb = new Int32Array(n * 8), nd = this.nd = new Float32Array(n * 8);
    const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1];
    for (let f = 0, c = 0; f < 6; f++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, c++)
      for (let k = 0; k < 8; k++) {
        const a = i + DI[k], b = j + DJ[k]; let m;
        if (a >= 0 && b >= 0 && a < N && b < N) m = c + DI[k] + DJ[k] * N;
        else {
          faceDir(f, Math.tan(((2 * a + 1) / N - 1) * Q), Math.tan(((2 * b + 1) / N - 1) * Q), o);
          m = this.index(o[0], o[1], o[2]);
          if (m === c) m = nb[c * 8 + (k & 1)];
        }
        nb[c * 8 + k] = m;
        const dx = pos[3 * m] - pos[3 * c], dy = pos[3 * m + 1] - pos[3 * c + 1], dz = pos[3 * m + 2] - pos[3 * c + 2];
        nd[c * 8 + k] = Math.max(1, R * Math.sqrt(dx * dx + dy * dy + dz * dz));
      }
    this.cell = Math.PI / 2 * R / N;
  }
  index(x, y, z) {
    locate(x, y, z); const N = this.N;
    let i = ((loc.a + 1) * 0.5 * N) | 0, j = ((loc.b + 1) * 0.5 * N) | 0;
    if (i >= N) i = N - 1; if (j >= N) j = N - 1;
    return (loc.f * N + j) * N + i;
  }
  // bilinear sample of a per-cell field at any direction
  sample(F, x, y, z) {
    locate(x, y, z); const N = this.N, f = loc.f, u = (loc.a + 1) * 0.5 * N - 0.5, v = (loc.b + 1) * 0.5 * N - 0.5;
    let i = Math.floor(u), j = Math.floor(v); const fu = u - i, fv = v - j;
    if (i >= 0 && j >= 0 && i < N - 1 && j < N - 1) {
      const c = (f * N + j) * N + i;
      return (F[c] * (1 - fu) + F[c + 1] * fu) * (1 - fv) + (F[c + N] * (1 - fu) + F[c + N + 1] * fu) * fv;
    }
    const ci = Math.min(N - 1, Math.max(0, Math.round(u))), cj = Math.min(N - 1, Math.max(0, Math.round(v)));
    const c = (f * N + cj) * N + ci, du = u - ci, dv = v - cj, b = c * 8, nb = this.nb;
    const p = du >= 0 ? nb[b] : nb[b + 1], q = dv >= 0 ? nb[b + 2] : nb[b + 3];
    const r = nb[b + (du >= 0 ? (dv >= 0 ? 4 : 5) : (dv >= 0 ? 6 : 7))], a = Math.abs(du), e = Math.abs(dv);
    return (F[c] * (1 - a) + F[p] * a) * (1 - e) + (F[q] * (1 - a) + F[r] * a) * e;
  }
}

// --- small math shared by the simulation and the renderer ---------------------------------
export function qmul(a, b) {
  const [x, y, z, w] = a, [X, Y, Z, W] = b;
  return [w * X + x * W + y * Z - z * Y, w * Y - x * Z + y * W + z * X, w * Z + x * Y - y * X + z * W, w * W - x * X - y * Y - z * Z];
}
export function qnorm(q) { const l = 1 / Math.hypot(q[0], q[1], q[2], q[3]); return q.map(v => v * l); }
export function qfromw(w, dt) { // rotation vector (rad/Myr) * dt
  const a = Math.hypot(w[0], w[1], w[2]); if (a * Math.abs(dt) < 1e-12) return [0, 0, 0, 1];
  const h = a * dt / 2, s = Math.sin(h) / a; return [w[0] * s, w[1] * s, w[2] * s, Math.cos(h)];
}
export function wfromq(q) { // rotation vector of a (small) rotation
  const s = q[3] < 0 ? -1 : 1, l = Math.hypot(q[0], q[1], q[2]); if (l < 1e-12) return [0, 0, 0];
  const a = 2 * Math.atan2(l, q[3] * s) * s / l; return [q[0] * a, q[1] * a, q[2] * a];
}
export function qmat(q, m = new Float64Array(9)) { // row-major, m * v = rotated v
  const [x, y, z, w] = q;
  m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y - w * z); m[2] = 2 * (x * z + w * y);
  m[3] = 2 * (x * y + w * z); m[4] = 1 - 2 * (x * x + z * z); m[5] = 2 * (y * z - w * x);
  m[6] = 2 * (x * z - w * y); m[7] = 2 * (y * z + w * x); m[8] = 1 - 2 * (x * x + y * y);
  return m;
}
export function ll2v(lat, lon) { const a = lat * Math.PI / 180, o = lon * Math.PI / 180, c = Math.cos(a); return [c * Math.cos(o), Math.sin(a), -c * Math.sin(o)]; }
export function v2ll(x, y, z) { return [Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI, Math.atan2(-z, x) * 180 / Math.PI]; }

// --- noise -----------------------------------------------------------------------------------
export function hash3(x, y, z) {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995); h ^= h >>> 15; h = Math.imul(h, 0x27d4eb2d); return (h ^ (h >>> 13)) >>> 0;
}
const PERM = new Uint8Array(1024), GRAD = new Float32Array(256 * 3);
{ const r = rng(20240607), p = Array.from({ length: 256 }, (_, i) => i); for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0;[p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 1024; i++) PERM[i] = p[i & 255];
  for (let i = 0; i < 256; i++) { const z = r() * 2 - 1, a = r() * 6.2832, q = Math.sqrt(1 - z * z); GRAD[i * 3] = q * Math.cos(a) * 1.6; GRAD[i * 3 + 1] = q * Math.sin(a) * 1.6; GRAD[i * 3 + 2] = z * 1.6; } }
export function noise3(x, y, z) { // gradient noise, roughly [-1,1]
  const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z); x -= fx; y -= fy; z -= fz; const X = fx & 255, Y = fy & 255, Z = fz & 255;
  const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10), w = z * z * z * (z * (z * 6 - 15) + 10), P = PERM, G = GRAD;
  const A = P[X] + Y, B = P[X + 1] + Y, aa = P[A] + Z, ab = P[A + 1] + Z, ba = P[B] + Z, bb = P[B + 1] + Z, x1 = x - 1, y1 = y - 1, z1 = z - 1;
  let i = P[aa] * 3; const n000 = G[i] * x + G[i + 1] * y + G[i + 2] * z; i = P[ba] * 3; const n100 = G[i] * x1 + G[i + 1] * y + G[i + 2] * z;
  i = P[ab] * 3; const n010 = G[i] * x + G[i + 1] * y1 + G[i + 2] * z; i = P[bb] * 3; const n110 = G[i] * x1 + G[i + 1] * y1 + G[i + 2] * z;
  i = P[aa + 1] * 3; const n001 = G[i] * x + G[i + 1] * y + G[i + 2] * z1; i = P[ba + 1] * 3; const n101 = G[i] * x1 + G[i + 1] * y + G[i + 2] * z1;
  i = P[ab + 1] * 3; const n011 = G[i] * x + G[i + 1] * y1 + G[i + 2] * z1; i = P[bb + 1] * 3; const n111 = G[i] * x1 + G[i + 1] * y1 + G[i + 2] * z1;
  const a = n000 + (n100 - n000) * u, b = n010 + (n110 - n010) * u, c = n001 + (n101 - n001) * u, d = n011 + (n111 - n011) * u, e = a + (b - a) * v; return e + (c + (d - c) * v - e) * w;
}
export function fbm(x, y, z, oct, gain = 0.5, lac = 2.03) {
  let s = 0, a = 1, n = 0; for (let i = 0; i < oct; i++) { s += a * noise3(x, y, z); n += a; a *= gain; x = x * lac + 17.3; y = y * lac + 5.1; z = z * lac + 9.7; } return s / n;
}
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
