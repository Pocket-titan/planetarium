import { type Material, Vector3 } from 'three';

/**
 * Eclipse shadows on a body's surface: for each surface point, the fraction of the Sun's disc
 * hidden by an occluding sphere (the Moon for Earth, Earth for the Moon), from the overlap of the
 * two discs as seen from that point. This gives the umbra (fully covered), the penumbra (partly)
 * and, for annular eclipses, the ring. Inside Earth's umbra the Moon keeps a dim red light:
 * sunlight refracted through Earth's atmosphere.
 *
 * Positions are scene positions (camera-relative world, km), compared with each fragment's scene
 * position (a varying added here), so no view matrix is involved.
 */
export class EclipseShadow {
  private readonly uniforms = {
    uEclSun: { value: new Vector3() },
    uEclOcc: { value: new Vector3() },
    uEclSunR: { value: 695_700 },
    uEclOccR: { value: 1 },
    uEclRed: { value: 0 },
    uEclMark: { value: 0 },
  };

  /** Draw the penumbra and umbra outlines (while an eclipse is the chosen event). */
  set marked(on: boolean) {
    this.uniforms.uEclMark.value = on ? 1 : 0;
  }

  constructor(occluderRadiusKm: number, reddenUmbra: boolean) {
    this.uniforms.uEclOccR.value = occluderRadiusKm;
    this.uniforms.uEclRed.value = reddenUmbra ? 1 : 0;
  }

  /** Call each frame before rendering, with scene positions. */
  update(sunScene: Vector3, occluderScene: Vector3): void {
    this.uniforms.uEclSun.value.copy(sunScene);
    this.uniforms.uEclOcc.value.copy(occluderScene);
  }

  /** Patch a lit (MeshStandardMaterial-like) material; wraps any earlier onBeforeCompile. */
  patch(material: Material): void {
    // A distinct program key, or three may reuse a program compiled before this patch.
    const prevKey = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => `${prevKey()}|eclipse`;
    const prev = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      prev.call(material, shader, renderer);
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vEclScene;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n  vEclScene = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vEclScene;
uniform vec3 uEclSun;
uniform vec3 uEclOcc;
uniform float uEclSunR;
uniform float uEclOccR;
uniform float uEclRed;
uniform float uEclMark;
// Fraction of a disc of angular radius a covered by a disc of radius b, centres d apart.
float eclCover(float a, float b, float d) {
  if (d >= a + b) return 0.0;
  if (d <= abs(a - b)) return b >= a ? 1.0 : (b * b) / (a * a);
  float a2 = a * a, b2 = b * b, d2 = d * d;
  float al = acos(clamp((d2 + a2 - b2) / (2.0 * d * a), -1.0, 1.0));
  float be = acos(clamp((d2 + b2 - a2) / (2.0 * d * b), -1.0, 1.0));
  float k = (-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b);
  return (a2 * al + b2 * be - 0.5 * sqrt(max(k, 0.0))) / (3.14159265 * a2);
}`,
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
  {
    vec3 p = vEclScene;
    vec3 toSun = uEclSun - p;
    vec3 toOcc = uEclOcc - p;
    float ds = length(toSun), dOcc = length(toOcc);
    float cover = 0.0;
    // Only when the occluder is between the point and the Sun.
    if (dot(toSun, toOcc) > 0.0 && dOcc < ds) {
      vec3 u = toSun / ds, v = toOcc / dOcc;
      float sep = atan(length(cross(u, v)), dot(u, v));
      cover = eclCover(asin(min(uEclSunR / ds, 1.0)), asin(min(uEclOccR / dOcc, 1.0)), sep);
    }
    vec3 lit = reflectedLight.directDiffuse;
    reflectedLight.directDiffuse = lit * (1.0 - cover) + lit * uEclRed * pow(cover, 4.0) * vec3(0.24, 0.075, 0.03);
    reflectedLight.directSpecular *= 1.0 - cover;
    // While an eclipse is being shown: thin contours at the edge of the penumbra and of the umbra.
    float w = fwidth(cover) * 1.5;
    float edge = max(1.0 - smoothstep(0.0, w, abs(cover - 0.02)), 1.0 - smoothstep(0.0, w, abs(cover - 0.97)));
    reflectedLight.directDiffuse += uEclMark * edge * vec3(1.0, 0.72, 0.42) * 0.5;
  }`,
        );
    };
    material.needsUpdate = true;
  }
}
