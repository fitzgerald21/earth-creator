// Shared shader code. All distances in km, planet radius 6371.
export const COMMON = /* glsl */`
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler2DArray; precision highp sampler2D;
const float R = 6371.0, PI = 3.14159265;
// simulation textures are equiangular cube maps: undo the hardware's gnomonic lookup
vec3 warp(vec3 d) {
  vec3 a = abs(d); float m = max(a.x, max(a.y, a.z)); d /= m; vec3 w = atan(d) * (4.0 / PI);
  return a.x == m ? vec3(d.x, w.yz) : a.y == m ? vec3(w.x, d.y, w.z) : vec3(w.xy, d.z);
}
uint hash(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; return v.x ^ (v.x >> 15u); }
vec3 grad(ivec3 p) { uint h = hash(uvec3(p + 40000)); return vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 511.5 - 1.0; }
float noise(vec3 p) {
  vec3 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6. - 15.) + 10.); ivec3 k = ivec3(i);
  return mix(mix(mix(dot(grad(k), f), dot(grad(k + ivec3(1,0,0)), f - vec3(1,0,0)), u.x), mix(dot(grad(k + ivec3(0,1,0)), f - vec3(0,1,0)), dot(grad(k + ivec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
             mix(mix(dot(grad(k + ivec3(0,0,1)), f - vec3(0,0,1)), dot(grad(k + ivec3(1,0,1)), f - vec3(1,0,1)), u.x), mix(dot(grad(k + ivec3(0,1,1)), f - vec3(0,1,1)), dot(grad(k + ivec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
}
float fbm(vec3 p, int o) { float s = 0., a = .5; for (int i = 0; i < o; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return s; }
`;

// three nested landscape windows, each with a current and a fading-out layer
export const WINDOWS = /* glsl */`
uniform samplerCube uFrame; uniform vec3 uOmega[64]; uniform float uDelta;
vec3 adv(vec3 q) { if (uDelta == 0.) return q; int f = int(textureLod(uFrame, warp(q), 0.).r * 255. + .5); if (f > 63) return q; return normalize(q - cross(uOmega[f], q) * uDelta); }
uniform sampler2DArray uHgt, uNrm, uAux;   // [z, water], [dz/dx, dz/dy, ao, shadow], [river, flow, alluvium, strata]
uniform mat3 uWin[6]; uniform vec4 uWinP[6]; // rows e1, e2, w; (half-size, weight, texel count, -)
uniform samplerCube uBase; uniform float uSea, uBaseCell;
vec2 bilH(vec2 uv, float n, int l) { // manual bilinear: float32 filtering is optional in WebGL2
  vec2 p = clamp(uv * n - .5, vec2(0), vec2(n - 1.001)); ivec2 i = ivec2(p); vec2 f = p - vec2(i); ivec2 m = ivec2(int(n) - 1);
  vec2 a = texelFetch(uHgt, ivec3(i, l), 0).xy, b = texelFetch(uHgt, ivec3(min(i + ivec2(1,0), m), l), 0).xy, c = texelFetch(uHgt, ivec3(min(i + ivec2(0,1), m), l), 0).xy, d = texelFetch(uHgt, ivec3(min(i + ivec2(1), m), l), 0).xy;
  vec2 r = mix(mix(a, b, f.x), mix(c, d, f.x), f.y); if (min(min(a.y, b.y), min(c.y, d.y)) < -50.) r.y = max(max(a.y, b.y), max(c.y, d.y)); return r;
}
float winWeight(vec3 q, int k, out vec2 uv) {
  vec4 P = uWinP[k]; uv = vec2(0); if (P.y <= 0.) return 0.; vec3 e = q * uWin[k]; if (e.z < .5) return 0.;
  vec2 p = e.xy / e.z * R / P.x; vec2 a = 1. - abs(p); float m = min(a.x, a.y); if (m <= 0.) return 0.; uv = p * .5 + .5; return P.y * smoothstep(.01, .16, m);
}
`;

export const ATMOS = /* glsl */`
uniform vec3 uSun; uniform float uAir;
const vec3 BR = vec3(5.8e-3, 13.5e-3, 33.1e-3); const float BM = 3.2e-3, HR = 8., HM = 1.3, AT = 90.;
float chap(float X, float h, float c) { // Chapman grazing function (Schueler 2012)
  float s = sqrt(X + h); if (c >= 0.) return s / (s * c + 1.) * exp(-h);
  float x0 = sqrt(max(0., 1. - c * c)) * (X + h), c0 = sqrt(x0); return 2. * c0 * exp(min(20., X - x0)) - s / (1. - s * c) * exp(-h);
}
vec3 sunTrans(vec3 p) { float r = length(p), h = max(0., r - R), c = dot(p / r, uSun); return exp(-uAir * (BR * HR * chap(R / HR, h / HR, c) + BM * 1.1 * HM * chap(R / HM, h / HM, c))); }
// single scattering from ro along rd for t in [t0, t1]; T returns the view transmittance
vec3 scatter(vec3 ro, vec3 rd, float t0, float t1, int N, out vec3 T) {
  float mu = dot(rd, uSun), pr = .0597 * (1. + mu * mu), g = .76, pm = .1194 * (1. - g * g) * (1. + mu * mu) / ((2. + g * g) * pow(1. + g * g - 2. * g * mu, 1.5));
  vec3 L = vec3(0), od = vec3(0); float dt = (t1 - t0) / float(N);
  for (int i = 0; i < N; i++) { vec3 p = ro + rd * (t0 + (float(i) + .5) * dt); float h = max(0., length(p) - R), dr = exp(-h / HR) * dt * uAir, dm = exp(-h / HM) * dt * uAir; vec3 e = BR * dr + BM * 1.1 * dm; vec3 tr = exp(-(od + e * .5)); od += e; L += tr * sunTrans(p) * (BR * dr * pr + BM * dm * pm); }
  T = exp(-od); return L * 6.6;
}
bool shell(vec3 ro, vec3 rd, float r, out vec2 t) { float b = dot(ro, rd), c = dot(ro, ro) - r * r, d = b * b - c; if (d < 0.) return false; d = sqrt(d); t = vec2(-b - d, -b + d); return t.y > 0.; }
vec3 tone(vec3 c) { c *= .82; c = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14); return pow(clamp(c, 0., 1.), vec3(1. / 2.2)); }
`;

// ---- planet-wide relief map: simulation cells + fine structure carried by the crust -----------------
export const BASE_FS = COMMON + /* glsl */`
in vec2 vUv; out vec4 o; uniform int uFace; uniform samplerCube uA, uB, uC, uFrame; uniform mat3 uInv[64]; uniform sampler2D uDetail; uniform float uHasDetail, uSea, uN;
vec3 faceDir(int f, vec2 a) { vec2 t = tan(a * PI / 4.); return normalize(f == 0 ? vec3(1, -t.y, -t.x) : f == 1 ? vec3(-1, -t.y, t.x) : f == 2 ? vec3(t.x, 1, t.y) : f == 3 ? vec3(t.x, -1, -t.y) : f == 4 ? vec3(t.x, -t.y, 1) : vec3(-t.x, -t.y, -1)); }
vec4 cubic(samplerCube s, vec2 a) { // B-spline from four bilinear taps
  float N = 256.; vec2 p = (a * .5 + .5) * N - .5, i = floor(p), f = p - i, f2 = f * f, f3 = f2 * f; vec2 w0 = (1. - f) * (1. - f) * (1. - f) / 6., w1 = (3. * f3 - 6. * f2 + 4.) / 6., w3 = f3 / 6., w2 = 1. - w0 - w1 - w3, g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = ((i - .5 + w1 / g0) / N) * 2. - 1., h1 = ((i + 1.5 + w3 / g1) / N) * 2. - 1.;
  #define TX(u, v) textureLod(s, warp(faceDir(uFace, vec2(u, v))), 0.)
  return g0.y * (g0.x * TX(h0.x, h0.y) + g1.x * TX(h1.x, h0.y)) + g1.y * (g0.x * TX(h0.x, h1.y) + g1.x * TX(h1.x, h1.y));
}
float relief(vec3 l, vec3 fold, float h, float rough, float fresh, float age, float cont) {
  float hi = uHasDetail * fresh, d = 0.; if (hi > .01) { vec2 uv = vec2(atan(-l.z, l.x) / (2. * PI) + .5, .5 - asin(clamp(l.y, -1., 1.)) / PI); float e = (textureLod(uDetail, uv, 0.).r * 255. - 128.) / 127.; d = 4. * e * abs(e) * hi; }
  float a = h > 0. ? .05 + .12 * min(h, 1.) + .5 * rough : cont > .5 ? .05 : .16 * exp(-age / 60.) + .05; a *= 1. - .85 * hi;
  float fa = length(fold); vec3 p = l * 62.; // stretch the noise along strike where the crust was shortened
  if (fa > .05) { vec3 f = fold / fa; p += f * dot(f, p) * 2.2 * min(1., fa * 1.5) - (p - f * dot(f, p)) * .45 * min(1., fa * 1.5); }
  float n = 0., s = .55, w = 1.; for (int i = 0; i < 4; i++) { float v = noise(p); v = h > 0. ? 1. - 2.4 * abs(v) : v * 1.3; n += v * s * w; w = clamp(v * .6 + .5, 0., 1.); p = p * 2.07 + 3.7; s *= .55; }
  return d + a * n * (h > 0. ? smoothstep(0., .25, h) * .85 + .15 : 1.);
}
void main() {
  vec2 a = vUv * 2. - 1.; vec3 q = faceDir(uFace, a); vec4 A = cubic(uA, a), B = textureLod(uB, warp(q), 0.), C = textureLod(uC, warp(q), 0.);
  float e = 1. / 128.; vec2 g = vec2(textureLod(uA, warp(faceDir(uFace, a + vec2(e, 0))), 0.).x - textureLod(uA, warp(faceDir(uFace, a - vec2(e, 0))), 0.).x, textureLod(uA, warp(faceDir(uFace, a + vec2(0, e))), 0.).x - textureLod(uA, warp(faceDir(uFace, a - vec2(0, e))), 0.).x);
  float h = A.x - uSea, rough = min(1.5, length(g)), z = 0., tw = 0.;
  // fine structure is anchored to each frame's own coordinates; blend where frames meet
  vec2 p = (a * .5 + .5) * 256. - .5, i = floor(p), f = p - i; int seen[4]; float wt[4]; int n = 0;
  for (int k = 0; k < 4; k++) { vec2 c = i + vec2(k & 1, k >> 1); int id = int(textureLod(uFrame, warp(faceDir(uFace, (c + .5) / 128. - 1.)), 0.).r * 255. + .5); float w = ((k & 1) == 1 ? f.x : 1. - f.x) * ((k >> 1) == 1 ? f.y : 1. - f.y); int m = -1; for (int j = 0; j < n; j++) if (seen[j] == id) m = j; if (m >= 0) wt[m] += w; else { seen[n] = id; wt[n++] = w; } }
  for (int k = 0; k < n; k++) if (wt[k] > .02 && seen[k] < 64) { vec3 l = q * uInv[seen[k]]; z += wt[k] * relief(l, B.xyz, h, rough, C.w, C.x, C.z); tw += wt[k]; }
  o = vec4(A.x + z / max(tw, .01), A.w, 0., 1.);
}`;
export const GRAD_FS = COMMON + /* glsl */`
in vec2 vUv; out vec4 o; uniform int uFace; uniform samplerCube uH; uniform float uN;
vec3 faceDir(int f, vec2 a) { vec2 t = tan(a * PI / 4.); return normalize(f == 0 ? vec3(1, -t.y, -t.x) : f == 1 ? vec3(-1, -t.y, t.x) : f == 2 ? vec3(t.x, 1, t.y) : f == 3 ? vec3(t.x, -1, -t.y) : f == 4 ? vec3(t.x, -t.y, 1) : vec3(-t.x, -t.y, -1)); }
void main() { vec2 a = vUv * 2. - 1.; float e = 2. / uN; vec3 q = faceDir(uFace, a), x1 = faceDir(uFace, a + vec2(e, 0)), x0 = faceDir(uFace, a - vec2(e, 0)), y1 = faceDir(uFace, a + vec2(0, e)), y0 = faceDir(uFace, a - vec2(0, e));
  float h = textureLod(uH, warp(q), 0.).x, dx = textureLod(uH, warp(x1), 0.).x - textureLod(uH, warp(x0), 0.).x, dy = textureLod(uH, warp(y1), 0.).x - textureLod(uH, warp(y0), 0.).x;
  vec3 X = (x1 - x0) * R, Y = (y1 - y0) * R; float xx = dot(X, X), yy = dot(Y, Y), xy = dot(X, Y), D = xx * yy - xy * xy; o = vec4(h, (X * (dx * yy - dy * xy) + Y * (dy * xx - dx * xy)) / D); }`;

export const QUAD_VS = `precision highp float; in vec3 position; out vec2 vUv; void main() { vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }`;

// per-window normals, ambient occlusion and ray-marched sun shadows
export const NORMAL_FS = COMMON + /* glsl */`
in vec2 vUv; out vec4 o; uniform sampler2DArray uHgt; uniform int uLayer; uniform float uN, uDx, uSea, uEx; uniform vec3 uL;
float H(ivec2 p) { vec2 v = texelFetch(uHgt, ivec3(clamp(p, ivec2(0), ivec2(int(uN) - 1)), uLayer), 0).xy; return max(v.x, v.y); }
float Hb(vec2 p) { p = clamp(p, vec2(0), vec2(uN - 1.01)); ivec2 i = ivec2(p); vec2 f = p - vec2(i); return mix(mix(H(i), H(i + ivec2(1, 0)), f.x), mix(H(i + ivec2(0, 1)), H(i + ivec2(1)), f.x), f.y); }
void main() { ivec2 p = ivec2(gl_FragCoord.xy); float h = max(uSea - .3, H(p)); vec2 g = vec2(H(p + ivec2(1, 0)) - H(p - ivec2(1, 0)), H(p + ivec2(0, 1)) - H(p - ivec2(0, 1))) / (2. * uDx);
  float ao = 0.; for (int i = 0; i < 12; i++) { float a = float(i) * 2.399963, r = 1.5 + float(i) * 1.6; ao += max(0., (Hb(vec2(p) + r * vec2(cos(a), sin(a))) - h) * uEx / (r * uDx) - .04); } ao = 1. / (1. + ao * .16);
  float sh = 1.; vec2 d = uL.xy; float dl = length(d); if (uL.z > 0. && dl > .01) { float tz = uL.z / dl; d /= dl; float t = 1.5; for (int i = 0; i < 44; i++) { vec2 s = vec2(p) + d * t; if (s.x < 0. || s.y < 0. || s.x > uN || s.y > uN) break; float k = (h * uEx + tz * t * uDx - Hb(s) * uEx) / (t * uDx); sh = min(sh, clamp(k * 9. + .5, 0., 1.)); if (sh <= 0.) break; t += 1. + t * .07; } }
  o = vec4(g, ao, sh); }`;

export const CLOUD_FS = COMMON + /* glsl */`
in vec2 vUv; out vec4 o; uniform int uFace;
void main() { vec2 t = vUv * 2. - 1.; vec3 q = normalize(uFace == 0 ? vec3(1, -t.y, -t.x) : uFace == 1 ? vec3(-1, -t.y, t.x) : uFace == 2 ? vec3(t.x, 1, t.y) : uFace == 3 ? vec3(t.x, -1, -t.y) : uFace == 4 ? vec3(t.x, -t.y, 1) : vec3(-t.x, -t.y, -1));
  vec3 p = q * vec3(2.6, 3.4, 2.6), w = vec3(fbm(p + 3.1, 4), fbm(p + 17.7, 4), fbm(p + 41.3, 4)); p += w * 2.6; float a = fbm(p * 1.6, 7) + .5, b = fbm(p * 5. + w * 3., 6) + .5, c = fbm(q * 34. + w * 7., 5) + .5; o = vec4(a, b, c, 1.); }`;

// ---- terrain ------------------------------------------------------------------------------------
export const TERRAIN_VS = COMMON + WINDOWS + /* glsl */`
in vec3 position; in vec4 iNode; in vec4 iRel; uniform mat4 projectionMatrix, viewMatrix; uniform float uEx, uDry; out vec3 vDir, vRel; out float vH;
void axes(int f, out vec3 F, out vec3 S, out vec3 T) { if (f == 0) { F = vec3(1,0,0); S = vec3(0,0,-1); T = vec3(0,-1,0); } else if (f == 1) { F = vec3(-1,0,0); S = vec3(0,0,1); T = vec3(0,-1,0); } else if (f == 2) { F = vec3(0,1,0); S = vec3(1,0,0); T = vec3(0,0,1); } else if (f == 3) { F = vec3(0,-1,0); S = vec3(1,0,0); T = vec3(0,0,-1); } else if (f == 4) { F = vec3(0,0,1); S = vec3(1,0,0); T = vec3(0,-1,0); } else { F = vec3(0,0,-1); S = vec3(-1,0,0); T = vec3(0,-1,0); } }
void main() {
  vec3 F, S, T; axes(int(iNode.x), F, S, T); vec2 a0 = iNode.yz * PI / 4., d = position.xy * iNode.w * PI / 4., t0 = tan(a0), dt = sin(d) / (cos(a0 + d) * cos(a0));
  // offset from the node centre evaluated without cancellation, so metres survive float32
  vec3 c = F + t0.x * S + t0.y * T; float l = length(c); vec3 a = c / l, dl = (dt.x * S + dt.y * T) / l; float m = 2. * dot(a, dl) + dot(dl, dl), len = sqrt(1. + m); vec3 off = (dl - a * (m / (1. + len))) / len, q = a + off;
  float px = iNode.w * 5004. / 32., h; vec2 hw = vec2(textureLod(uBase, warp(adv(q)), max(0., log2(px / uBaseCell))).x, -99.); vec2 uv;
  for (int k = 0; k < 6; k++) { float w = winWeight(q, k, uv); if (w > 0.) { vec2 s = bilH(uv, uWinP[k].z, k); hw.x = mix(hw.x, max(s.x, s.y), w); } }
  h = uDry > .5 ? hw.x : max(hw.x, uSea); vH = hw.x; vDir = q; vec3 p = iRel.xyz + R * off + q * (h * uEx - position.z * iRel.w); vRel = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;

export const TERRAIN_FS = COMMON + WINDOWS + ATMOS + /* glsl */`
in vec3 vDir, vRel; in float vH; out vec4 o;
uniform samplerCube uA, uB, uC, uPlate, uCloud; uniform vec3 uCam; uniform float uEx, uDry, uTime, uCloudK, uAlt, uHi, uPlateTint, uPx, uGrid; uniform int uMode; uniform vec3 uPal[64];
vec3 hsv(float h, float s, float v) { return v * mix(vec3(1), clamp(abs(fract(h + vec3(0, 2./3., 1./3.)) * 6. - 3.) - 1., 0., 1.), s); }
vec2 n2(vec2 p) { vec2 i = floor(p), f = p - i, u = f * f * (3. - 2. * f); ivec2 k = ivec2(i); 
  #define H2(a) (float(hash(uvec3(ivec3(k + a, 7) + 40000)) & 65535u) / 65535.)
  float A = H2(ivec2(0)), B = H2(ivec2(1,0)), C = H2(ivec2(0,1)), D = H2(ivec2(1)); return vec2(mix(mix(A, B, u.x), mix(C, D, u.x), u.y), 0.); }
vec3 ramp5(float t, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e) { t = clamp(t, 0., 1.) * 4.; return t < 1. ? mix(a, b, t) : t < 2. ? mix(b, c, t - 1.) : t < 3. ? mix(c, d, t - 2.) : mix(d, e, t - 3.); }
void main() {
  vec3 up = normalize(vDir), q = adv(up), rd = normalize(vRel); float dist = length(vRel), px0 = dist * uPx;
  vec4 base = textureLod(uBase, warp(q), max(0., log2(px0 / uBaseCell))); float z = base.x, ao = 1., sh = 1., river = 0., flow = 0., alluv = 0., strata = 0., fine = 0., water = -99.; vec3 G = base.yzw; vec4 A = texture(uA, warp(q)); vec2 pk = vec2(0); vec3 ex = vec3(1,0,0), ey = vec3(0,1,0);
  float glake = A.w > .16 && z > uSea ? 1. : 0.; 
  for (int k = 0; k < 6; k++) { vec2 uv; float w = winWeight(up, k, uv); if (w <= 0.) continue; float lod = max(0., log2(px0 * uWinP[k].z / (2. * uWinP[k].x)));
    vec4 n = textureLod(uNrm, vec3(uv, k), lod), x = textureLod(uAux, vec3(uv, k), lod); vec2 hh = bilH(uv, uWinP[k].z, k); vec3 e1 = uWin[k][0], e2 = uWin[k][1];
    z = mix(z, hh.x, w); water = w > .5 ? hh.y : water; G = mix(G, e1 * n.x + e2 * n.y, w); ao = mix(ao, n.z, w); sh = mix(sh, n.w, w); float wide = min(2.3, px0 * uWinP[k].z / (2. * uWinP[k].x) * 1.5 * smoothstep(.22, .75, x.y)); river = mix(river, clamp(.5 + wide - (x.x * 255. - 128.) / 48., 0., 1.), w); flow = mix(flow, x.y, w); alluv = mix(alluv, x.z, w); strata = mix(strata, x.w * 2. - 1., w); fine = max(fine, w * float(k / 2 + 1)); glake *= 1. - w; pk = (uv - .5) * 2. * uWinP[k].x; ex = e1; ey = e2; }
  G -= up * dot(G, up); float h = z - uSea, slope = length(G); float px = px0;
  float T = A.y - 6.5 * max(h, 0.), P = max(A.z, 0.), lat = abs(up.y);
  bool sea = h < 0. && uDry < .5, lake = !sea && ((water > z + .0003) || glake > .5); if (uDry > .5) { lake = false; }
  // --- ground cover -------------------------------------------------------------------------------
  float jn = fbm(q * 420., 3) * .6 + (px < 3. ? fbm(q * 3100., 4) * .55 : 0.) + (px < .25 ? noise(q * 21000.) * .22 * smoothstep(.25, .06, px) : 0.), pet = .0589 * clamp(T + 1., 1.5, 30.), arid = P / pet * (1. + jn * .7), tj = T + jn * 5.;
  arid += flow * flow * 1.3 * smoothstep(1.3, .1, arid) * step(.01, fine) + alluv * .05; // green river corridors through dry country
  vec3 sand = mix(vec3(.50, .36, .21), vec3(.43, .27, .16), smoothstep(-.25, .35, jn + strata * .4)), stone = mix(vec3(.24, .205, .17), vec3(.33, .285, .235), .5 + .5 * strata + jn * .3), steppe = vec3(.29, .245, .125), grass = vec3(.135, .165, .055);
  vec3 forest = mix(vec3(.052, .078, .036), mix(vec3(.052, .088, .026), vec3(.027, .053, .018), smoothstep(16., 24., T)), smoothstep(3., 12., T)), tundra = vec3(.20, .175, .11);
  vec3 col = mix(sand, steppe, smoothstep(.09, .27, arid)); col = mix(col, grass, smoothstep(.20, .50, arid)); float wood = smoothstep(.48, .88, arid) * smoothstep(-9., -4., tj); col = mix(col, forest, wood); col = mix(col, tundra, smoothstep(-3.5, -9., tj) * (1. - .4 * wood));
  col *= 1. + jn * .35; float sl = slope * (fine > 2.5 ? 1. : fine > 1.5 ? 1.25 : fine > .5 ? 2.2 : 3.4), bare = smoothstep(.42, .78, sl + jn * .16 + .22 * smoothstep(1.6, 3.6, h)); bare = max(bare, smoothstep(-8., -12., tj) * .7); 
  float vol = texture(uB, warp(q)).w; stone = mix(stone, vec3(.075, .068, .066), smoothstep(.25, .8, vol) * .85); col = mix(col, stone, bare); col = mix(col, vec3(.20, .165, .11), alluv * .25 * (1. - wood)); 
  if (h < .035 && h > 0. && fine > .5) col = mix(col, vec3(.62, .54, .38), smoothstep(fine > 2.5 ? .0035 : .02, .0, h) * smoothstep(.16, .03, slope));
  // close-up: tree canopy, tussocks, scree
  vec3 N = normalize(up - G * uEx); vec2 mn = vec2(0); float micro = 0.;
  if (px < .12 && fine > 1.5) { vec2 p = pk * 1000.; float f = smoothstep(.12, .03, px); for (int i = 0; i < 6; i++) { float lam = i == 0 ? 310. : i == 1 ? 127. : i == 2 ? 49. : i == 3 ? 19. : i == 4 ? 8. : 3.2, k = smoothstep(lam * .5, lam * .16, px * 1000.); if (k <= 0.) continue; float e = .12; vec2 s = p / lam + float(i) * 37.; float c = n2(s).x, dx = n2(s + vec2(e, 0)).x - c, dy = n2(s + vec2(0, e)).x - c; float a = (i < 2 ? .15 : i < 4 ? .22 : .30) * k; mn += vec2(dx, dy) / e * a; micro += (c - .5) * k * .42; } mn *= f * mix(.4, 1.2, max(wood * (1. - bare), bare)) * (1. - river) * (1. - .7 * alluv); N = normalize(N - ex * mn.x - ey * mn.y); col *= 1. + micro * mix(.5, 1.15, wood) * f; }
  float dune = smoothstep(.24, .12, arid) * smoothstep(.12, .03, slope) * smoothstep(.05, .4, noise(q * 260.) + .25) * step(1.5, fine) * smoothstep(.35, .08, px); // sand seas on flat desert floors
  if (dune > .01) { vec2 p = pk * vec2(1.5, .32) + vec2(noise(q * 9000.), noise(q * 7000.)) * 1.3, e = vec2(.06, 0.); float a = abs(n2(p).x - .5), g = (abs(n2(p + e.xy).x - .5) - a) / e.x; float b = abs(n2(p * 3.1 + 9.).x - .5), g2 = (abs(n2(p * 3.1 + 9. + e.xy).x - .5) - b) / e.x; N = normalize(N + ex * (g * .5 + g2 * .28 * smoothstep(.12, .03, px)) * dune); col = mix(col, vec3(.60, .42, .24), dune * .6) * (1. + dune * (.18 - a * .9)); }
  // snow, ice sheets, frozen sea
  float snow = smoothstep(-8., -12.5, T + jn * 4. + slope * 4. * step(.5, fine) - 2. * smoothstep(.3, 1.5, P)) * smoothstep(1.35, .75, sl * .75) * smoothstep(.03, .14, P); snow = max(snow, smoothstep(-14., -18., T)); col = mix(col, vec3(.80, .85, .90), snow);
  float rough = 1.; vec3 F0 = vec3(0); float spec = 0.;
  if (!sea && !lake && uMode == 0) { float rv = river * (1. - smoothstep(-13., -17., T)); if (rv > 0.) { vec3 wc = mix(vec3(.035, .10, .135), vec3(.11, .12, .09), clamp(alluv * .5 + .15 * jn, 0., 1.)); col = mix(col, wc, rv * .92); N = normalize(mix(N, up, rv)); spec = rv; } }
  if (sea || lake) {
    float dep = sea ? -h : max(.001, glake > .5 ? A.w : water - z); vec3 shallow = mix(vec3(.05, .20, .21), vec3(.09, .30, .27), smoothstep(14., 26., A.y)), deep = mix(vec3(.004, .017, .042), vec3(.008, .025, .036), smoothstep(12., 0., A.y));
    vec3 bed = mix(vec3(.42, .37, .26), vec3(.16, .16, .13), smoothstep(.0, .03, dep)); vec3 w = deep + shallow * exp(-dep * 22.) * .75 + vec3(.0, .012, .02) * exp(-dep * 1.1); w = mix(w, bed * exp(-dep * vec3(420., 150., 110.)), exp(-dep * 130.)); if (lake) w = mix(w, vec3(.02, .05, .055), .4);
    float ice = smoothstep(-5.5, -8.5, A.y + jn * 5.); N = up; if (px < .4) { vec2 p = (fine > .5 ? pk : q.xz * R) * 1000.; float a = uTime * .6, e = .2; vec2 g = vec2(0); for (int i = 0; i < 3; i++) { float lam = i == 0 ? 210. : i == 1 ? 64. : 17., k = smoothstep(lam * .5, lam * .1, px * 1000.); if (k <= 0.) continue; vec2 s = p / lam + vec2(a, a * .7) * (i == 1 ? -1. : 1.) * (40. / lam + .3); float c = n2(s).x; g += vec2(n2(s + vec2(e, 0)).x - c, n2(s + vec2(0, e)).x - c) / e * k * .07; } N = normalize(up - ex * g.x - ey * g.y); }
    if (sea && fine > 1.5) { float foam = smoothstep(.0035, .0, dep) * (.5 + .5 * sin(dep * 9000. - uTime * 1.3 + jn * 9.)); w = mix(w, vec3(.75), foam * .55); }
    col = mix(w, vec3(.62, .70, .76), ice); spec = 1. - ice; ao = 1.; if (sea) sh = mix(sh, 1., .5);
  } else if (h < 0. && uDry > .5) { vec4 C = texture(uC, warp(q)); vec3 mud = mix(vec3(.10, .092, .088), vec3(.30, .26, .20), smoothstep(5., 110., C.x)); mud = mix(mud, vec3(.34, .30, .22), smoothstep(-3., -.2, h)); col = mud * (1. + jn * .3); }
  // --- scientific views ------------------------------------------------------------------------------
  if (uMode > 0) { vec4 C = texture(uC, warp(q)); spec = 0.; float id = floor(texture(uPlate, warp(q)).r * 255. + .5);
    if (uMode == 1) { col = pow(uPal[int(id) & 63], vec3(2.2)) * (h > 0. ? .85 : .42); }
    else if (uMode == 2) col = h < 0. ? ramp5(1. + h / 6.5, vec3(.02,.03,.10), vec3(.03,.08,.24), vec3(.05,.19,.42), vec3(.13,.40,.60), vec3(.45,.72,.76)) : ramp5(sqrt(h / 6.5), vec3(.10,.26,.12), vec3(.32,.42,.16), vec3(.55,.40,.18), vec3(.40,.22,.13), vec3(.92));
    else if (uMode == 3) col = C.z > .5 ? vec3(.17) : ramp5(C.x / 180., vec3(.72,.06,.05), vec3(.86,.42,.06), vec3(.80,.74,.22), vec3(.10,.48,.44), vec3(.06,.10,.42));
    else if (uMode == 4) col = ramp5(C.y / 70., vec3(.03,.03,.12), vec3(.12,.10,.42), vec3(.52,.12,.36), vec3(.88,.38,.12), vec3(.98,.88,.45));
    else if (uMode == 5) col = ramp5((T + 35.) / 65., vec3(.34,.18,.52), vec3(.10,.28,.62), vec3(.55,.72,.66), vec3(.90,.62,.18), vec3(.66,.08,.06));
    else if (uMode == 6) { col = ramp5(sqrt(P / 3.6), vec3(.55,.38,.18), vec3(.72,.62,.34), vec3(.36,.58,.32), vec3(.06,.42,.52), vec3(.05,.10,.48)); if (h < 0.) col = mix(col, vec3(.05), .55); }
    if (h > 0. && river > 0.) col = mix(col, vec3(.05,.16,.4), river * .8); if (h < 0.) N = normalize(up - G * uEx * .7); }
  // --- light -------------------------------------------------------------------------------------------
  vec3 pos = up * (R + max(h, 0.) + .001), sun = sunTrans(pos); float nl = dot(N, uSun), day = smoothstep(-.12, .15, dot(up, uSun)), lit = max(nl, 0.) * mix(1., sh, .92);
  float cl = 0.; if (uCloudK > 0.) { float t = uTime * .0012; vec3 q1 = vec3(up.x * cos(t) - up.z * sin(t), up.y, up.x * sin(t) + up.z * cos(t)); vec4 c = texture(uCloud, q1); float cov = clamp(.34 + .16 * smoothstep(.15, 1.6, P) + .10 * smoothstep(.55, .9, lat) - .12 * smoothstep(.8, .1, P), 0., .7), d = c.r * .62 + c.g * .30 + c.b * .16; cl = smoothstep(1. - cov, 1.30 - cov * .72, d + .06) * uCloudK; }
  vec3 amb = vec3(.16, .23, .36) * day * ao * (.6 + .4 * dot(N, up)) * 1.05 + vec3(.0022, .003, .005); vec3 bounce = sun * .06 * max(0., dot(up, uSun)) * ao;
  vec3 c = col * (sun * lit * 2.1 * (1. - cl * .6) + amb * .7 + bounce);
  if (spec > 0.) { vec3 V = -rd, H = normalize(V + uSun); float nh = max(dot(N, H), 0.), a2 = px > .4 ? .035 : .010, dn = nh * nh * (a2 - 1.) + 1., D = a2 / (PI * dn * dn), fr = .02 + .98 * pow(1. - max(dot(N, V), 0.), 5.); c += spec * (sun * min(D, 40.) * .22 * (.02 + .5 * pow(1. - max(dot(V, H), 0.), 5.)) * max(nl, 0.) * sh * (1. - cl) * 2.2 + fr * vec3(.20, .32, .52) * day * .55); }
  c = mix(c, vec3(.86, .89, .93) * (sun * max(0., dot(up, uSun) * .85 + .15) * 1.25 + vec3(.07, .10, .16) * day), cl * .93);
  if (uPlateTint > 0.) { float id = floor(texture(uPlate, warp(q)).r * 255. + .5); if (abs(id - uHi) < .5) c = c * (1. + .55 * uPlateTint) + vec3(.05, .035, .01) * uPlateTint * day; }
  // --- air between here and the camera --------------------------------------------------------------------
  vec3 ro = uCam; float camR = length(ro); vec3 tgt = up * (R + max(h, 0.)); vec3 rd2 = tgt - ro; float t1 = length(rd2); rd2 /= t1; vec2 tt; float t0 = 0.; if (camR > R + AT && shell(ro, rd2, R + AT, tt)) t0 = max(0., tt.x); vec3 Tr, S = scatter(ro, rd2, min(t0, t1 - .001), t1, uAlt > 60. ? 6 : 9, Tr); if (uMode > 0) { S *= .45; Tr = mix(Tr, vec3(1), .5); }
  c = c * Tr + S; o = vec4(tone(c), 1.);
}`;

export const SKY_FS = COMMON + ATMOS + /* glsl */`
in vec2 vUv; out vec4 o; uniform mat3 uView; uniform vec2 uTan; uniform vec3 uCam;
void main() { vec3 rd = normalize(uView * vec3((vUv * 2. - 1.) * uTan, -1.)); vec2 t; vec3 c = vec3(0), T = vec3(1);
  if (shell(uCam, rd, R + AT, t)) { float a = max(0., t.x), b = t.y; vec2 g; if (shell(uCam, rd, R - 4., g) && g.x > 0.) b = min(b, g.x); c = scatter(uCam, rd, a, b, 14, T); }
  vec3 s = rd * 210., i = floor(s); uint h = hash(uvec3(ivec3(i) + 40000)); if ((h & 255u) < 5u) { vec3 f = s - i - .5 - (vec3(float((h >> 8) & 255u), float((h >> 16) & 255u), float((h >> 24) & 255u)) / 255. - .5) * .6; float b = exp(-dot(f, f) * 90.) * (float((h >> 12) & 63u) / 63.); c += T * T * b * mix(vec3(.7, .8, 1.), vec3(1., .85, .7), float((h >> 20) & 15u) / 15.) * 1.3; }
  float mu = dot(rd, uSun); c += T * (smoothstep(.99994, .99997, mu) * 60. + pow(max(mu, 0.), 900.) * .5) * vec3(1., .93, .82); o = vec4(tone(c), 1.); }`;


// screen-space ribbons for plate boundaries, trench teeth and trunk rivers
export const LINE_VS = COMMON + /* glsl */`
in vec2 position; in vec3 iA, iB, iW; in vec4 iC; in vec3 iS; uniform samplerCube uBase; uniform mat4 projectionMatrix, viewMatrix; uniform vec3 uCam; uniform vec2 uView; uniform float uEx, uSea, uDelta, uScale, uAlpha, uLift; uniform mat3 uW0; uniform vec4 uW0P; out vec4 vC; out float vY;
vec4 proj(vec3 q0) { vec3 q = normalize(q0 + cross(iW, q0) * uDelta); float h = max(textureLod(uBase, warp(normalize(q0)), 0.).x, uSea); return projectionMatrix * viewMatrix * vec4((q * (R + h * uEx + uLift) - uCam) * .996, 1.); }
void main() { vec4 a = proj(iA), b = proj(iB); vC = vec4(iC.rgb, iC.a * uAlpha); vY = position.y;
  if (uW0P.y > 0.) { vec3 e = normalize(iA) * uW0; if (e.z > .5) { vec2 p = abs(e.xy / e.z * R / uW0P.x); vC.a *= 1. - uW0P.y * smoothstep(1., .8, max(p.x, p.y)); } }
  if (a.w <= 0. || b.w <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vec2 A = a.xy / a.w * uView, B = b.xy / b.w * uView, d = B - A; float l = length(d); d = l > 1e-4 ? d / l : vec2(1, 0); vec2 n = vec2(-d.y, d.x); if (iS.z > 0.) B = A + d * iS.z * uScale; float w = mix(iS.x, iS.y, position.x) * uScale;
  vec2 P = mix(A, B, position.x) + n * position.y * w * .5 + (iS.z > 0. ? vec2(0) : d * (position.x - .5) * w * .4); vec4 c = position.x < .5 ? a : b; gl_Position = vec4(P / uView, c.z / c.w, 1.); }`;
export const LINE_FS = /* glsl */`precision highp float; in vec4 vC; in float vY; out vec4 o; void main() { float a = vC.a * smoothstep(1., .55, abs(vY)); o = vec4(vC.rgb * a, a); }`;
