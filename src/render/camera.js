// Orbit camera that works from deep space down to a hillside. Everything is in doubles; the GPU only
// ever sees positions relative to the eye.
const R = 6371; export const FOV = 40 * Math.PI / 180;
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
export const V = { add, dot, cross, unit, turn(v, ax, a) { const c = Math.cos(a), s = Math.sin(a), k = cross(ax, v), d = dot(ax, v) * (1 - c); return v.map((x, i) => x * c + k[i] * s + ax[i] * d); } };
const ss = (a, b, x) => { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
export const autoExag = d => 1 + 9 * ss(Math.log(25), Math.log(9000), Math.log(Math.max(1, d)));

export class Camera {
  constructor() { this.f = unit([.9, .3, -.3]); this.d = 21000; this.tilt = 0; this.head = 0; this.gh = 0; this.goal = null; this.vel = [0, 0]; this.aspect = 1; this.tan = Math.tan(FOV / 2); this.dT = this.d; this.tT = 0; this.hT = 0; this.update(1, () => 0); }
  get maxTilt() { return 1.42 * (1 - ss(Math.log(250), Math.log(7000), Math.log(this.d))); }
  frame(f = this.f) { let e = cross([0, 1, 0], f); const l = Math.hypot(...e); e = l < 1e-4 ? [1, 0, 0] : e.map(v => v / l); const n = cross(f, e), c = Math.cos(this.head), s = Math.sin(this.head); return { e, n, fwd: add(n.map(v => v * c), e, s), right: add(e.map(v => v * c), n, -s) }; }
  move(right, fwd) { const o = this.frame(), v = add(o.right.map(x => x * right), o.fwd, fwd), a = Math.hypot(...v); if (a < 1e-12) return; const h0 = o.fwd; this.f = unit(add(this.f.map(x => x * Math.cos(a)), v, Math.sin(a) / a)); this.keep(h0); }
  keep() { const lim = .9994; if (Math.abs(this.f[1]) > lim) { const l = Math.hypot(this.f[0], this.f[2]) || 1e-6, k = Math.sqrt(1 - lim * lim) / l; this.f = [this.f[0] * k, Math.sign(this.f[1]) * lim, this.f[2] * k]; } }
  drag(dx, dy, h) { const k = 2 * this.tan * this.d / h / R, c = Math.max(.35, Math.cos(this.tilt)); const lim = Math.min(k, 2.4 / h); this.move(-dx * lim, dy * lim / c); }
  flyTo(f, d, tilt = null, head = null, ms = 2600) { const a = Math.acos(Math.max(-1, Math.min(1, dot(this.f, f)))); this.goal = { f0: this.f, f1: unit(f), a, d0: this.d, d1: d, t0: this.tilt, t1: tilt ?? 0, h0: this.head, h1: head ?? this.head, s: performance.now(), ms: ms * (1 + a * .3), hump: Math.min(1.6, a * .9) }; }
  update(dt, height, ex = 1) {
    const g = this.goal; if (g) { const t = Math.min(1, (performance.now() - g.s) / g.ms), e = t * t * t * (t * (t * 6 - 15) + 10); if (g.a > 1e-6) { const s = Math.sin(g.a); this.f = s > 1e-4 ? unit(add(g.f0.map(v => v * Math.sin((1 - e) * g.a) / s), g.f1, Math.sin(e * g.a) / s)) : g.f1; } this.d = this.dT = Math.min(26000, Math.exp(Math.log(g.d0) * (1 - e) + Math.log(g.d1) * e + g.hump * Math.sin(Math.PI * e))); this.tilt = this.tT = g.t0 + (g.t1 - g.t0) * e; this.head = this.hT = g.h0 + (g.h1 - g.h0) * e; if (t >= 1) this.goal = null; }
    else { const k = 1 - Math.exp(-dt * 11); this.d *= Math.exp((Math.log(this.dT) - Math.log(this.d)) * k); this.tilt += (this.tT - this.tilt) * k; this.head += (this.hT - this.head) * k; if (Math.hypot(...this.vel) > 1e-7) { this.move(this.vel[0] * dt, this.vel[1] * dt); const q = Math.exp(-dt * 4.5); this.vel = [this.vel[0] * q, this.vel[1] * q]; } }
    this.tilt = Math.min(this.tilt, this.maxTilt); const G = height(this.f) * ex; this.gh += (G - this.gh) * (1 - Math.exp(-dt * 6)); if (!isFinite(this.gh)) this.gh = 0;
    const o = this.frame(), ct = Math.cos(this.tilt), st = Math.sin(this.tilt), T = this.f.map(v => v * (R + this.gh)); let C = add(add(T, this.f, this.d * ct), o.fwd, -this.d * st); const cl = Math.hypot(...C), cu = C.map(v => v / cl), floor = R + height(cu) * ex + Math.min(.12, this.d * .12); if (cl < floor) C = cu.map(v => v * floor);
    this.pos = C; this.alt = Math.hypot(...C) - R; const look = unit(add(T, C, -1)), up0 = add(o.fwd.map(v => v * ct), this.f, st), right = unit(cross(look, up0)), up = cross(right, look); this.look = look; this.right = right; this.up = up;
    const h = Math.max(.01, Math.hypot(...C) - (R + height(cu) * ex)), near = Math.max(.004, h * .12), far = Math.sqrt(2 * R * (this.alt + 1) + this.alt ** 2) + 700 + this.d * .4, a = this.aspect, t = this.tan;
    this.basis = new Float32Array([...right, ...up, ...look.map(v => -v)]); this.view = new Float32Array([right[0], up[0], -look[0], 0, right[1], up[1], -look[1], 0, right[2], up[2], -look[2], 0, 0, 0, 0, 1]); this.proj = new Float32Array([1 / (t * a), 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0]);
    const pl = (n, k) => { const v = add(look.map(x => x * k), n), l = Math.hypot(...v); return v.map(x => x / l); }; this.planes = [pl(right, t * a), pl(right.map(v => -v), t * a), pl(up, t), pl(up.map(v => -v), t)];
  }
  ray(x, y, w, h) { return unit(add(add(this.look, this.right, (x / w * 2 - 1) * this.tan * this.aspect), this.up, (1 - y / h * 2) * this.tan)); }
  pick(x, y, w, h) { const d = this.ray(x, y, w, h), r = R + Math.max(0, this.gh), b = dot(this.pos, d), c = dot(this.pos, this.pos) - r * r, q = b * b - c; if (q < 0) return null; const t = -b - Math.sqrt(q); return t > 0 ? unit(add(this.pos, d, t)) : null; }
  project(q, w, h, lift = 0) { const p = add(q.map(v => v * (R + lift)), this.pos, -1), z = dot(p, this.look); if (z <= 0) return null; if (dot(q, this.pos) < R * .995) return null; return [(dot(p, this.right) / (z * this.tan * this.aspect) + 1) * w / 2, (1 - dot(p, this.up) / (z * this.tan)) * h / 2]; }
  zoom(k, at) { this.goal = null; const d0 = this.dT; this.dT = Math.max(.35, Math.min(24000, d0 * k)); if (at && k < 1) { const s = 1 - this.dT / d0, a = Math.acos(Math.max(-1, Math.min(1, dot(this.f, at)))); if (a > 1e-7 && a < 1) this.f = unit(add(this.f.map(v => v * (1 - s * .85)), at, s * .85)); this.keep(); } }
}
