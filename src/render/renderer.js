// WebGL2 renderer. The planet is one quadtree of camera-relative patches; height and colour come from
// a cube map of the whole planet plus three nested eroded landscape windows under the camera.
import * as G from './glsl.js';
export const R = 6371; const GRID = 64, WN = 768, NODES = 420;

export class Renderer {
  constructor(canvas, { low = false } = {}) {
    this.canvas = canvas; this.low = low; this.scale = 1; this.win = [0, 1, 2].map(() => ({ cur: -1, layers: [null, null] }));
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' }); if (!gl) throw new Error('no-webgl2');
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.win.forEach(w => { w.cur = -1; w.layers = [null, null]; }); this.init(); this.lost = false; this.onrestore?.(); });
    this.init();
  }
  program(vs, fs) {
    const gl = this.gl, mk = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, '#version 300 es\n' + s); gl.compileShader(h); return h; }, a = mk(gl.VERTEX_SHADER, vs), b = mk(gl.FRAGMENT_SHADER, fs), p = gl.createProgram(); gl.attachShader(p, a); gl.attachShader(p, b);
    ['position', 'iNode', 'iRel'].forEach((n, i) => vs.includes('iNode') && gl.bindAttribLocation(p, i, n)); if (vs.includes('iA')) ['position', 'iA', 'iB', 'iW', 'iC', 'iS'].forEach((n, i) => gl.bindAttribLocation(p, i, n)); if (vs === G.QUAD_VS) gl.bindAttribLocation(p, 0, 'position');
    return { p, a, b, u: null };
  }
  use(P) { // link results are collected on first use, so drivers can compile everything in parallel
    const gl = this.gl; if (!P.u) {
      if (!gl.getProgramParameter(P.p, gl.LINK_STATUS)) throw new Error('shader: ' + (gl.getShaderInfoLog(P.a) || '') + (gl.getShaderInfoLog(P.b) || '') + (gl.getProgramInfoLog(P.p) || ''));
      P.u = {}; P.t = {}; const n = gl.getProgramParameter(P.p, gl.ACTIVE_UNIFORMS); let unit = 0; gl.useProgram(P.p); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(P.p, i), k = a.name.replace('[0]', ''); P.u[k] = gl.getUniformLocation(P.p, a.name); if (a.type === gl.SAMPLER_2D || a.type === gl.SAMPLER_CUBE || a.type === gl.SAMPLER_2D_ARRAY) { P.t[k] = unit; gl.uniform1i(P.u[k], unit++); } }
    } gl.useProgram(P.p); return P.u;
  }
  tex(P, name, target, t) { if (P.t[name] === undefined) return; const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + P.t[name]); gl.bindTexture(target, t); }
  cube(n, fmt, { mips = false, linear = true } = {}) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_CUBE_MAP, t); gl.texStorage2D(gl.TEXTURE_CUBE_MAP, mips ? Math.log2(n) + 1 : 1, fmt, n, n); const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : f); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, f); return t;
  }
  array(fmt, mips, linear) {
    const gl = this.gl, T = gl.TEXTURE_2D_ARRAY, t = gl.createTexture(); gl.bindTexture(T, t); gl.texStorage3D(T, mips ? 8 : 1, fmt, WN, WN, 6); gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : linear ? gl.LINEAR : gl.NEAREST); gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST); gl.texParameteri(T, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(T, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t;
  }
  init() {
    const gl = this.gl; gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float'); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.BN = this.low ? 512 : 1024;
    this.P = { base: this.program(G.QUAD_VS, G.BASE_FS), grad: this.program(G.QUAD_VS, G.GRAD_FS), cloud: this.program(G.QUAD_VS, G.CLOUD_FS), nrm: this.program(G.QUAD_VS, G.NORMAL_FS), sky: this.program(G.QUAD_VS, G.SKY_FS), terr: this.program(G.TERRAIN_VS, G.TERRAIN_FS), line: this.program(G.LINE_VS, G.LINE_FS) };
    for (const k in this.P) gl.linkProgram(this.P[k].p);
    this.A = this.cube(256, gl.RGBA16F); this.B = this.cube(256, gl.RGBA16F); this.C = this.cube(256, gl.RGBA16F); this.F = this.cube(256, gl.R8, { linear: false }); this.PL = this.cube(256, gl.R8, { linear: false });
    this.baseH = this.cube(this.BN, gl.RGBA16F); this.base = this.cube(this.BN, gl.RGBA16F, { mips: true }); this.cloud = this.cube(512, gl.RGBA8, { mips: true });
    this.hgt = this.array(gl.RG32F, false, false); this.nrm = this.array(gl.RGBA16F, true, true); this.aux = this.array(gl.RGBA8, true, true);
    this.detail = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.detail); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([128])); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); this.hasDetail = 0;
    this.fbo = gl.createFramebuffer();
    const buf = (d, t = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(t, b); gl.bufferData(t, d, gl.STATIC_DRAW); return b; };
    this.quad = gl.createVertexArray(); gl.bindVertexArray(this.quad); buf(new Float32Array([-1, -1, 3, -1, -1, 3])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // patch: (GRID+1)^2 vertices plus a skirt ring
    const V = [], I = [], n = GRID + 1; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) V.push(i / GRID * 2 - 1, j / GRID * 2 - 1, 0); for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) { const a = j * n + i; I.push(a, a + 1, a + n, a + 1, a + n + 1, a + n); }
    const ring = []; for (let i = 0; i < GRID; i++) ring.push(i); for (let j = 0; j < GRID; j++) ring.push(j * n + GRID); for (let i = GRID; i > 0; i--) ring.push(GRID * n + i); for (let j = GRID; j > 0; j--) ring.push(j * n);
    const s0 = V.length / 3; for (const r of ring) V.push(V[3 * r], V[3 * r + 1], 1); for (let k = 0; k < ring.length; k++) { const q = (k + 1) % ring.length; I.push(ring[k], ring[q], s0 + k, ring[q], s0 + q, s0 + k); }
    this.count = I.length; this.patch = gl.createVertexArray(); gl.bindVertexArray(this.patch); buf(new Float32Array(V)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); buf(new Uint16Array(I), gl.ELEMENT_ARRAY_BUFFER);
    this.inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferData(gl.ARRAY_BUFFER, NODES * 32, gl.DYNAMIC_DRAW); this.instData = new Float32Array(NODES * 8); for (let k = 0; k < 2; k++) { gl.enableVertexAttribArray(1 + k); gl.vertexAttribPointer(1 + k, 4, gl.FLOAT, false, 32, k * 16); gl.vertexAttribDivisor(1 + k, 1); }
    const strip = () => { const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buf(new Float32Array([0, -1, 1, -1, 0, 1, 1, 1])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); [[3, 0], [3, 12], [3, 24], [4, 36], [3, 52]].forEach(([s, o], k) => { gl.enableVertexAttribArray(k + 1); gl.vertexAttribPointer(k + 1, s, gl.FLOAT, false, 64, o); gl.vertexAttribDivisor(k + 1, 1); }); return { vao, b, n: 0 }; };
    this.rivers = strip(); this.bounds = strip(); gl.bindVertexArray(null);
    this.pal = new Float32Array(192); for (let i = 0; i < 64; i++) this.pal.set(plateColor(i), i * 3);
    this.cloudsDone = false; this.snap = null; this.winDirty = new Set();
  }
  setDetail(img) { const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.detail); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img); this.hasDetail = 1; if (this.snap) this.rebase(); }
  faces(P, target, size) { // draw a full-screen pass into every face of a cube map
    const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, size, size); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.bindVertexArray(this.quad);
    for (let f = 0; f < 6; f++) { gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, target, 0); gl.uniform1i(P.u.uFace, f); gl.drawArrays(gl.TRIANGLES, 0, 3); } gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  setSnap(s) {
    const gl = this.gl, C = gl.TEXTURE_CUBE_MAP, up = (t, d, f, ty, k) => { gl.bindTexture(C, t); for (let i = 0; i < 6; i++) gl.texSubImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, 0, 0, 256, 256, f, ty, d, i * 65536 * k); };
    gl.activeTexture(gl.TEXTURE0); up(this.A, s.A, gl.RGBA, gl.HALF_FLOAT, 4); up(this.B, s.B, gl.RGBA, gl.HALF_FLOAT, 4); up(this.C, s.C, gl.RGBA, gl.HALF_FLOAT, 4); up(this.F, s.frame, gl.RED, gl.UNSIGNED_BYTE, 1); up(this.PL, s.plate, gl.RED, gl.UNSIGNED_BYTE, 1);
    for (const [L, d] of [[this.rivers, s.river], [this.bounds, s.bounds]]) { gl.bindBuffer(gl.ARRAY_BUFFER, L.b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); L.n = d.length / 16; }
    this.snap = s; this.omega = new Float32Array(s.omega); this.inv = new Float32Array(576); for (let f = 0; f < 64; f++) for (let k = 0; k < 9; k++) this.inv[f * 9 + k] = s.mats[f * 9 + k]; // row-major world->crust read as columns: v * M in the shader
    this.rebase();
  }
  rebase() {
    const gl = this.gl, s = this.snap, C = gl.TEXTURE_CUBE_MAP; let P = this.P.base, u = this.use(P); this.tex(P, 'uA', C, this.A); this.tex(P, 'uB', C, this.B); this.tex(P, 'uC', C, this.C); this.tex(P, 'uFrame', C, this.F); this.tex(P, 'uDetail', gl.TEXTURE_2D, this.detail);
    gl.uniformMatrix3fv(u.uInv, false, this.inv); gl.uniform1f(u.uHasDetail, this.hasDetail); gl.uniform1f(u.uSea, s.sea); this.faces(P, this.baseH, this.BN);
    P = this.P.grad; u = this.use(P); this.tex(P, 'uH', C, this.baseH); gl.uniform1f(u.uN, this.BN); this.faces(P, this.base, this.BN); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(C, this.base); gl.generateMipmap(C);
    if (!this.cloudsDone) { P = this.P.cloud; this.use(P); this.faces(P, this.cloud, 512); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(C, this.cloud); gl.generateMipmap(C); this.cloudsDone = true; }
  }
  setWindow(m, now) { // new landscape arrives in the spare layer and fades in over the old one
    const gl = this.gl, l = m.job.level, W = this.win[l], k = W.cur < 0 ? 0 : 1 - W.cur, z = l * 2 + k, T = gl.TEXTURE_2D_ARRAY; gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(T, this.hgt); gl.texSubImage3D(T, 0, 0, 0, z, WN, WN, 1, gl.RG, gl.FLOAT, m.hgt); gl.bindTexture(T, this.aux); gl.texSubImage3D(T, 0, 0, 0, z, WN, WN, 1, gl.RGBA, gl.UNSIGNED_BYTE, m.aux); gl.generateMipmap(T);
    const old = W.layers[W.cur]; if (old) { old.out = now; old.w0 = old.w; } W.layers[k] = { job: m.job, half: m.half, hgt: m.hgt, w: 0, in: now, fade: m.job.warm ? 260 : 550 }; W.cur = k; this.winDirty.add(z);
  }
  dropWindow(l, now) { const W = this.win[l]; for (const L of W.layers) if (L && !L.out) { L.out = now; L.w0 = L.w; L.gone = true; } W.cur = -1; }
  clearWindows() { this.win.forEach(w => { w.cur = -1; w.layers = [null, null]; }); }
  bakeNormals(z, L, sun, ex, sea) {
    const gl = this.gl, P = this.P.nrm, u = this.use(P); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.nrm, 0, z); gl.viewport(0, 0, WN, WN); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    this.tex(P, 'uHgt', gl.TEXTURE_2D_ARRAY, this.hgt); gl.uniform1i(u.uLayer, z); gl.uniform1f(u.uN, WN); gl.uniform1f(u.uDx, 2 * L.half / WN); gl.uniform1f(u.uSea, sea); gl.uniform1f(u.uEx, ex); const d = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; L.sun = [d(sun, L.e1), d(sun, L.e2), d(sun, L.w3)]; L.ex = ex; gl.uniform3fv(u.uL, L.sun);
    gl.bindVertexArray(this.quad); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // height of the ground (km) at a world direction, from the finest data on hand
  height(q, water = true) {
    const s = this.snap; if (!s) return 0; for (let l = 2; l >= 0; l--) { const L = this.win[l].layers[this.win[l].cur]; if (!L || !L.e1) continue; const c = q[0] * L.w3[0] + q[1] * L.w3[1] + q[2] * L.w3[2]; if (c < .5) continue; const x = (q[0] * L.e1[0] + q[1] * L.e1[1] + q[2] * L.e1[2]) / c * R / L.half, y = (q[0] * L.e2[0] + q[1] * L.e2[1] + q[2] * L.e2[2]) / c * R / L.half; if (Math.max(Math.abs(x), Math.abs(y)) > .93) continue; const u = (x + 1) * WN / 2 - .5, v = (y + 1) * WN / 2 - .5, i = u | 0, j = v | 0, a = u - i, b = v - j, H = (i, j) => { const o = (j * WN + i) * 2; return water ? Math.max(L.hgt[o], L.hgt[o + 1]) : L.hgt[o]; }; const h = (H(i, j) * (1 - a) + H(i + 1, j) * a) * (1 - b) + (H(i, j + 1) * (1 - a) + H(i + 1, j + 1) * a) * b; return water ? Math.max(h, s.sea) : h; }
    const h = s.grid.sample(s.z, q[0], q[1], q[2]); return water ? Math.max(h, s.sea) : h;
  }

  resize(w, h, dpr) { const s = Math.min(dpr, 2) * this.scale, W = Math.round(w * s), H = Math.round(h * s); if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; } }

  // pick quadtree patches: refine by distance, drop what is off screen or over the horizon
  select(cam, ex, maxH) {
    const out = this.instData, C = cam.pos, cl = Math.hypot(...C), hc = Math.acos(Math.min(1, R / Math.max(R + .01, cl))) + Math.acos(R / (R + maxH * ex + .02)), Cd = C.map(v => v / cl), pl = cam.planes, q4 = Math.PI / 4; let n = 0; const K = this.low ? 1.25 : 1.75, stack = []; for (let f = 0; f < 6; f++) stack.push([f, 0, 0, 1]);
    while (stack.length) {
      const [f, a, b, w] = stack.pop(), s = Math.tan(a * q4), t = Math.tan(b * q4), l = 1 / Math.sqrt(1 + s * s + t * t), X = f === 0 ? 1 : f === 1 ? -1 : f === 5 ? -s : s, Y = f === 2 ? 1 : f === 3 ? -1 : -t, Z = f === 0 ? -s : f === 1 ? s : f === 2 ? t : f === 3 ? -t : f === 4 ? 1 : -1, x = X * l, y = Y * l, z = Z * l, rad = w * R * 1.13;
      if (w < 1) { const ang = Math.acos(Math.max(-1, Math.min(1, x * Cd[0] + y * Cd[1] + z * Cd[2]))); if (ang - rad / R > hc) continue; }
      const px = x * R - C[0], py = y * R - C[1], pz = z * R - C[2], rr = rad + 10 * ex; let vis = true; if (w < 1) for (const p of pl) if (px * p[0] + py * p[1] + pz * p[2] < -rr) { vis = false; break; } if (!vis) continue;
      const d = Math.max(.02, Math.hypot(px, py, pz) - rad * .75), size = w * 2 * R * q4; if (size > d * K && size > 1.3 && n + stack.length < NODES - 8) { const h = w / 2; stack.push([f, a - h, b - h, h], [f, a + h, b - h, h], [f, a - h, b + h, h], [f, a + h, b + h, h]); continue; }
      if (n >= NODES) break; const o = n++ * 8; out[o] = f; out[o + 1] = a; out[o + 2] = b; out[o + 3] = w; out[o + 4] = px; out[o + 5] = py; out[o + 6] = pz; out[o + 7] = Math.min(size * .03, 6) * Math.max(1, ex * .6) + .02 * ex;
    }
    return n;
  }

  draw(cam, o, now) {
    const gl = this.gl, s = this.snap; if (!s) return; const W = this.canvas.width, H = this.canvas.height, CB = gl.TEXTURE_CUBE_MAP;
    // windows ride on their crust: rotate their axes to the displayed instant
    const wm = new Float32Array(54), wp = new Float32Array(24), sun = o.sun; let baked = 0, w0 = null;
    for (let l = 0; l < 3; l++) { const Wn = this.win[l], one = Wn.layers[0] && Wn.layers[1];
      for (let k = 0; k < 2; k++) {
        const L = Wn.layers[k], z = l * 2 + k; if (!L) continue; const f = L.job.frame * 9, m = s.mats, om = s.omega, dl = o.delta, rot = v => { const q = [0, 1, 2].map(i => m[f + i] * v[0] + m[f + 3 + i] * v[1] + m[f + 6 + i] * v[2]), a = L.job.frame * 3, w = [om[a] * dl, om[a + 1] * dl, om[a + 2] * dl]; const r = [q[0] + w[1] * q[2] - w[2] * q[1], q[1] + w[2] * q[0] - w[0] * q[2], q[2] + w[0] * q[1] - w[1] * q[0]], n = 1 / Math.hypot(...r); return r.map(v => v * n); };
        L.w3 = rot(L.job.lw); L.e1 = rot(L.job.l1); L.e2 = rot(L.job.l2); if (!isFinite(L.w3[0])) { Wn.layers[k] = null; if (Wn.cur === k) Wn.cur = -1; continue; }
        const cur = Wn.cur === k; L.w = L.out ? 1 : Math.min(1, (now - L.in) / L.fade); const other = Wn.layers[1 - k];
        if (L.out) { const g = other && !L.gone && !other.out ? other.fade : 450, a = Math.min(1, (now - L.out) / g); if (a >= 1) { Wn.layers[k] = null; continue; } L.w = L.w0 * (k === 0 && !L.gone ? 1 : 1 - a); }
        else if (cur && k === 0 && one && other?.out && !other.gone) L.w = 1; // drawn underneath while the old layer fades off the top
        const dt = L.sun ? Math.hypot(L.sun[0] - dot(sun, L.e1), L.sun[1] - dot(sun, L.e2), L.sun[2] - dot(sun, L.w3)) : 9; if (this.winDirty.has(z) || dt > .05 || Math.abs(L.ex / o.ex - 1) > .06) { this.bakeNormals(z, L, sun, o.ex, s.sea); this.winDirty.delete(z); baked++; }
        wm.set([...L.e1, ...L.e2, ...L.w3], z * 9); wp.set([L.half, L.w, WN, 0], z * 4); if (l === 0 && (!w0 || L.w > w0[1])) w0 = [L, L.w];
      } }
    if (baked) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.nrm); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.clear(gl.DEPTH_BUFFER_BIT);
    let P = this.P.sky, u = this.use(P); gl.uniformMatrix3fv(u.uView, false, cam.basis); gl.uniform2f(u.uTan, cam.tan * cam.aspect, cam.tan); gl.uniform3fv(u.uCam, cam.pos); gl.uniform3fv(u.uSun, sun); gl.uniform1f(u.uAir, o.air); gl.bindVertexArray(this.quad); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const n = this.nodes = this.select(cam, o.ex, 9); gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.instData, 0, n * 8);
    P = this.P.terr; u = this.use(P); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); const T = gl.TEXTURE_2D_ARRAY; this.tex(P, 'uHgt', T, this.hgt); this.tex(P, 'uNrm', T, this.nrm); this.tex(P, 'uAux', T, this.aux);
    for (const [k, t] of [['uBase', this.base], ['uA', this.A], ['uB', this.B], ['uC', this.C], ['uPlate', this.PL], ['uFrame', this.F], ['uCloud', this.cloud]]) this.tex(P, k, CB, t);
    gl.uniformMatrix4fv(u.projectionMatrix, false, cam.proj); gl.uniformMatrix4fv(u.viewMatrix, false, cam.view); gl.uniformMatrix3fv(u.uWin, false, wm); gl.uniform4fv(u.uWinP, wp); gl.uniform3fv(u.uOmega, this.omega); gl.uniform3fv(u.uPal, this.pal);
    const f1 = { uDelta: o.delta, uSea: s.sea, uEx: o.ex, uDry: o.dry ? 1 : 0, uTime: now / 1000, uCloudK: o.clouds, uAlt: cam.alt, uHi: o.hi, uPlateTint: o.tint, uPx: 2 * cam.tan / H, uAir: o.air, uBaseCell: 10008 / this.BN }; for (const k in f1) if (u[k]) gl.uniform1f(u[k], f1[k]); gl.uniform1i(u.uMode, o.mode); gl.uniform3fv(u.uCam, cam.pos); gl.uniform3fv(u.uSun, sun);
    gl.bindVertexArray(this.patch); gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, n);
    // overlays
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); P = this.P.line; u = this.use(P); this.tex(P, 'uBase', CB, this.base); gl.uniformMatrix4fv(u.projectionMatrix, false, cam.proj); gl.uniformMatrix4fv(u.viewMatrix, false, cam.view); gl.uniform3fv(u.uCam, cam.pos); gl.uniform2f(u.uView, W / 2, H / 2); gl.uniform1f(u.uEx, o.ex); gl.uniform1f(u.uSea, o.dry ? -20 : s.sea); gl.uniform1f(u.uDelta, o.delta); gl.uniform1f(u.uScale, H / o.cssH);
    const strip = (L, a, lift, w) => { if (!L.n || a <= 0.01) return; gl.uniform1f(u.uAlpha, a); gl.uniform1f(u.uLift, lift); gl.uniformMatrix3fv(u.uW0, false, wm.subarray(w && w0 ? (this.win[0].layers[0] === w0[0] ? 0 : 9) : 0).slice(0, 9)); gl.uniform4f(u.uW0P, w && w0 ? w0[0].half : 1, w && w0 ? w0[1] : 0, 0, 0); gl.bindVertexArray(L.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, L.n); };
    strip(this.rivers, o.rivers, .5, true); strip(this.bounds, o.bounds, cam.alt * .002, false); gl.depthMask(true); gl.bindVertexArray(null);
  }
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function plateColor(i) { const h = (i * .61803 + .07) % 1, s = .42 + .16 * ((i * 7) % 3) / 2, v = .72 + .16 * ((i * 5) % 4) / 3; return [0, 1, 2].map(k => { const p = Math.abs(((h + [0, 2 / 3, 1 / 3][k]) % 1) * 6 - 3); return v * (1 - s + s * Math.max(0, Math.min(1, p - 1))); }); }
