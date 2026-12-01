import * as THREE from 'three';
import { NOISE, SHARED, SURFACE, LOGDEPTH_V, LOGDEPTH_F, OUTPUT } from './glsl.js';

// Real blades of rough around the camera. Height follows the mapped surfaces: none on greens, fairways, tees,
// sand or paths, short in the first cut, long and clumpy in the deep rough. Two rings keep it dense up close.
function bladeGeometry(count, seed) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 0.4, 0, 0.5, 0.4, 0, -0.5, 0.75, 0, 0.5, 0.75, 0, 0, 1, 0]), 3));
  g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);
  const s = new Float32Array(count * 4); let r = seed;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < count * 4; i++) s[i] = rnd();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s, 4));
  g.instanceCount = count;
  return g;
}

const VERT = /* glsl */ `
${LOGDEPTH_V.pars}
${NOISE}${SHARED}${SURFACE}
attribute vec4 aSeed;
uniform vec2 uFocus; uniform float uPatch, uWidth, uGrow, uCoreSize, uTall, uShort;
uniform sampler2D uHeightTex, uMaskA, uMaskB, uMaskC, uMaskD, uVegTex, uNormalTex, uSunTex, uAoTex;
varying vec3 vLit;
void main(){
  vec2 base = aSeed.xy * uPatch;
  vec2 xz = floor((uFocus - base) / uPatch + 0.5) * uPatch + base;
  float dist = distance(xz, uFocus);
  float fade = 1.0 - smoothstep(uPatch * 0.34, uPatch * 0.5, dist);
  vec2 uv = vec2(xz.x, -xz.y) / uCoreSize + 0.5;
  float inCore = step(abs(uv.x - 0.5), 0.498) * step(abs(uv.y - 0.5), 0.498);
  vec3 ma = texture2D(uMaskA, uv).rgb, mb = texture2D(uMaskB, uv).rgb, mc = texture2D(uMaskC, uv).rgb, md = texture2D(uMaskD, uv).rgb;
  float veg = texture2D(uVegTex, uv).r * 12.75;
  float mown = max(max(ma.r, ma.g), max(ma.b, mb.r));
  float semi = smoothstep(0.05, 0.45, mc.r) * (1.0 - ma.r);
  float clump = fbm3(xz * 0.11 + 2.0);
  float hgt = mix(0.13, 0.6, aSeed.z * aSeed.z) * (0.5 + 1.0 * clump) * uTall;
  hgt = mix(hgt, 0.05, semi * 0.92);
  hgt *= (1.0 - smoothstep(0.02, 0.22, mown)) * (1.0 - smoothstep(0.08, 0.4, max(mb.g, mb.b))) * (1.0 - smoothstep(0.5, 1.3, veg) * 0.85) * (1.0 - md.r) * (1.0 - md.g) * fade * inCore;
  // the short ring: fairway, tee and first cut only (greens are cut too tight to show a blade)
  float cut = max(ma.r * (1.0 - ma.g), mb.r) * (1.0 - ma.b);
  float shortH = (0.02 + 0.03 * aSeed.z) * cut * fade * inCore;
  hgt = mix(hgt, shortH, uShort);
  if (hgt < 0.012) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vLit = vec3(0.0); return; }

  float ground = texture2D(uHeightTex, uv).r;
  float camDist = distance(vec3(xz.x, ground + 0.2, xz.y), cameraPosition);
  vec3 N = normalize(texture2D(uNormalTex, uv).xyz * 2.0 - 1.0);
  float ang = aSeed.w * 6.2831853; vec2 face = vec2(cos(ang), sin(ang));
  float t = position.y;
  // a blade is never drawn wider than about two pixels' worth for its distance, so the far ring cannot show fat strips up close
  float wid = min(uWidth * (1.0 + dist * uGrow), 0.0038 + camDist * 0.0026) * (1.0 - t * t * 0.88);
  float gust = fbm3(xz * 0.03 + uTime * vec2(0.34, 0.12));
  float sway = (gust - 0.36) * 0.85 + sin(uTime * 2.3 + aSeed.z * 30.0) * 0.07;
  vec2 lean = (vec2(-face.y, face.x) * (0.22 + aSeed.z * 0.34) + normalize(vec2(0.8, 0.45)) * sway) * mix(1.0, 0.55, uShort);
  vec3 pos = vec3(xz.x, ground, xz.y);
  pos.xz += face * position.x * wid + lean * t * t * hgt;
  pos.y += t * hgt * (1.0 - 0.22 * dot(lean, lean) * t);

  float dry; vec3 terr = roughColour(xz, 1.0 - N.y, dry);
  vec3 tip = mix(vec3(0.105, 0.185, 0.048), vec3(0.4, 0.34, 0.16), clamp(dry * 0.8 + aSeed.z * 0.55 - 0.18, 0.0, 1.0));
  if (uShort > 0.5) { terr = vec3(0.084, 0.168, 0.039); tip = mix(vec3(0.098, 0.2, 0.046), vec3(0.165, 0.245, 0.072), aSeed.z); }
  vec3 col = mix(terr * mix(0.5, 0.72, uShort), tip, smoothstep(0.0, 0.9, t)) * (0.85 + 0.3 * aSeed.w);
  float sv = texture2D(uSunTex, uv).r, ao = texture2D(uAoTex, uv).r, cs = cloudShadow(pos);
  float facing = abs(dot(vec2(-face.y, face.x), normalize(uSunDir.xz + 1e-4)));
  float ndl = (max(dot(N, uSunDir), 0.0) * 0.62 + 0.28) * (0.74 + 0.36 * facing);
  float back = pow(max(dot(normalize(pos - cameraPosition), uSunDir), 0.0), 3.0) * t;
  vec3 light = uSunColor * (ndl + back * 0.9) * sv * cs + mix(uGroundAmb, uSkyAmb, 0.8) * ao * mix(0.42, 1.0, t) * (0.6 + 0.4 * cs);
  vLit = applyFog(col * light, pos);
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
  ${LOGDEPTH_V.main}
}`;

const FRAG = /* glsl */ `
${LOGDEPTH_F.pars}
varying vec3 vLit;
void main(){
  ${LOGDEPTH_F.main}
  gl_FragColor = vec4(vLit, 1.0);
  ${OUTPUT}
}`;

export function buildGrass(core, tex, shared, quality) {
  const group = new THREE.Group();
  const rings = [
    { patch: 24, count: Math.round(230000 * quality), width: 0.015, grow: 0.02, tall: 1.0 },
    { patch: 110, count: Math.round(230000 * quality), width: 0.05, grow: 0.022, tall: 1.05 },
    { patch: 16, count: Math.round(190000 * quality), width: 0.007, grow: 0.06, tall: 1.0, short: 1 },
  ];
  const mats = rings.map((r, k) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...shared, uFocus: { value: new THREE.Vector2() }, uPatch: { value: r.patch }, uWidth: { value: r.width }, uGrow: { value: r.grow }, uTall: { value: r.tall }, uShort: { value: r.short || 0 },
        uCoreSize: { value: core.size }, uHeightTex: { value: core.heightTex }, uVegTex: { value: core.vegTex }, uNormalTex: { value: core.normalTex },
        uMaskA: { value: tex.maskA }, uMaskB: { value: tex.maskB }, uMaskC: { value: tex.maskC }, uMaskD: { value: tex.maskD },
      },
      vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(bladeGeometry(r.count, 1234 + k * 977), mat);
    mesh.frustumCulled = false; group.add(mesh);
    return mat;
  });
  const fwd = new THREE.Vector3();
  return {
    group,
    update(camera) {
      camera.getWorldDirection(fwd);
      const l = Math.hypot(fwd.x, fwd.z) || 1;
      rings.forEach((r, k) => mats[k].uniforms.uFocus.value.set(camera.position.x + (fwd.x / l) * r.patch * 0.3, camera.position.z + (fwd.z / l) * r.patch * 0.3));
    },
  };
}
