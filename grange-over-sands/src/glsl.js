// Shared GLSL used by every material so sky, fog, cloud shadow and surface colour always agree.

export const NOISE = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p){ float a = .5, s = 0.; for(int i=0;i<5;i++){ s += a*vnoise(p); p = p*2.03 + vec2(17.3, 9.1); a *= .5; } return s; }
float fbm3(vec2 p){ float a = .5, s = 0.; for(int i=0;i<3;i++){ s += a*vnoise(p); p = p*2.03 + vec2(17.3, 9.1); a *= .5; } return s; }
`;

export const SHARED = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform sampler2D uSkyTex;
uniform float uTime;
uniform float uFogDensity;
uniform float uCloudCover;
uniform float uSea;

vec2 dirToUv(vec3 d){ return vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5); }

// The cumulus deck is a slab with real thickness. uCloudTex is a tiling bake: R cloud field, G billow detail, B top height.
uniform sampler2D uCloudTex;
const float CLOUD_BASE = 1250.0; const float CLOUD_TOP = 2450.0; const float CLOUD_TILE = 26000.0;
// Density at a point in the slab: h is 0 at the flat cloud base and 1 at the highest tops.
float cloudDensity(vec2 xz, float h, float lod){
  vec2 uv = xz / CLOUD_TILE + uTime * vec2(0.00045, 0.00016);
  vec4 n = textureLod(uCloudTex, uv, lod);
  if (n.r + 0.1 < uCloudCover) return 0.0;
  // billows at two scales, shifted with height so a cloud's sides are not a straight extrusion of its base
  float det = textureLod(uCloudTex, uv * 5.0 + h * 0.21, lod + 0.5).g, det2 = textureLod(uCloudTex, uv * 17.0 - h * 0.37, lod + 1.5).g;
  float field = n.r + (det - 0.55) * 0.15 + (det2 - 0.55) * 0.055;
  float hh = h / (0.4 + 0.6 * n.b);
  return clamp((field - uCloudCover - 0.17 * hh * hh) * 12.0, 0.0, 1.0) * smoothstep(0.0, 0.06, h) * (1.0 - smoothstep(0.8, 1.0, hh));
}
float cloudShadow(vec3 wp){
  if (uSunDir.y < 0.03) return 1.0;
  vec2 p = wp.xz + uSunDir.xz * ((CLOUD_BASE + 0.3 * (CLOUD_TOP - CLOUD_BASE) - wp.y) / uSunDir.y);
  return 1.0 - 0.62 * clamp(cloudDensity(p, 0.3, 2.0) * 1.7, 0.0, 1.0);
}
vec3 applyFog(vec3 col, vec3 wp){
  vec3 v = wp - cameraPosition; float d = length(v); vec3 dir = v / max(d, 1e-3);
  float hmid = max(0.5 * (wp.y + cameraPosition.y), 0.0);
  float f = 1.0 - exp(-d * uFogDensity * exp(-hmid / 1500.0));
  vec3 fd = normalize(vec3(dir.x, abs(dir.y) * 0.3 + 0.03, dir.z));
  return mix(col, texture2D(uSkyTex, dirToUv(fd)).rgb, f);
}
vec3 shade(vec3 albedo, vec3 N, float sunVis, float ao, vec3 wp){
  float ndl = max(dot(N, uSunDir), 0.0);
  float cs = cloudShadow(wp);
  vec3 amb = mix(uGroundAmb, uSkyAmb, clamp(N.y * 0.5 + 0.5, 0.0, 1.0)) * ao;
  return albedo * (uSunColor * ndl * sunVis * cs + amb * (0.6 + 0.4 * cs));
}
`;

// Links rough: fescue that runs from green in the hollows to straw on the crests, with heather patches.
export const SURFACE = /* glsl */ `
vec3 roughColour(vec2 p, float slope, out float dry){
  float n1 = fbm(p * 0.021 + 5.0);
  float n2 = fbm3(p * 0.13);
  dry = smoothstep(0.36, 0.6, n1 * 0.65 + n2 * 0.35 + slope * 0.8);
  vec3 c = mix(vec3(0.075, 0.125, 0.032), vec3(0.25, 0.215, 0.092), dry);
  float hth = smoothstep(0.55, 0.68, fbm3(p * 0.045 + 40.0)) * (1.0 - dry * 0.6);
  return mix(c, vec3(0.115, 0.075, 0.085), hth * 0.5);
}
`;

export const LOGDEPTH_V = { pars: '#include <common>\n#include <logdepthbuf_pars_vertex>', main: '#include <logdepthbuf_vertex>' };
export const LOGDEPTH_F = { pars: '#include <common>\n#include <logdepthbuf_pars_fragment>', main: '#include <logdepthbuf_fragment>' };
export const OUTPUT = '#include <tonemapping_fragment>\n#include <colorspace_fragment>';
