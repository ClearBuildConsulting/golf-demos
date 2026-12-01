import * as THREE from 'three';
import { NOISE, SHARED, SURFACE, LOGDEPTH_V, LOGDEPTH_F, OUTPUT } from './glsl.js';

const half = (a) => { const o = new Uint16Array(a.length); for (let i = 0; i < a.length; i++) o[i] = THREE.DataUtils.toHalfFloat(a[i]); return o; };

function heightTexture(arr, n) {
  const t = new THREE.DataTexture(half(arr), n, n, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true;
  return t;
}

/** Decode the survey grids into arrays, textures and a ground query. Row 0 is the southern edge. */
export function buildCore(meta, bufs) {
  const n = meta.core.n, size = meta.core.size;
  const dec = (buf, scale) => { const u = new Uint16Array(buf), f = new Float32Array(u.length); for (let i = 0; i < u.length; i++) f[i] = u[i] * scale + meta.zmin; return f; };
  const h = dec(bufs.dtm, meta.core.scale), cast = dec(bufs.cast, meta.core.scale);
  const vegU8 = new Uint8Array(bufs.veg);
  // normals: world x = east, world z = -north
  const normalsOf = (src) => {
    const at = (i, j) => src[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
    const nrm = new Uint8Array(n * n * 4);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const dx = (at(i + 1, j) - at(i - 1, j)) * 0.5, dn = (at(i, j + 1) - at(i, j - 1)) * 0.5;
      const l = Math.hypot(dx, 1, dn), k = (j * n + i) * 4;
      nrm[k] = (-dx / l * 0.5 + 0.5) * 255; nrm[k + 1] = (1 / l * 0.5 + 0.5) * 255; nrm[k + 2] = (dn / l * 0.5 + 0.5) * 255; nrm[k + 3] = 255;
    }
    const t = new THREE.DataTexture(nrm, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
    return t;
  };
  const normalTex = normalsOf(h);
  // a gently smoothed copy for mown turf, where survey noise would otherwise read as lumps under a low sun
  const blur = (src) => {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length), R = 2, W = 2 * R + 1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { let s = 0; for (let a = -R; a <= R; a++) s += src[j * n + Math.min(n - 1, Math.max(0, i + a))]; tmp[j * n + i] = s / W; }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { let s = 0; for (let a = -R; a <= R; a++) s += tmp[Math.min(n - 1, Math.max(0, j + a)) * n + i]; out[j * n + i] = s / W; }
    return out;
  };
  const normalSmoothTex = normalsOf(blur(blur(h)));
  const vegTex = new THREE.DataTexture(vegU8, n, n, THREE.RedFormat, THREE.UnsignedByteType);
  vegTex.magFilter = vegTex.minFilter = THREE.LinearFilter; vegTex.needsUpdate = true;

  const bil = (arr, x, z) => {
    const fi = Math.min(n - 1.001, Math.max(0, x + size / 2 - 0.5)), fj = Math.min(n - 1.001, Math.max(0, -z + size / 2 - 0.5));
    const i = Math.floor(fi), j = Math.floor(fj), a = fi - i, b = fj - j;
    return (arr[j * n + i] * (1 - a) + arr[j * n + i + 1] * a) * (1 - b) + (arr[(j + 1) * n + i] * (1 - a) + arr[(j + 1) * n + i + 1] * a) * b;
  };
  return {
    n, size, h, cast, vegU8, normalTex, normalSmoothTex, vegTex,
    heightTex: heightTexture(h, n), casterTex: heightTexture(cast, n),
    groundAt: (x, z) => bil(h, x, z),
    vegAt: (x, z) => { const i = Math.round(x + size / 2 - 0.5), j = Math.round(-z + size / 2 - 0.5); return i < 0 || j < 0 || i >= n || j >= n ? 0 : vegU8[j * n + i] / 20; },
    inside: (x, z, m = 0) => Math.abs(x) < size / 2 - m && Math.abs(z) < size / 2 - m,
  };
}

function gridGeometry(n, spacing, heightFn, i0, i1, j0, j1, withNormals) {
  const w = i1 - i0 + 1, d = j1 - j0 + 1, x0 = -(n * spacing) / 2 + spacing / 2;
  const pos = new Float32Array(w * d * 3), nor = withNormals ? new Float32Array(w * d * 3) : null;
  for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) {
    const gi = i0 + i, gj = j0 + j, k = (j * w + i) * 3, x = x0 + gi * spacing, z = -(x0 + gj * spacing);
    pos[k] = x; pos[k + 1] = heightFn(gi, gj, x, z); pos[k + 2] = z;
    if (nor) {
      const dx = (heightFn(gi + 1, gj, x + spacing, z, true) - heightFn(gi - 1, gj, x - spacing, z, true)) / (2 * spacing);
      const dn = (heightFn(gi, gj + 1, x, z - spacing, true) - heightFn(gi, gj - 1, x, z + spacing, true)) / (2 * spacing);
      const l = Math.hypot(dx, 1, dn); nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = dn / l;
    }
  }
  const idx = new Uint32Array((w - 1) * (d - 1) * 6); let q = 0;
  for (let j = 0; j < d - 1; j++) for (let i = 0; i < w - 1; i++) {
    const a = j * w + i, b = a + 1, c = a + w, e = c + 1;
    idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = e; idx[q++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (nor) g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}

const VERT = /* glsl */ `
${LOGDEPTH_V.pars}
varying vec3 vWorld; varying vec3 vN;
void main(){
  vWorld = position; vN = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  ${LOGDEPTH_V.main}
}`;

const CORE_FRAG = /* glsl */ `
${LOGDEPTH_F.pars}
${NOISE}${SHARED}${SURFACE}
uniform sampler2D uMaskA, uMaskB, uMaskC, uMaskD, uVegTex, uNormalTex, uNormalSmooth, uAoTex, uSunTex;
uniform sampler2D uMidA; uniform float uCoreSize, uContours, uMidSize; uniform vec2 uStripeDir; uniform vec2 uPlay[4];
varying vec3 vWorld;
float segDist(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0); return length(pa - ba * h); }
void main(){
  ${LOGDEPTH_F.main}
  vec2 uv = vec2(vWorld.x, -vWorld.z) / uCoreSize + 0.5;
  vec3 ma = texture2D(uMaskA, uv).rgb, mb = texture2D(uMaskB, uv).rgb, mc = texture2D(uMaskC, uv).rgb, md = texture2D(uMaskD, uv).rgb;
  float veg = texture2D(uVegTex, uv).r * 12.75;
  vec3 N = normalize(texture2D(uNormalTex, uv).xyz * 2.0 - 1.0);
  N = normalize(mix(N, texture2D(uNormalSmooth, uv).xyz * 2.0 - 1.0, max(max(ma.r, ma.g), mb.r) * 0.8));
  float slope = 1.0 - N.y;
  vec2 p = vWorld.xz;
  float dist = distance(vWorld, cameraPosition);
  float near = 1.0 - smoothstep(20.0, 120.0, dist);
  float fine = mix(0.5, vnoise(p * 7.0), near), mid = vnoise(p * 1.3), coarse = fbm3(p * 0.06);

  float dry; vec3 col = roughColour(p, slope, dry);
  col *= 0.8 + 0.4 * mid;
  col *= mix(1.0, 0.7 + 0.42 * fine, near);

  float semi = smoothstep(0.05, 0.45, mc.r) * (1.0 - ma.r);
  vec3 semiCol = mix(vec3(0.08, 0.15, 0.036), vec3(0.155, 0.18, 0.068), dry * 0.6) * (0.88 + 0.24 * mid);
  col = mix(col, semiCol, semi * 0.9);

  // mowing stripes: the nap leans away or toward you, so the contrast depends on where you stand
  vec3 V = normalize(cameraPosition - vWorld);
  vec2 along = vec2(uStripeDir.y, -uStripeDir.x);
  float nap = dot(V.xz, along);
  float stripe = smoothstep(-0.3, 0.3, sin(dot(p, uStripeDir) * 3.14159 / 6.0));
  vec3 fw = vec3(0.096, 0.184, 0.043) * (1.0 + (stripe * 2.0 - 1.0) * (0.05 + 0.16 * nap));
  fw *= 0.96 + 0.08 * vnoise(p * 2.7);
  fw *= mix(1.0, 0.88 + 0.24 * vnoise(p * 38.0), 1.0 - smoothstep(5.0, 28.0, dist));
  fw = mix(fw, vec3(0.19, 0.205, 0.08), smoothstep(0.42, 0.72, coarse + dry * 0.2) * 0.5);
  fw *= 0.93 + 0.14 * fine;
  col = mix(col, fw, ma.r);

  vec2 across = -along;
  float tband = smoothstep(-0.3, 0.3, sin(dot(p, across) * 3.14159 / 1.6));
  col = mix(col, mix(vec3(0.08, 0.17, 0.04), vec3(0.105, 0.205, 0.05), tband), mb.r);

  float collar = smoothstep(0.1, 0.55, mc.g) * (1.0 - ma.g) * (1.0 - ma.b);
  col = mix(col, vec3(0.088, 0.178, 0.041) * (0.95 + 0.1 * mid), collar);
  float ga = smoothstep(-0.3, 0.3, sin(dot(p, uStripeDir) * 3.14159 / 2.4));
  float gb = smoothstep(-0.3, 0.3, sin(dot(p, across) * 3.14159 / 2.4));
  vec3 greenCol = vec3(0.098, 0.21, 0.06) * (1.0 + (ga * 2.0 - 1.0) * (0.03 + 0.1 * nap) + (gb * 2.0 - 1.0) * (0.03 + 0.1 * dot(V.xz, uStripeDir)));
  greenCol *= mix(1.0, 0.93 + 0.14 * vnoise(p * 55.0), 1.0 - smoothstep(4.0, 22.0, dist));
  col = mix(col, greenCol, ma.g);

  col = mix(col, vec3(0.34, 0.295, 0.21) * (0.85 + 0.3 * mid), mb.g * 0.9);
  // a road inside the course boundary is a sandy maintenance track; outside it is weathered tarmac
  float onCourse = smoothstep(0.3, 0.7, texture2D(uMidA, vec2(vWorld.x, -vWorld.z) / uMidSize + 0.5).g);
  vec3 track = vec3(0.37, 0.325, 0.235) * (0.8 + 0.32 * mid) * (0.92 + 0.16 * fine);
  col = mix(col, mix(vec3(0.115, 0.115, 0.12) * (0.9 + 0.2 * fine), track, onCourse), mb.b * mix(1.0, 0.92, onCourse));
  col = mix(col, vec3(0.48, 0.415, 0.29) * (0.9 + 0.2 * mid), md.g);

  float mown = max(max(ma.r, ma.g), max(ma.b, mb.r));
  float vg = smoothstep(0.25, 0.9, veg) * (1.0 - mown) * (1.0 - mb.b);
  col = mix(col, vec3(0.028, 0.05, 0.018), vg * 0.85);

  float lip = clamp(mc.b * 2.4, 0.0, 1.0) * (1.0 - ma.b);
  col = mix(col, vec3(0.045, 0.075, 0.024), lip * 0.65);
  vec3 sand = vec3(0.585, 0.49, 0.325) * (0.9 + 0.12 * mid + 0.1 * (fine - 0.5));
  sand *= mix(0.84, 1.0, smoothstep(0.5, 0.95, mc.b));
  col = mix(col, sand, ma.b);
  col = mix(col, vec3(0.018, 0.03, 0.03), md.r);

  vec2 e = vec2(0.35, 0.0);
  float bx = vnoise((p + e.xy) * 1.3) - vnoise((p - e.xy) * 1.3);
  float bz = vnoise((p + e.yx) * 1.3) - vnoise((p - e.yx) * 1.3);
  float bump = mix(0.04, 0.6, (1.0 - max(mown, mb.b)) * (0.5 + 0.5 * near));
  vec3 Nd = normalize(N + vec3(-bx, 0.0, -bz) * bump + vec3(0.8, 0.0, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 9.0 + mid * 5.0) * 0.1 * ma.b * near);

  vec2 lm = texture2D(uSunTex, uv).rg; vec2 ao = texture2D(uAoTex, uv).rg;
  vec3 lit = shade(col, Nd, lm.r, mix(ao.r, 1.0, 0.15), vWorld);
  // grass sheen: silvery at grazing angles, with a soft glint toward the sun on mown turf
  float grassy = 1.0 - max(max(ma.b, mb.b), max(mb.g, max(md.g, md.r)));
  float rim = pow(1.0 - max(dot(N, V), 0.0), 5.0);
  lit += col * uSkyAmb * rim * 1.5 * grassy;
  float spec = pow(max(dot(Nd, normalize(V + uSunDir)), 0.0), 22.0) * lm.r;
  lit += uSunColor * spec * 0.05 * grassy * (0.35 + 0.65 * max(max(ma.r, ma.g), mb.r));

  if (uContours > 0.0){
    float dl = min(segDist(p, uPlay[0], uPlay[1]), min(segDist(p, uPlay[1], uPlay[2]), segDist(p, uPlay[2], uPlay[3])));
    float corridor = 1.0 - smoothstep(48.0, 72.0, dl);
    float f = vWorld.y / 0.25, w = fwidth(f);
    float minor = (1.0 - smoothstep(0.0, 1.2, abs(fract(f - 0.5) - 0.5) / max(w, 1e-4))) * (1.0 - smoothstep(0.35, 0.9, w));
    float F = vWorld.y, W = fwidth(F);
    float major = 1.0 - smoothstep(0.0, 1.6, abs(fract(F - 0.5) - 0.5) / max(W, 1e-4));
    float line = max(minor * 0.38, major * 0.8) * corridor * uContours;
    lit = mix(lit, (uSkyAmb + uSunColor) * 0.42, line);
  }
  gl_FragColor = vec4(applyFog(lit, vWorld), 1.0);
  ${OUTPUT}
}`;

const MID_FRAG = /* glsl */ `
${LOGDEPTH_F.pars}
${NOISE}${SHARED}${SURFACE}
uniform sampler2D uMidA, uMidB; uniform float uMidSize;
varying vec3 vWorld; varying vec3 vN;
void main(){
  ${LOGDEPTH_F.main}
  vec3 N = normalize(vN); float slope = 1.0 - N.y; vec2 p = vWorld.xz;
  vec2 uv = vec2(vWorld.x, -vWorld.z) / uMidSize + 0.5;
  vec3 a = texture2D(uMidA, uv).rgb, b = texture2D(uMidB, uv).rgb;
  // farmland patchwork with hedge lines
  vec2 wp = p + (vec2(fbm3(p * 0.0028), fbm3(p * 0.0028 + 9.0)) - 0.5) * 520.0;
  vec2 cell = floor(wp / 210.0), f = fract(wp / 210.0);
  float h1 = hash12(cell), h2 = hash12(cell + 7.7);
  vec3 col = mix(vec3(0.066, 0.118, 0.034), vec3(0.088, 0.14, 0.04), h1);
  if (h2 > 0.86) col = vec3(0.16, 0.155, 0.07); else if (h2 > 0.8) col = vec3(0.10, 0.092, 0.06);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * 210.0;
  col = mix(vec3(0.036, 0.062, 0.024), col, 0.45 + 0.55 * smoothstep(0.8, 3.6, edge));
  // the rest of the links
  float dry; vec3 links = roughColour(p, slope, dry) * (0.85 + 0.3 * vnoise(p * 0.4));
  col = mix(col, links, a.g);
  col = mix(col, vec3(0.095, 0.185, 0.045), a.r);
  // town: roofs and gardens
  float roof = step(0.52, vnoise(p * 0.085)) * step(0.35, vnoise(p * 0.31 + 4.0));
  vec3 town = mix(vec3(0.07, 0.10, 0.045), mix(vec3(0.14, 0.13, 0.125), vec3(0.2, 0.13, 0.1), hash12(floor(p / 14.0))), roof);
  col = mix(col, town, a.b);
  col = mix(col, vec3(0.03, 0.058, 0.022), b.g);
  // shore
  float fore = 1.0 - smoothstep(uSea + 0.8, uSea + 3.2, vWorld.y);
  vec3 sand = mix(vec3(0.27, 0.245, 0.19), vec3(0.47, 0.41, 0.29), smoothstep(uSea - 0.2, uSea + 1.5, vWorld.y));
  col = mix(col, sand, max(b.r, fore * (1.0 - a.b)));
  col = mix(col, vec3(0.02, 0.032, 0.032), b.b);
  col *= 0.86 + 0.28 * fbm3(p * 0.02);
  gl_FragColor = vec4(applyFog(shade(col, N, 1.0, 1.0, vWorld), vWorld), 1.0);
  ${OUTPUT}
}`;

const FAR_FRAG = /* glsl */ `
${LOGDEPTH_F.pars}
${NOISE}${SHARED}
varying vec3 vWorld; varying vec3 vN; varying float vAlt;
void main(){
  ${LOGDEPTH_F.main}
  vec3 N = normalize(vN); vec2 p = vWorld.xz;
  float n = fbm3(p * 0.0012);
  vec3 low = mix(vec3(0.065, 0.115, 0.035), vec3(0.12, 0.14, 0.05), n);
  vec3 moor = mix(vec3(0.10, 0.085, 0.05), vec3(0.075, 0.085, 0.04), n);
  vec3 rock = vec3(0.14, 0.13, 0.12);
  vec3 col = mix(low, moor, smoothstep(120.0, 330.0, vAlt + n * 80.0));
  col = mix(col, rock, smoothstep(520.0, 820.0, vAlt) * 0.7 + smoothstep(0.25, 0.5, 1.0 - N.y) * 0.4);
  col = mix(vec3(0.3, 0.27, 0.2), col, smoothstep(0.5, 6.0, vAlt));
  gl_FragColor = vec4(applyFog(shade(col, N, 1.0, 1.0, vWorld), vWorld), 1.0);
  ${OUTPUT}
}`;

export function buildTerrain(meta, core, bufs, tex, shared) {
  const group = new THREE.Group();
  const pl = meta.play_line.map((q) => new THREE.Vector2(q[0], -q[1]));
  while (pl.length < 4) pl.push(pl[pl.length - 1].clone());
  const a = pl[0], b = pl[pl.length - 1];
  const stripeDir = new THREE.Vector2(-(b.y - a.y), b.x - a.x).normalize(); // bands run along the hole
  const coreMat = new THREE.ShaderMaterial({
    uniforms: {
      ...shared, uMaskA: { value: tex.maskA }, uMaskB: { value: tex.maskB }, uMaskC: { value: tex.maskC }, uMaskD: { value: tex.maskD },
      uVegTex: { value: core.vegTex }, uNormalTex: { value: core.normalTex }, uNormalSmooth: { value: core.normalSmoothTex }, uCoreSize: { value: core.size },
      uContours: { value: 0 }, uStripeDir: { value: stripeDir }, uPlay: { value: pl.slice(0, 4) }, uMidA: { value: tex.midA }, uMidSize: { value: meta.mid.size },
    },
    vertexShader: VERT, fragmentShader: CORE_FRAG,
  });
  const n = core.n, CH = 128;
  for (let j0 = 0; j0 < n - 1; j0 += CH) for (let i0 = 0; i0 < n - 1; i0 += CH) {
    const g = gridGeometry(n, 1, (i, j) => core.h[j * n + i], i0, Math.min(i0 + CH, n - 1), j0, Math.min(j0 + CH, n - 1), false);
    group.add(new THREE.Mesh(g, coreMat));
  }

  // surround at 8 m, tucked under the core so there is never a gap
  const mn = meta.mid.n, ms = meta.mid.size / mn, mu = new Uint16Array(bufs.mid), cs = core.size / 2;
  const midH = new Float32Array(mn * mn); for (let i = 0; i < midH.length; i++) midH[i] = mu[i] * meta.mid.scale + meta.zmin;
  const midAt = (i, j) => midH[Math.min(mn - 1, Math.max(0, j)) * mn + Math.min(mn - 1, Math.max(0, i))];
  const INNER = 1200, ia = Math.floor((meta.mid.size / 2 - INNER) / ms), ib = mn - 1 - ia;
  const midGeo = gridGeometry(mn, ms, (i, j, x, z, forNormal) => midAt(i, j) - (!forNormal && Math.abs(x) < cs && Math.abs(z) < cs ? 5 : 0), ia, ib, ia, ib, true);
  const midMat = new THREE.ShaderMaterial({ uniforms: { ...shared, uMidA: { value: tex.midA }, uMidB: { value: tex.midB }, uMidSize: { value: meta.mid.size } }, vertexShader: VERT, fragmentShader: MID_FRAG });
  group.add(new THREE.Mesh(midGeo, midMat));
  const ST = 4, cn = mn / ST, innerEdge = INNER - ms * ST * 1.5;
  const coarseAt = (i, j) => { let s = 0; for (let b = 0; b < ST; b++) for (let a = 0; a < ST; a++) s += midAt(i * ST + a, j * ST + b); return s / (ST * ST); };
  const outerGeo = gridGeometry(cn, ms * ST, (i, j, x, z, forNormal) => coarseAt(Math.min(cn - 1, Math.max(0, i)), Math.min(cn - 1, Math.max(0, j))) - (!forNormal && Math.abs(x) < innerEdge && Math.abs(z) < innerEdge ? 6 : 0), 0, cn - 1, 0, cn - 1, true);
  group.add(new THREE.Mesh(outerGeo, midMat));

  // skyline at 250 m, with the Earth's curvature so distant hills sit hull-down as they really do
  const fn = meta.far.n, fs = meta.far.size / fn, fu = new Uint16Array(bufs.far), mh = meta.mid.size / 2, R = 6371000 / 0.87;
  const farAt = (i, j) => fu[Math.min(fn - 1, Math.max(0, j)) * fn + Math.min(fn - 1, Math.max(0, i))] * meta.far.scale + meta.zmin;
  const farGeo = gridGeometry(fn, fs, (i, j, x, z, forNormal) => farAt(i, j) - (forNormal ? 0 : (x * x + z * z) / (2 * R) + (Math.abs(x) < mh - fs && Math.abs(z) < mh - fs ? 40 : 0)), 0, fn - 1, 0, fn - 1, true);
  const alt = new Float32Array(fn * fn); for (let j = 0; j < fn; j++) for (let i = 0; i < fn; i++) alt[j * fn + i] = farAt(i, j);
  farGeo.setAttribute('aAlt', new THREE.BufferAttribute(alt, 1));
  const farMat = new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: VERT.replace('varying vec3 vN;', 'varying vec3 vN; attribute float aAlt; varying float vAlt;').replace('vN = normal;', 'vN = normal; vAlt = aAlt;'),
    fragmentShader: FAR_FRAG,
  });
  group.add(new THREE.Mesh(farGeo, farMat));
  return { group, coreMat, midH, midAt };
}

// Sea: sky reflection with fresnel, sun glitter, silty Solway colour, shallows over the real foreshore.
export function buildWater(meta, core, shared) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: /* glsl */ `
      ${LOGDEPTH_V.pars}
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
        ${LOGDEPTH_V.main}
      }`,
    fragmentShader: /* glsl */ `
      ${LOGDEPTH_F.pars}
      ${NOISE}${SHARED}
      varying vec3 vWorld;
      float waveH(vec2 p){ return fbm3(p * 0.09 + uTime * vec2(0.06, 0.03)) * 0.6 + fbm3(p * 0.37 - uTime * vec2(0.09, 0.05)) * 0.25 + vnoise(p * 1.9 + uTime * 0.4) * 0.06; }
      void main(){
        ${LOGDEPTH_F.main}
        vec2 p = vWorld.xz; vec3 V = normalize(cameraPosition - vWorld);
        float d = distance(vWorld, cameraPosition);
        float e = 0.6 + d * 0.004;
        float hx = waveH(p + vec2(e, 0.0)) - waveH(p - vec2(e, 0.0)), hz = waveH(p + vec2(0.0, e)) - waveH(p - vec2(0.0, e));
        float amp = 0.55 / (1.0 + d * 0.0009);
        vec3 N = normalize(vec3(-hx * amp, 1.0, -hz * amp));
        vec3 R = reflect(-V, N); R.y = abs(R.y);
        float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
        vec3 sky = texture2D(uSkyTex, dirToUv(R)).rgb;
        float cs = cloudShadow(vWorld);
        vec3 deep = vec3(0.022, 0.034, 0.032) * (uSkyAmb * 3.0 + uSunColor * max(uSunDir.y, 0.0) * cs);
        vec3 col = mix(deep, sky, fres);
        float spec = pow(max(dot(R, uSunDir), 0.0), 520.0) * 1.0 + pow(max(dot(R, uSunDir), 0.0), 60.0) * 0.012;
        col += uSunColor * 3.14159 * spec * 40.0 * cs * fres;
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
        ${OUTPUT}
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(300000, 300000, 1, 1).rotateX(-Math.PI / 2), mat);
  mesh.position.y = shared.uSea.value;
  mesh.frustumCulled = false;
  return mesh;
}
