// Vector overlays traced from the grid: smoothed plate boundaries (with trench teeth) and trunk rivers.
// Each segment is 16 floats: start(3) end(3) rotation vector(3) rgba(4) width, end width, pixel length.
import { KIND } from './tectonics.js';
import { R } from './grid.js';
const COL = { sub: [1, .30, .24, .95], coll: [.93, .36, .80, .95], div: [1, .74, .22, .95], trans: [.62, .84, .92, .7] };
const unit = (p, o) => { const l = 1 / Math.hypot(p[o], p[o + 1], p[o + 2]); p[o] *= l; p[o + 1] *= l; p[o + 2] *= l; };

export function boundaryLines(tec) {
  const { grid, owner, plateOf, bsrc, bkind, omega } = tec, { nb, pos, n, N } = grid, id = new Map(), P = [], ca = [], cb = [], adj = [];
  const kind = c => bsrc[c] === c ? bkind[c] : 0, pl = c => plateOf[owner[c]];
  const node = (a, b) => { if (a > b) [a, b] = [b, a]; const k = a * n + b; let i = id.get(k); if (i === undefined) { i = ca.length; id.set(k, i); ca.push(a); cb.push(b); adj.push([]); P.push(pos[3 * a] + pos[3 * b], pos[3 * a + 1] + pos[3 * b + 1], pos[3 * a + 2] + pos[3 * b + 2]); unit(P, 3 * i); } return i; };
  const quad = (a, b, c, d) => { // cells in ring order: join the midpoints of the sides where the plate changes
    const p = [pl(a), pl(b), pl(c), pl(d)], q = [a, b, c, d], m = []; for (let i = 0; i < 4; i++) if (p[i] !== p[(i + 1) & 3] && q[i] !== q[(i + 1) & 3]) m.push(node(q[i], q[(i + 1) & 3]));
    if (m.length < 2) return; const link = (x, y) => { if (x !== y && !adj[x].includes(y)) { adj[x].push(y); adj[y].push(x); } }; link(m[0], m[1]); if (m.length === 3) link(m[1], m[2]); if (m.length === 4) link(m[2], m[3]);
  };
  for (let c = 0; c < n; c++) {
    const o = c * 8, p = pl(c), r = c % (N * N), i = r % N, j = (r / N) | 0; if (pl(nb[o]) !== p || pl(nb[o + 2]) !== p || pl(nb[o + 4]) !== p) quad(c, nb[o], nb[o + 4], nb[o + 2]);
    if (i === 0 || j === 0 || i === N - 1 || j === N - 1) { quad(c, nb[o], nb[o + 5], nb[o + 3]); quad(c, nb[o + 1], nb[o + 6], nb[o + 2]); quad(c, nb[o + 1], nb[o + 7], nb[o + 3]); }
  }
  const m = ca.length, T = new Float32Array(P);
  for (let it = 0; it < 6; it++) { for (let i = 0; i < m; i++) if (adj[i].length === 2) { const [a, b] = adj[i]; for (let k = 0; k < 3; k++) T[3 * i + k] = P[3 * i + k] * .5 + (P[3 * a + k] + P[3 * b + k]) * .25; } for (let i = 0; i < 3 * m; i++) P[i] = T[i]; }
  for (let i = 0; i < m; i++) unit(P, 3 * i);
  const out = [], cls = i => { const a = kind(ca[i]), b = kind(cb[i]); return a === KIND.SUB || b === KIND.SUB || a === KIND.OVER || b === KIND.OVER ? 'sub' : a === KIND.COLL || b === KIND.COLL ? 'coll' : a === KIND.DIV || b === KIND.DIV ? 'div' : 'trans'; };
  const over = i => kind(ca[i]) === KIND.OVER || kind(cb[i]) === KIND.SUB ? ca[i] : cb[i];
  const rot = i => { const a = owner[ca[i]] * 3, b = owner[cb[i]] * 3; return [(omega[a] + omega[b]) / 2, (omega[a + 1] + omega[b + 1]) / 2, (omega[a + 2] + omega[b + 2]) / 2]; };
  const used = new Set(); let run = 0;
  const seg = (i, j) => {
    const a = Math.min(i, j) * m + Math.max(i, j); if (used.has(a)) return false; used.add(a); const k = cls(i), w = rot(i), c = COL[k]; out.push(P[3 * i], P[3 * i + 1], P[3 * i + 2], P[3 * j], P[3 * j + 1], P[3 * j + 2], ...w, ...c, k === 'trans' ? 1.4 : 2.2, k === 'trans' ? 1.4 : 2.2, 0);
    run += R * Math.hypot(P[3 * i] - P[3 * j], P[3 * i + 1] - P[3 * j + 1], P[3 * i + 2] - P[3 * j + 2]);
    if (k === 'sub' && run > 300) { // a tooth pointing into the overriding plate
      run = 0; const q = over(i), t = [P[3 * j] - P[3 * i], P[3 * j + 1] - P[3 * i + 1], P[3 * j + 2] - P[3 * i + 2]], u = [P[3 * i], P[3 * i + 1], P[3 * i + 2]], s = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]], l = Math.hypot(...s) || 1;
      const sg = (pos[3 * q] - u[0]) * s[0] + (pos[3 * q + 1] - u[1]) * s[1] + (pos[3 * q + 2] - u[2]) * s[2] < 0 ? -1 : 1; out.push(...u, u[0] + s[0] / l * .01 * sg, u[1] + s[1] / l * .01 * sg, u[2] + s[2] / l * .01 * sg, ...w, ...c, 9, 0, 8);
    }
    return true;
  };
  const walk = s => { for (const f of adj[s]) { let a = s, b = f; run = 150; while (seg(a, b)) { const nx = adj[b].length === 2 ? (adj[b][0] === a ? adj[b][1] : adj[b][0]) : -1; if (nx < 0) break; a = b; b = nx; } } };
  for (let i = 0; i < m; i++) if (adj[i].length !== 2) walk(i); for (let i = 0; i < m; i++) if (adj[i].length === 2) walk(i);
  return new Float32Array(out);
}

export function riverLines(tec, surf) {
  const { grid, owner, omega } = tec, { pos, n } = grid, { Q, rcv, z, sea } = surf, list = [], up = new Map(), P = new Map();
  for (let c = 0; c < n; c++) if (Q[c] > 22 && z[c] > sea && rcv[c] >= 0) { list.push(c); const r = rcv[c], u = up.get(r); if (u === undefined || Q[c] > Q[u]) up.set(r, c); }
  const at = c => { let p = P.get(c); if (!p) P.set(c, p = [pos[3 * c], pos[3 * c + 1], pos[3 * c + 2]]); return p; };
  for (const c of list) { at(c); at(rcv[c]); }
  for (let it = 0; it < 3; it++) { const N = new Map(); for (const c of list) { const u = up.get(c); if (u === undefined) continue; const p = at(c), a = at(u), b = at(rcv[c]); N.set(c, p.map((v, k) => v * .5 + (a[k] + b[k]) * .25)); } for (const [c, p] of N) P.set(c, p); }
  const out = new Float32Array(list.length * 16); let o = 0;
  for (const c of list) { const w = owner[c] * 3, s = Math.min(2.6, .45 + .55 * Math.log10(Q[c] / 14)); out.set([...at(c), ...at(rcv[c]), omega[w], omega[w + 1], omega[w + 2], .16, .36, .52, Math.min(.9, .3 + .25 * Math.log10(Q[c] / 14)), s, s, 0], o); o += 16; }
  return out;
}
