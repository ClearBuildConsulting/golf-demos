import * as THREE from 'three';

// Lighting rays are marched against the real surveyed surface (ground plus vegetation and buildings).
// AO is baked once. Sun visibility is re-baked whenever the sun moves, so shadows are always true to the time of day.
export function createLightBake(renderer, core, shared) {
  const n = core.n;
  const opts = { type: THREE.UnsignedByteType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
  const aoRT = new THREE.WebGLRenderTarget(n, n, opts);
  const sunRT = new THREE.WebGLRenderTarget(n, n, opts);
  const head = /* glsl */ `
    uniform sampler2D uGround; uniform sampler2D uCaster; uniform float uN; varying vec2 vUv;
    float ground(vec2 uv){ return texture2D(uGround, uv).r; }
    float caster(vec2 uv){ return texture2D(uCaster, uv).r; }`;
  const vs = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const uni = () => ({ uGround: { value: core.heightTex }, uCaster: { value: core.casterTex }, uN: { value: n } });

  const aoMat = new THREE.ShaderMaterial({
    uniforms: uni(), vertexShader: vs, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: head + /* glsl */ `
      float horizon(vec2 uv, float h0){
        float vis = 0.0;
        for (int a = 0; a < 16; a++){
          float ang = (float(a) + 0.5) * 0.3926991;
          vec2 dir = vec2(cos(ang), sin(ang));
          float maxTan = 0.0, t = 0.8;
          for (int s = 0; s < 12; s++){
            vec2 q = uv + dir * t / uN;
            float hc = caster(q);
            maxTan = max(maxTan, (hc - h0) / t);
            t = t * 1.42 + 0.6;
          }
          vis += 1.0 - maxTan / sqrt(1.0 + maxTan * maxTan);
        }
        return vis / 16.0;
      }
      void main(){
        float g = ground(vUv), c = max(caster(vUv), g);
        gl_FragColor = vec4(horizon(vUv, g + 0.05), horizon(vUv, c + 0.05), 0.0, 1.0);
      }`,
  });
  const sunMat = new THREE.ShaderMaterial({
    uniforms: { ...uni(), uSun: { value: new THREE.Vector3() } }, vertexShader: vs, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: head + /* glsl */ `
      uniform vec3 uSun;
      float march(vec2 uv, float h0){
        // texture v runs north, world z runs south
        vec2 dxy = vec2(uSun.x, -uSun.z);
        float hl = length(dxy); if (hl < 1e-4) return 1.0;
        float slope = uSun.y / hl; vec2 dir = dxy / hl;
        float res = 1.0, t = 0.9;
        for (int i = 0; i < 90; i++){
          vec2 q = uv + dir * t / uN;
          if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) break;
          float clear = h0 + slope * t - caster(q);
          res = min(res, clear / (t * 0.013) + 0.5);
          if (res <= 0.0) break;
          t += max(0.9, t * 0.055);
        }
        return smoothstep(0.0, 1.0, clamp(res, 0.0, 1.0));
      }
      void main(){
        float g = ground(vUv), c = max(caster(vUv), g);
        gl_FragColor = vec4(march(vUv, g + 0.06), march(vUv, c + 0.15), 0.0, 1.0);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), aoMat);
  const scene = new THREE.Scene(); scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const run = (mat, rt) => { quad.material = mat; const prev = renderer.getRenderTarget(); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(prev); };
  run(aoMat, aoRT);
  shared.uAoTex.value = aoRT.texture; shared.uSunTex.value = sunRT.texture;
  return { bakeSun(dir) { sunMat.uniforms.uSun.value.copy(dir); run(sunMat, sunRT); } };
}
