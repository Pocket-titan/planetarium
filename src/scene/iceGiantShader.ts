import { type MeshStandardMaterial, Vector2, Vector3 } from 'three';

/**
 * Procedural cloud tops for Uranus and Neptune, replacing a texture (both are close to featureless
 * in visible-light maps, which made them look flat). Patches the planet's MeshStandardMaterial so
 * lighting, shadows and the ring shadow all still apply.
 *
 * What is drawn, after the observations it is based on:
 * - Colour: both pale greenish-blue (Irwin et al. 2024 reprocessing of Voyager/HST colour);
 *   Neptune kept somewhat bluer than that, between the true colour and the familiar Voyager look.
 * - Uranus: a bright north polar cap (HST/Keck/JWST, 2014 on), a faint darker collar south of it,
 *   very low-contrast banding and sparse bright methane clouds at mid-northern latitudes.
 * - Neptune: darker poles, a lighter band near 20–50°S, a dark band near 65°S, bright high clouds
 *   in streaks at 20–50° and a Great Dark Spot (Voyager 2, 1989) at 20°S with its bright
 *   companion cloud. Dark spots come and go; one is always shown as typical.
 * - Wind: features drift relative to the interior rotation at each latitude's zonal wind speed
 *   (Neptune: Sromovsky et al. 1993 fit, −400 m/s at the equator to +250 m/s near 70°; Uranus:
 *   ~−50 m/s at the equator to +250 m/s near 60°, Sromovsky et al. 2015), so bands shear.
 *   Cloud patterns live for a limited time: two noise generations cross-fade every CYCLE days,
 *   which keeps the shear bounded the way real cloud lifetimes do.
 *
 * The texture's u is east longitude ((lon + 180°)/360), v latitude, so features are body-fixed
 * before the drift is applied.
 */

const CYCLE = 16; // days per cloud generation
const SPOT_RATE = -64.1; // °/day vs the interior: the GDS's 18.296 h period against Neptune's 16.11 h
const SPOT_LON0 = 40; // ° at J2000, illustrative

function hash3(n: number, out: Vector3): Vector3 {
  const f = (k: number) => {
    const x = Math.sin(n * 12.9898 + k * 78.233) * 43758.5453;
    return (x - Math.floor(x)) * 100;
  };
  return out.set(f(1), f(2), f(3));
}

const GLSL_COMMON = /* glsl */ `
varying vec2 vGiantUv;
uniform vec2 uGiantT;     // local time (days) in each cloud generation
uniform float uGiantW;    // weight of generation A (B = 1 − A)
uniform vec3 uGiantOffA;  // noise offsets per generation
uniform vec3 uGiantOffB;
uniform float uGiantR;    // planet radius, km
uniform float uSpotLon;   // dark spot longitude, rad

float gHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float gNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(gHash(i), gHash(i + vec3(1, 0, 0)), f.x), mix(gHash(i + vec3(0, 1, 0)), gHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(gHash(i + vec3(0, 0, 1)), gHash(i + vec3(1, 0, 1)), f.x), mix(gHash(i + vec3(0, 1, 1)), gHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float gFbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) {
    s += a * gNoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}
float gBump(float x, float c, float w) {
  float d = (x - c) / w;
  return exp(-d * d);
}
float gWind(float latDeg) { // zonal wind, m/s, positive eastward
#ifdef GIANT_NEPTUNE
  float p2 = latDeg * latDeg;
  return -398.0 + 0.188 * p2 - 1.2e-5 * p2 * p2;
#else
  float a = abs(latDeg);
  float s = sin(radians(1.5 * a));
  return a < 60.0 ? -50.0 + 300.0 * s * s : 250.0 * cos(radians((a - 60.0) * 3.0));
#endif
}
// Cloud field of one generation: noise on the sphere at the longitude the air came from.
float gClouds(float lon, float lat, float t, vec3 off, vec3 scale) {
  float rate = gWind(degrees(lat)) * 86.4 / (uGiantR * max(cos(lat), 0.08)); // rad/day
  float l = lon - rate * t;
  vec3 p = vec3(cos(lat) * cos(l), cos(lat) * sin(l), sin(lat));
  return gFbm(p * scale + off);
}
float gField(float lon, float lat, vec3 scale) {
  return uGiantW * gClouds(lon, lat, uGiantT.x, uGiantOffA, scale) + (1.0 - uGiantW) * gClouds(lon, lat, uGiantT.y, uGiantOffB, scale);
}

vec3 giantAlbedo(vec2 uv) {
  float lon = (uv.x - 0.5) * 6.28318530718;
  float lat = (uv.y - 0.5) * 3.14159265359;
  float latD = degrees(lat);
  // Low-contrast banding: a latitude-only pattern plus the drifting cloud field.
  float bands = gNoise(vec3(0.0, latD * 0.35, 3.7)) - 0.5;
  float cloud = gField(lon, lat, vec3(4.0, 4.0, 22.0));
#ifdef GIANT_NEPTUNE
  vec3 col = vec3(0.47, 0.64, 0.93);
  col *= 1.0 + 0.06 * bands;
  col *= mix(1.0, 0.78, smoothstep(45.0, 80.0, abs(latD)));
  col = mix(col, vec3(0.6, 0.74, 0.96), 0.45 * gBump(latD, -35.0, 12.0));
  col *= 1.0 - 0.16 * gBump(latD, -64.0, 5.0);
  // Bright high methane clouds: streaks at mid-latitudes and near the south polar region.
  float where = gBump(latD, -38.0, 10.0) + 0.8 * gBump(latD, 28.0, 9.0) + 0.6 * gBump(latD, -70.0, 3.0);
  float bright = smoothstep(0.6, 0.78, cloud) * where;
  // Great Dark Spot (~30° × 15°) at 20°S with a bright companion cloud on its south edge.
  float dl = mod(lon - uSpotLon + 3.14159265, 6.28318530718) - 3.14159265;
  vec2 d = vec2(dl * cos(lat), lat - radians(-20.0));
  float spot = 1.0 - smoothstep(0.55, 1.0, length(d / vec2(radians(15.0), radians(7.5))));
  col = mix(col, vec3(0.2, 0.3, 0.62), 0.8 * spot);
  float comp = 1.0 - smoothstep(0.4, 1.0, length((d - vec2(radians(4.0), radians(-9.0))) / vec2(radians(10.0), radians(2.2))));
  bright = max(bright, comp * 0.9);
  col = mix(col, vec3(0.92, 0.95, 1.0), clamp(bright, 0.0, 1.0) * 0.85);
#else
  vec3 col = mix(vec3(0.6, 0.82, 0.86), vec3(0.68, 0.89, 0.92), smoothstep(-60.0, 20.0, latD));
  col *= 1.0 + 0.035 * bands + 0.03 * (cloud - 0.5);
  col *= 1.0 - 0.05 * gBump(latD, 47.0, 5.0); // collar
  col = mix(col, vec3(0.88, 0.96, 0.97), 0.8 * smoothstep(52.0, 66.0, latD)); // north polar cap
  float where = gBump(latD, 35.0, 10.0) + 0.4 * gBump(latD, -35.0, 8.0);
  float bright = smoothstep(0.66, 0.8, cloud) * where;
  col = mix(col, vec3(0.95, 0.98, 1.0), clamp(bright, 0.0, 1.0) * 0.7);
#endif
  return pow(col, vec3(2.2)); // sRGB-ish → linear
}
`;

export class IceGiant {
  private readonly uniforms = {
    uGiantT: { value: new Vector2() },
    uGiantW: { value: 1 },
    uGiantOffA: { value: new Vector3() },
    uGiantOffB: { value: new Vector3() },
    uGiantR: { value: 0 },
    uSpotLon: { value: 0 },
  };
  private genA = NaN;
  private genB = NaN;

  constructor(
    private readonly id: 'uranus' | 'neptune',
    radiusKm: number,
    material: MeshStandardMaterial,
  ) {
    this.uniforms.uGiantR.value = radiusKm;
    material.map = null;
    material.color.setScalar(1);
    material.defines = { ...(material.defines ?? {}), ...(id === 'neptune' ? { GIANT_NEPTUNE: '' } : {}) };
    const prev = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      prev.call(material, shader, renderer);
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGiantUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvGiantUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${GLSL_COMMON}`)
        .replace(
          '#include <map_fragment>',
          `diffuseColor.rgb = giantAlbedo(vGiantUv);
  {
    // Limb darkening (the discs darken towards the edge in visible light).
    float mu = max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0);
    diffuseColor.rgb *= mix(0.7, 1.0, sqrt(mu));
  }`,
        );
    };
    material.needsUpdate = true;
  }

  update(days: number): void {
    const u = this.uniforms;
    const half = CYCLE / 2;
    const a = Math.floor(days / CYCLE);
    const b = Math.floor((days + half) / CYCLE);
    u.uGiantT.value.set(days - a * CYCLE, days + half - b * CYCLE);
    u.uGiantW.value = 1 - Math.abs((2 * u.uGiantT.value.x) / CYCLE - 1);
    if (a !== this.genA) hash3((this.genA = a), u.uGiantOffA.value);
    if (b !== this.genB) hash3((this.genB = b) + 0.5, u.uGiantOffB.value);
    if (this.id === 'neptune') {
      const lon = (((SPOT_LON0 + SPOT_RATE * days) % 360) + 360) % 360;
      u.uSpotLon.value = ((lon > 180 ? lon - 360 : lon) * Math.PI) / 180;
    }
  }
}
