import * as THREE from 'three';
import { NOISE, SHARED, OUTPUT } from './glsl.js';

const PI = Math.PI, RAD = PI / 180;
// Atmosphere constants (single scattering, Rayleigh + Mie)
const R_PLANET = 6371e3, R_ATMOS = 6471e3, I_SUN = 22.0;
const K_RLH = [5.5e-6, 13.0e-6, 22.4e-6], K_MIE = 21e-6, SH_RLH = 8e3, SH_MIE = 1.2e3, G = 0.758;

/** Real solar position. Returns azimuth (degrees clockwise from true north) and elevation (degrees). */
export function solarPosition(dateUtc, lat, lon) {
  const n = dateUtc.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = (gmst * 15 + lon) * RAD - ra;
  const la = lat * RAD;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { az: ((az / RAD) + 360) % 360, el: el / RAD };
}

function rsi(r0, rd, sr) {
  const a = rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2];
  const b = 2 * (rd[0] * r0[0] + rd[1] * r0[1] + rd[2] * r0[2]);
  const c = r0[0] * r0[0] + r0[1] * r0[1] + r0[2] * r0[2] - sr * sr;
  const d = b * b - 4 * a * c;
  if (d < 0) return [1e9, -1e9];
  const s = Math.sqrt(d);
  return [(-b - s) / (2 * a), (-b + s) / (2 * a)];
}
function opticalDepth(p, dir, steps) {
  const len = rsi(p, dir, R_ATMOS)[1], h = len / steps;
  let r = 0, m = 0;
  for (let j = 0; j < steps; j++) {
    const t = (j + 0.5) * h, x = p[0] + dir[0] * t, y = p[1] + dir[1] * t, z = p[2] + dir[2] * t;
    const alt = Math.max(Math.hypot(x, y, z) - R_PLANET, 0);
    r += Math.exp(-alt / SH_RLH) * h; m += Math.exp(-alt / SH_MIE) * h;
  }
  return [r, m];
}
/** Sky radiance in direction rd for a sun at sd. Mirrors the GLSL used for the sky texture. */
function atmosphere(rd, sd) {
  const r0 = [0, R_PLANET + 30, 0];
  let far = rsi(r0, rd, R_ATMOS)[1];
  const pl = rsi(r0, rd, R_PLANET);
  if (pl[0] > 0) far = Math.min(far, pl[0]);
  const N = 16, h = far / N;
  const mu = rd[0] * sd[0] + rd[1] * sd[1] + rd[2] * sd[2], gg = G * G;
  const pR = 3 / (16 * PI) * (1 + mu * mu);
  const pM = 3 / (8 * PI) * ((1 - gg) * (mu * mu + 1)) / (Math.pow(1 + gg - 2 * mu * G, 1.5) * (2 + gg));
  let odR = 0, odM = 0; const tR = [0, 0, 0], tM = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) * h, p = [r0[0] + rd[0] * t, r0[1] + rd[1] * t, r0[2] + rd[2] * t];
    const alt = Math.max(Math.hypot(p[0], p[1], p[2]) - R_PLANET, 0);
    const sR = Math.exp(-alt / SH_RLH) * h, sM = Math.exp(-alt / SH_MIE) * h;
    odR += sR; odM += sM;
    const [jR, jM] = opticalDepth(p, sd, 6);
    for (let c = 0; c < 3; c++) {
      const a = Math.exp(-(K_MIE * (odM + jM) + K_RLH[c] * (odR + jR)));
      tR[c] += sR * a; tM[c] += sM * a;
    }
  }
  return [0, 1, 2].map((c) => I_SUN * (pR * K_RLH[c] * tR[c] + pM * K_MIE * tM[c]));
}

const ATMOS_GLSL = /* glsl */ `
#define PI 3.141592653589793
const float R_PLANET = 6371e3; const float R_ATMOS = 6471e3; const float I_SUN = 22.0;
const vec3 K_RLH = vec3(5.5e-6, 13.0e-6, 22.4e-6); const float K_MIE = 21e-6;
const float SH_RLH = 8e3; const float SH_MIE = 1.2e3; const float G = 0.758;
vec2 rsi(vec3 r0, vec3 rd, float sr){
  float a = dot(rd, rd), b = 2.0 * dot(rd, r0), c = dot(r0, r0) - sr*sr, d = b*b - 4.0*a*c;
  if (d < 0.0) return vec2(1e9, -1e9);
  return vec2((-b - sqrt(d)) / (2.0*a), (-b + sqrt(d)) / (2.0*a));
}
vec3 atmosphere(vec3 rd, vec3 sd){
  vec3 r0 = vec3(0.0, R_PLANET + 30.0, 0.0);
  float far = rsi(r0, rd, R_ATMOS).y;
  vec2 pl = rsi(r0, rd, R_PLANET);
  if (pl.x > 0.0) far = min(far, pl.x);
  const int N = 16; const int M = 6;
  float h = far / float(N);
  float mu = dot(rd, sd), gg = G*G;
  float pR = 3.0 / (16.0*PI) * (1.0 + mu*mu);
  float pM = 3.0 / (8.0*PI) * ((1.0 - gg) * (mu*mu + 1.0)) / (pow(1.0 + gg - 2.0*mu*G, 1.5) * (2.0 + gg));
  float odR = 0.0, odM = 0.0; vec3 tR = vec3(0.0), tM = vec3(0.0);
  for (int i = 0; i < N; i++){
    vec3 p = r0 + rd * ((float(i) + 0.5) * h);
    float alt = max(length(p) - R_PLANET, 0.0);
    float sR = exp(-alt / SH_RLH) * h, sM = exp(-alt / SH_MIE) * h;
    odR += sR; odM += sM;
    float jl = rsi(p, sd, R_ATMOS).y / float(M), jR = 0.0, jM = 0.0;
    for (int j = 0; j < M; j++){
      vec3 q = p + sd * ((float(j) + 0.5) * jl);
      float a2 = max(length(q) - R_PLANET, 0.0);
      jR += exp(-a2 / SH_RLH) * jl; jM += exp(-a2 / SH_MIE) * jl;
    }
    vec3 att = exp(-(K_MIE * (odM + jM) + K_RLH * (odR + jR)));
    tR += sR * att; tM += sM * att;
  }
  return I_SUN * (pR * K_RLH * tR + pM * K_MIE * tM);
}`;

export function createSky(renderer, shared, cloudSteps = 28, cloudCover = 0.25) {
  // 0. the cloud field, baked once into a tiling texture so the sky and every cloud shadow read the same clouds
  const vsQuad = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const cloudOpts = { depthBuffer: false, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping };
  const cloudRT = new THREE.WebGLRenderTarget(1024, 1024, { ...cloudOpts, type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });
  const probeRT = new THREE.WebGLRenderTarget(128, 128, { ...cloudOpts, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter });
  const cloudMat = new THREE.ShaderMaterial({
    vertexShader: vsQuad, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: NOISE + /* glsl */ `
      varying vec2 vUv;
      // value noise and cell noise that repeat every 'per' cells, so the bake tiles without a seam
      float pn(vec2 p, float per){
        vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f), a = mod(i, per), b = mod(i + 1.0, per);
        return mix(mix(hash12(a), hash12(vec2(b.x, a.y)), u.x), mix(hash12(vec2(a.x, b.y)), hash12(b), u.x), u.y);
      }
      float pw(vec2 p, float per){
        vec2 i = floor(p), f = fract(p); float d = 1.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
          vec2 g = vec2(float(x), float(y)), c = mod(i + g, per);
          d = min(d, length(g + vec2(hash12(c + 3.3), hash12(c + 19.19)) - f));
        }
        return 1.0 - min(d, 1.0);
      }
      void main(){
        vec2 u = vUv;
        vec2 warp = (vec2(pn(u * 4.0 + 1.7, 4.0), pn(u * 4.0 + 8.3, 4.0)) - 0.5) * 0.16;
        float f = 0.0, a = 0.5, fr = 8.0;
        for (int k = 0; k < 6; k++){ f += a * pn((u + warp) * fr + float(k) * 3.7, fr); fr *= 2.0; a *= 0.5; }
        float w = 0.0; a = 0.5; fr = 10.0;
        for (int k = 0; k < 3; k++){ w += a * pw((u + warp * 0.6) * fr + float(k) * 5.1, fr); fr *= 2.0; a *= 0.5; }
        float g = 0.0; a = 0.5; fr = 5.0;
        for (int k = 0; k < 3; k++){ g += a * pw(u * fr + float(k) * 2.9, fr); fr *= 2.0; a *= 0.5; }
        float b = smoothstep(0.3, 0.7, pn(u * 5.0 + 4.4, 5.0) * 0.6 + pn(u * 10.0 + 2.2, 10.0) * 0.4);
        gl_FragColor = vec4(f * 0.75 + (w / 0.875) * 0.3, g / 0.875, b, 1.0);
      }`,
  });
  {
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cloudMat), sc = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    sc.add(q);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(cloudRT); renderer.render(sc, cam);
    renderer.setRenderTarget(probeRT); renderer.render(sc, cam);
    // set the threshold from the field itself, so 'cloudCover' really is the share of sky with cloud at its base
    const px = new Uint8Array(128 * 128 * 4); renderer.readRenderTargetPixels(probeRT, 0, 0, 128, 128, px);
    const hist = new Uint32Array(256); for (let i = 0; i < px.length; i += 4) hist[px[i]]++;
    let acc = 0, level = 255; const want = 128 * 128 * cloudCover;
    while (level > 0 && acc + hist[level] < want) acc += hist[level--];
    shared.uCloudCover.value = level / 255;
    renderer.setRenderTarget(prev); probeRT.dispose(); cloudMat.dispose();
  }
  shared.uCloudTex.value = cloudRT.texture;

  // 1. sky radiance baked to an equirect texture whenever the sun moves
  const skyRT = new THREE.WebGLRenderTarget(512, 256, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping });
  const bakeMat = new THREE.ShaderMaterial({
    uniforms: { uSun: { value: new THREE.Vector3() } },
    vertexShader: vsQuad,
    fragmentShader: ATMOS_GLSL + /* glsl */ `
      uniform vec3 uSun; varying vec2 vUv;
      void main(){
        float az = (vUv.x - 0.5) * 2.0 * PI, el = (vUv.y - 0.5) * PI;
        vec3 rd = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
        // below the horizon: keep the horizon colour, dimmed, so fog and reflections stay sane
        vec3 up = vec3(rd.x, max(rd.y, 0.004), rd.z);
        vec3 c = atmosphere(normalize(up), normalize(uSun));
        if (rd.y < 0.0) c *= mix(1.0, 0.55, smoothstep(0.0, -0.4, rd.y));
        gl_FragColor = vec4(c, 1.0);
      }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bakeMat);
  const bakeScene = new THREE.Scene(); bakeScene.add(quad);
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  shared.uSkyTex.value = skyRT.texture;

  // 2. the visible dome: baked sky + sun disc + two cloud layers
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 24),
    new THREE.ShaderMaterial({
      uniforms: { ...shared, uSunDisc: { value: new THREE.Vector3() } },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }',
      fragmentShader: `#define CLOUD_STEPS ${cloudSteps}
` + NOISE + SHARED + /* glsl */ `
        uniform vec3 uSunDisc; varying vec3 vDir;
        // March the view ray through the cloud slab. Each lit sample marches three more steps toward the sun for self-shadowing.
        vec4 marchClouds(vec3 ro, vec3 d, float mu, out float dist){
          float span = CLOUD_TOP - CLOUD_BASE, t0 = (CLOUD_BASE - ro.y) / d.y, dt = span / d.y / float(CLOUD_STEPS);
          float lod = clamp(log2(dt / 25.0) - 0.5, 0.0, 6.0);
          float t = t0 + dt * 0.5, t1 = t0 + span / d.y, prev = 0.0;
          float T = 1.0, wsum = 0.0; vec3 L = vec3(0.0); dist = 0.0; int refined = 0;
          for (int i = 0; i < CLOUD_STEPS + 6; i++){
            if (t > t1) break;
            vec3 p = ro + d * t;
            float h = (p.y - CLOUD_BASE) / span, den = cloudDensity(p.xz, h, lod);
            if (den > 0.004 && prev <= 0.004 && refined < 3){
              // step back onto the cloud's surface, so its outline does not depend on where the samples happen to fall
              float lo = t - dt, hi = t;
              for (int k = 0; k < 4; k++){ float m = 0.5 * (lo + hi); vec3 pm = ro + d * m; if (cloudDensity(pm.xz, (pm.y - CLOUD_BASE) / span, lod) > 0.004) hi = m; else lo = m; }
              t = hi; p = ro + d * t; h = (p.y - CLOUD_BASE) / span; den = cloudDensity(p.xz, h, lod); refined++;
            }
            float mean = 0.5 * (den + prev); prev = den;
            if (mean > 0.002){
              vec3 q1 = p + uSunDir * 130.0, q2 = p + uSunDir * 420.0, q3 = p + uSunDir * 1100.0;
              float od = cloudDensity(q1.xz, (q1.y - CLOUD_BASE) / span, lod) * 130.0 + cloudDensity(q2.xz, (q2.y - CLOUD_BASE) / span, lod + 1.0) * 290.0 + cloudDensity(q3.xz, (q3.y - CLOUD_BASE) / span, lod + 2.0) * 680.0;
              float sunT = max(exp(-od * 0.006), 0.32 * exp(-od * 0.0014));
              vec3 c = uSkyAmb * mix(0.42, 1.25, h) + uSunColor * sunT * (1.0 + 2.4 * pow(max(mu, 0.0), 12.0));
              // the step length is capped in the opacity so distant cloud edges stay soft instead of flickering between samples
              float a = 1.0 - exp(-mean * min(dt, 240.0) * 0.011);
              L += T * a * c; dist += T * a * t; wsum += T * a; T *= 1.0 - a;
              if (T < 0.02) break;
            }
            t += dt;
          }
          dist = wsum > 0.0 ? dist / wsum : t0;
          return vec4(L, 1.0 - T);
        }
        void main(){
          vec3 d = normalize(vDir);
          vec3 col = texture2D(uSkyTex, dirToUv(d)).rgb;
          float mu = dot(d, uSunDir);
          col += uSunDisc * smoothstep(0.99996, 0.999985, mu);
          col += uSunDisc * 0.00012 * pow(max(mu, 0.0), 900.0);
          if (d.y > 0.004){
            // high cirrus first: it sits behind the cumulus
            float t2 = 9000.0 / d.y; vec2 p2 = (cameraPosition.xz + d.xz * t2) * vec2(0.00003, 0.000062) + uTime * 0.0006;
            float ci = smoothstep(0.5, 0.85, fbm(p2 + fbm3(p2 * 2.0) * 0.6)) * 0.14 * exp(-t2 * 0.000009);
            col = mix(col, uSkyAmb * 2.0 + uSunColor * 0.9, ci * smoothstep(0.02, 0.2, d.y));
            // cumulus, fading into the horizon haze with distance
            float dist; vec4 cl = marchClouds(cameraPosition, d, mu, dist);
            float fade = exp(-dist * 0.000028), k = smoothstep(0.004, 0.05, d.y);
            vec3 hz = texture2D(uSkyTex, dirToUv(normalize(vec3(d.x, 0.03, d.z)))).rgb;
            col = col * (1.0 - cl.a * k) + mix(hz * cl.a, cl.rgb, fade) * k;
          }
          gl_FragColor = vec4(col, 1.0);
          ${OUTPUT}
        }`,
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }),
  );
  dome.frustumCulled = false; dome.renderOrder = -100;

  const sunDir = new THREE.Vector3();
  function setSun(azGridDeg, elDeg) {
    const az = azGridDeg * RAD, el = elDeg * RAD;
    sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    const lightDir = sunDir.clone();
    if (lightDir.y < 0.035) { lightDir.y = 0.035; lightDir.normalize(); }
    shared.uSunDir.value.copy(lightDir);
    bakeMat.uniforms.uSun.value.copy(sunDir);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(skyRT); renderer.render(bakeScene, bakeCam); renderer.setRenderTarget(prev);

    // sun colour: transmittance along the sun ray, folded with 1/pi so albedo * uSunColor * ndl is radiance
    const sd = [sunDir.x, Math.max(sunDir.y, 0.0), sunDir.z]; const sl = Math.hypot(...sd); sd.forEach((v, i) => (sd[i] = v / sl));
    const [oR, oM] = opticalDepth([0, R_PLANET + 30, 0], sd, 24);
    const below = THREE.MathUtils.smoothstep(sunDir.y, -0.07, 0.03);
    const E = K_RLH.map((k) => I_SUN * Math.exp(-(k * oR + K_MIE * 1.1 * oM)) * below);
    shared.uSunColor.value.set(E[0] / PI, E[1] / PI, E[2] / PI).multiplyScalar(1.0);
    dome.material.uniforms.uSunDisc.value.set(E[0], E[1], E[2]).multiplyScalar(60);

    // sky ambient: cosine weighted hemisphere integral of the same atmosphere, boosted for multiple scattering
    const acc = [0, 0, 0]; let wsum = 0; const S = 6, T = 12;
    for (let i = 0; i < S; i++) for (let j = 0; j < T; j++) {
      const ct = Math.sqrt((i + 0.5) / S), st = Math.sqrt(1 - ct * ct), ph = ((j + 0.5) / T) * 2 * PI;
      const L = atmosphere([st * Math.cos(ph), ct, st * Math.sin(ph)], [sunDir.x, sunDir.y, sunDir.z]);
      for (let c = 0; c < 3; c++) acc[c] += Math.min(L[c], 6); wsum += 1;
    }
    const sky = acc.map((v) => (v / wsum) * 1.7);
    shared.uSkyAmb.value.set(sky[0], sky[1], sky[2]);
    const ga = [0.16, 0.17, 0.085], sinEl = Math.max(sunDir.y, 0);
    shared.uGroundAmb.value.set(ga[0] * (E[0] / PI * sinEl + sky[0]), ga[1] * (E[1] / PI * sinEl + sky[1]), ga[2] * (E[2] / PI * sinEl + sky[2]));
  }
  return { dome, setSun, sunDir };
}
