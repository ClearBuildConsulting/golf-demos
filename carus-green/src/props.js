import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE, SHARED, LOGDEPTH_V, LOGDEPTH_F, OUTPUT } from './glsl.js';

function rng(seed) { let r = seed >>> 0; return () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296); }

const distToLine = (x, z, line) => {
  let best = 1e9;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = line[i][0], az = -line[i][1], bx = line[i + 1][0], bz = -line[i + 1][1];
    const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
};

// Gorse, scrub and trees are placed wherever the survey's first return sits above the ground, at the surveyed height.
const BLOB_VERT = /* glsl */ `
${LOGDEPTH_V.pars}
${NOISE}
attribute vec4 aTint;
varying vec3 vWorld; varying vec3 vN; varying float vY; varying vec4 vTint;
void main(){
  vec3 pl = position;
  float seed = aTint.a * 37.0 + instanceMatrix[3].x * 0.37;
  float nz = vnoise(pl.xz * 2.6 + seed) * 0.6 + vnoise(pl.xy * 5.2 + seed * 1.7) * 0.4;
  pl *= 0.72 + nz * 0.6;
  pl.y = max(pl.y, -0.35);
  vec4 w = instanceMatrix * vec4(pl, 1.0);
  vWorld = w.xyz; vY = position.y; vTint = aTint;
  vN = normalize(mat3(instanceMatrix) * normalize(position + vec3(0.0, 0.35, 0.0)));
  gl_Position = projectionMatrix * viewMatrix * w;
  ${LOGDEPTH_V.main}
}`;
const BLOB_FRAG = /* glsl */ `
${LOGDEPTH_F.pars}
${NOISE}${SHARED}
uniform sampler2D uSunTex, uAoTex; uniform float uCoreSize;
varying vec3 vWorld; varying vec3 vN; varying float vY; varying vec4 vTint;
void main(){
  vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vWorld);
  float d = distance(cameraPosition, vWorld);
  float n1 = vnoise(vWorld.xz * 5.0 + vWorld.y * 3.0), n2 = vnoise(vWorld.xy * 17.0 + vWorld.z * 13.0);
  // ragged edge instead of a smooth silhouette
  if (dot(N, V) < (0.34 * n2 + 0.05) * (1.0 - smoothstep(60.0, 220.0, d))) discard;
  ${LOGDEPTH_F.main}
  vec3 col = vTint.rgb * (0.55 + 0.9 * n1) * (0.75 + 0.5 * n2);
  float flower = step(0.80, vnoise(vWorld.xz * 21.0 + vWorld.y * 19.0)) * vTint.a * smoothstep(-0.2, 0.5, vY);
  col = mix(col, vec3(0.62, 0.44, 0.03), flower * 0.85);
  vec2 uv = vec2(vWorld.x, -vWorld.z) / uCoreSize + 0.5;
  float sv = texture2D(uSunTex, uv).g, ao = texture2D(uAoTex, uv).g;
  vec3 Nd = normalize(N + (vec3(n1, n2, n1 * n2) - 0.5) * 0.9);
  float occ = mix(0.3, 1.0, smoothstep(-0.4, 0.7, vY)) * mix(ao, 1.0, 0.4);
  float wrap = max(dot(Nd, uSunDir) * 0.75 + 0.25, 0.0);
  float cs = cloudShadow(vWorld);
  vec3 lit = col * (uSunColor * wrap * mix(sv, 1.0, 0.15) * cs * occ + mix(uGroundAmb, uSkyAmb, clamp(N.y * 0.5 + 0.5, 0.0, 1.0)) * occ * (0.6 + 0.4 * cs));
  gl_FragColor = vec4(applyFog(lit, vWorld), 1.0);
  ${OUTPUT}
}`;

export function buildVegetation(meta, core, shared) {
  const group = new THREE.Group(), rnd = rng(77), half = core.size / 2;
  const sets = [[], [], []]; // near (detail 2), mid (detail 1), far (detail 0)
  const trees = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const push = (x, y, z, sx, sy, sz, tint) => {
    const d = distToLine(x, z, meta.play_line), k = d < 55 ? 0 : d < 150 ? 1 : 2;
    e.set(0, rnd() * 6.28, 0); q.setFromEuler(e);
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
    sets[k].push({ m: m.clone(), tint });
  };
  const STEP = 1.7;
  for (let z = -half + 2; z < half - 2; z += STEP) for (let x = -half + 2; x < half - 2; x += STEP) {
    const px = x + (rnd() - 0.5) * STEP, pz = z + (rnd() - 0.5) * STEP, v = core.vegAt(px, pz);
    if (v < 0.45 || v > 4.2) continue;
    const g = core.groundAt(px, pz), r = 0.95 + rnd() * 0.8 + v * 0.22, sy = v * 0.6 + 0.3;
    const shade = 0.75 + rnd() * 0.5;
    push(px, g + sy * 0.4, pz, r, sy, r, [0.03 * shade, 0.058 * shade, 0.019 * shade, v < 2.6 ? 0.55 + rnd() * 0.45 : 0.0]);
  }
  for (let z = -half + 2; z < half - 2; z += 4.5) for (let x = -half + 2; x < half - 2; x += 4.5) {
    let best = 0, bx = x, bz = z;
    for (let dz = 0; dz < 4.5; dz += 1) for (let dx = 0; dx < 4.5; dx += 1) { const v = core.vegAt(x + dx, z + dz); if (v > best) { best = v; bx = x + dx; bz = z + dz; } }
    if (best <= 4.2) continue;
    const g = core.groundAt(bx, bz), r = 2.3 + rnd() * 1.5, shade = 0.8 + rnd() * 0.5;
    push(bx, g + best * 0.66, bz, r, best * 0.36, r, [0.034 * shade, 0.07 * shade, 0.022 * shade, 0.0]);
    trees.push([bx, g, bz, best]);
  }
  const mat = new THREE.ShaderMaterial({ uniforms: { ...shared, uCoreSize: { value: core.size } }, vertexShader: BLOB_VERT, fragmentShader: BLOB_FRAG });
  [2, 1, 0].forEach((detail, k) => {
    const list = sets[k]; if (!list.length) return;
    const geo = new THREE.IcosahedronGeometry(1, detail);
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((o) => o.tint)), 4));
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((o, i) => mesh.setMatrixAt(i, o.m));
    mesh.instanceMatrix.needsUpdate = true; mesh.frustumCulled = false; group.add(mesh);
  });
  if (trees.length) {
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.24, 1, 6), litMaterial(shared, new THREE.Color(0.06, 0.045, 0.035)), trees.length);
    trees.forEach(([x, g, z, h], i) => { m.compose(new THREE.Vector3(x, g + h * 0.3, z), new THREE.Quaternion(), new THREE.Vector3(1, h * 0.62, 1)); trunk.setMatrixAt(i, m); });
    trunk.frustumCulled = false; group.add(trunk);
  }
  return { group, counts: { near: sets[0].length, mid: sets[1].length, far: sets[2].length, trees: trees.length } };
}

/** Small lit material for simple props: the same sun, sky, cloud shadow and haze as everything else. */
export function litMaterial(shared, color, opts = {}) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: color }, uWave: { value: opts.wave ? 1 : 0 } },
    side: opts.side ?? THREE.FrontSide,
    vertexShader: /* glsl */ `
      ${LOGDEPTH_V.pars}
      uniform float uWave; uniform float uTime;
      varying vec3 vWorld; varying vec3 vN;
      void main(){
        vec3 p = position;
        if (uWave > 0.5){ float k = p.x; p.z += sin(p.x * 9.0 - uTime * 7.0) * 0.045 * k * 2.0; p.y += sin(p.x * 6.0 - uTime * 5.0) * 0.02 * k * 2.0; }
        #ifdef USE_INSTANCING
        vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0); vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        #else
        vec4 w = modelMatrix * vec4(p, 1.0); vN = normalize(mat3(modelMatrix) * normal);
        #endif
        vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
        ${LOGDEPTH_V.main}
      }`,
    fragmentShader: /* glsl */ `
      ${LOGDEPTH_F.pars}
      ${NOISE}${SHARED}
      uniform vec3 uColor; varying vec3 vWorld; varying vec3 vN;
      void main(){
        ${LOGDEPTH_F.main}
        vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
        gl_FragColor = vec4(applyFog(shade(uColor, N, 1.0, 1.0, vWorld), vWorld), 1.0);
        ${OUTPUT}
      }`,
  });
}

// Smallest rectangle around a footprint: centre, long axis u, short axis v and half-lengths, in east/north.
function footprintBox(ring) {
  let best = null;
  for (let i = 0; i < ring.length - 1; i++) {
    const dx = ring[i + 1][0] - ring[i][0], dy = ring[i + 1][1] - ring[i][1], l = Math.hypot(dx, dy);
    if (l < 0.5) continue;
    const ux = dx / l, uy = dy / l; let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (const q of ring) { const a = q[0] * ux + q[1] * uy, c = -q[0] * uy + q[1] * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, c); b1 = Math.max(b1, c); }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) best = { area, ux, uy, a0, a1, b0, b1 };
  }
  if (!best) return null;
  const { ux, uy, a0, a1, b0, b1 } = best, ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
  let la = (a1 - a0) / 2, lb = (b1 - b0) / 2, u = [ux, uy], v = [-uy, ux];
  if (lb > la) { [la, lb] = [lb, la]; [u, v] = [v, [-u[0], -u[1]]]; }
  let shoe = 0; for (let i = 0; i < ring.length - 1; i++) shoe += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return { c: [ca * ux - cb * uy, ca * uy + cb * ux], u, v, la, lb, fill: Math.abs(shoe) / 2 / Math.max(best.area, 1e-3) };
}

// Houses and terraces get walls to the eaves and a pitched slate roof along the long axis; big or irregular footprints stay flat-roofed.
export function buildBuildings(meta, core, shared) {
  const geos = [];
  const walls = [[0.46, 0.43, 0.36], [0.3, 0.17, 0.125], [0.33, 0.33, 0.32], [0.27, 0.15, 0.105], [0.5, 0.48, 0.45], [0.4, 0.36, 0.3]];
  const slates = [[0.082, 0.088, 0.104], [0.068, 0.072, 0.082], [0.09, 0.092, 0.1], [0.15, 0.086, 0.062]];
  const dress = (g, colour, info) => {
    const n = g.attributes.position.count, col = new Float32Array(n * 3), met = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col.set(colour, i * 3); met.set(info, i * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('aMeta', new THREE.BufferAttribute(met, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    return g;
  };
  const triGeo = (tris) => { // tris: [a, b, c, wantNormal] with points in world space
    const P = [], N = [];
    tris.forEach(([p0, p1, p2, want]) => {
      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const l = Math.hypot(n[0], n[1], n[2]) || 1; n = n.map((x) => x / l);
      if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) n = n.map((x) => -x);
      P.push(...p0, ...p1, ...p2); N.push(...n, ...n, ...n);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(N), 3));
    return g;
  };
  let pitched = 0;
  meta.buildings.forEach((b, k) => {
    if (b.ring.length < 4) return;
    const h = b.height, wall = walls[(b.id + k) % walls.length], box = footprintBox(b.ring);
    const gable = box && box.lb * 2 <= 13 && box.lb >= 1.6 && h >= 3.4 && box.fill > 0.62;
    const rise = gable ? Math.min(box.lb * 0.62, 3.0, h * 0.42) : 0, top = b.base + h + (gable ? 0.25 : 0), eave = top - rise;
    const shape = new THREE.Shape(b.ring.map((q) => new THREE.Vector2(q[0], q[1])));
    const g = new THREE.ExtrudeGeometry(shape, { depth: eave - b.base + 0.6, bevelEnabled: false });
    g.rotateX(-Math.PI / 2); g.translate(0, b.base - 0.6, 0);
    geos.push(dress(g.index ? g.toNonIndexed() : g, wall, [b.base, eave, 0]));
    if (!gable) return;
    pitched++;
    const { c, u, v, la, lb } = box, over = 0.35, drop = (over * rise) / lb;
    const at = (sa, sb, y, A, B) => [c[0] + u[0] * sa * A + v[0] * sb * B, y, -(c[1] + u[1] * sa * A + v[1] * sb * B)];
    const A = la + 0.2, B = lb + over, up = [0, 1, 0], low = eave - drop;
    const roof = triGeo([
      [at(-1, -1, low, A, B), at(1, -1, low, A, B), at(1, 0, top, A, B), up], [at(-1, -1, low, A, B), at(1, 0, top, A, B), at(-1, 0, top, A, B), up],
      [at(1, 1, low, A, B), at(-1, 1, low, A, B), at(-1, 0, top, A, B), up], [at(1, 1, low, A, B), at(-1, 0, top, A, B), at(1, 0, top, A, B), up],
    ]);
    geos.push(dress(roof, slates[(b.id + k * 3) % slates.length], [b.base, eave, 1]));
    const ends = triGeo([-1, 1].map((sa) => [at(sa, -1, eave, la, lb), at(sa, 1, eave, la, lb), at(sa, 0, top - 0.12, la, lb), [u[0] * sa, 0, -u[1] * sa]]));
    geos.push(dress(ends, wall, [b.base, eave, 0]));
  });
  if (!geos.length) return new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared, uCoreSize: { value: core.size } }, vertexColors: true, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${LOGDEPTH_V.pars}
      attribute vec3 aMeta;
      varying vec3 vWorld; varying vec3 vN; varying vec3 vC; varying vec3 vMeta;
      void main(){ vWorld = position; vN = normal; vC = color; vMeta = aMeta; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        ${LOGDEPTH_V.main}
      }`,
    fragmentShader: /* glsl */ `
      ${LOGDEPTH_F.pars}
      ${NOISE}${SHARED}
      uniform sampler2D uSunTex; uniform float uCoreSize;
      varying vec3 vWorld; varying vec3 vN; varying vec3 vC; varying vec3 vMeta;
      void main(){
        ${LOGDEPTH_F.main}
        vec3 N = normalize(vN);
        float flatTop = smoothstep(0.7, 0.9, N.y) * (1.0 - step(0.5, vMeta.z));
        float roof = max(step(0.5, vMeta.z), flatTop);
        vec3 wall = vC * (0.9 + 0.2 * vnoise(vWorld.xz * 1.5 + vWorld.y));
        // slate courses on pitched roofs, grey felt on flat ones
        vec3 slate = vC * (0.86 + 0.14 * step(0.5, fract(vWorld.y / 0.3))) * (0.9 + 0.2 * vnoise(vWorld.xz * 2.3));
        vec3 col = mix(wall, mix(slate, vec3(0.085, 0.088, 0.095), flatTop), roof);
        // windows: one per bay on each storey that fits under the eaves
        float hgt = vWorld.y - vMeta.x, storey = floor(hgt / 2.7), fy = fract(hgt / 2.7);
        float fx = fract(dot(vWorld.xz, vec2(-N.z, N.x)) / 3.1);
        float win = step(0.36, fx) * step(fx, 0.66) * step(0.34, fy) * step(fy, 0.8) * step(storey * 2.7 + 2.4, vMeta.y - vMeta.x) * step(0.0, hgt) * (1.0 - roof);
        col = mix(col, vec3(0.02, 0.028, 0.036) + uSkyAmb * 0.1, win * 0.92);
        vec2 uv = vec2(vWorld.x, -vWorld.z) / uCoreSize + 0.5;
        float sv = mix(1.0, texture2D(uSunTex, uv).g, roof);
        gl_FragColor = vec4(applyFog(shade(col, N, sv, 1.0, vWorld), vWorld), 1.0);
        ${OUTPUT}
      }`,
  });
  const mesh = new THREE.Mesh(mergeGeometries(geos, false), mat);
  mesh.userData.pitched = pitched;
  return mesh;
}

export function buildHoleFurniture(meta, core, shared) {
  const group = new THREE.Group();
  const [gx, gn] = meta.green.centre, px = gx, pz = -gn, py = core.groundAt(px, pz);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 2.2, 8), litMaterial(shared, new THREE.Color(0.75, 0.75, 0.72)));
  pole.position.set(px, py + 1.1, pz); group.add(pole);
  const flagGeo = new THREE.PlaneGeometry(0.46, 0.3, 14, 4); flagGeo.translate(0.23, 0, 0);
  const flag = new THREE.Mesh(flagGeo, litMaterial(shared, new THREE.Color(0.85, 0.62, 0.02), { wave: true, side: THREE.DoubleSide }));
  flag.position.set(px, py + 2.03, pz); flag.rotation.y = -0.5; group.add(flag);
  const cup = new THREE.Mesh(new THREE.CircleGeometry(0.054, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x050505 }));
  cup.position.set(px, py + 0.012, pz); group.add(cup);

  // tee markers, a pair per tee box, set square to the line of play
  const colours = [new THREE.Color(0.8, 0.8, 0.78), new THREE.Color(0.75, 0.6, 0.03), new THREE.Color(0.55, 0.04, 0.03), new THREE.Color(0.05, 0.1, 0.5)];
  const p0 = meta.play_line[0], p1 = meta.play_line[1], dl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const ax = -(p1[1] - p0[1]) / dl, an = (p1[0] - p0[0]) / dl; // across the line, in east/north
  meta.tees.forEach((t, i) => {
    const mat = litMaterial(shared, colours[Math.min(i, colours.length - 1)]);
    [-1, 1].forEach((s) => {
      const x = t.centre[0] + ax * s * 2.6, z = -(t.centre[1] + an * s * 2.6);
      const mk = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 10), mat);
      mk.position.set(x, core.groundAt(x, z) + 0.08, z); group.add(mk);
    });
  });
  return { group, pin: new THREE.Vector3(px, py, pz) };
}
