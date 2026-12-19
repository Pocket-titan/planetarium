import { AdditiveBlending, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial, type PerspectiveCamera } from 'three';

/**
 * Procedural Sun: an animated photosphere (convection cells at two scales, slow large-scale
 * mottling, a few faint spots, limb darkening) and a corona of slowly shifting streamers with
 * flickering filaments near the limb. Everything is computed in the fragment shader from the
 * surface direction, so it costs nothing until the Sun covers a fair part of the screen. Detail
 * fades out by screen-space derivative, so a distant Sun is a smooth disc rather than shimmering
 * noise. Animation runs on wall-clock time, not simulation time: at +1 year/s it would be a blur.
 */

const NOISE = /* glsl */ `
  vec3 hash3(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453123);
  }
  // Gradient noise in [-1, 1].
  float gnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    float n000 = dot(hash3(i) * 2.0 - 1.0, f);
    float n100 = dot(hash3(i + vec3(1, 0, 0)) * 2.0 - 1.0, f - vec3(1, 0, 0));
    float n010 = dot(hash3(i + vec3(0, 1, 0)) * 2.0 - 1.0, f - vec3(0, 1, 0));
    float n110 = dot(hash3(i + vec3(1, 1, 0)) * 2.0 - 1.0, f - vec3(1, 1, 0));
    float n001 = dot(hash3(i + vec3(0, 0, 1)) * 2.0 - 1.0, f - vec3(0, 0, 1));
    float n101 = dot(hash3(i + vec3(1, 0, 1)) * 2.0 - 1.0, f - vec3(1, 0, 1));
    float n011 = dot(hash3(i + vec3(0, 1, 1)) * 2.0 - 1.0, f - vec3(0, 1, 1));
    float n111 = dot(hash3(i + vec3(1, 1, 1)) * 2.0 - 1.0, f - vec3(1, 1, 1));
    return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z) * 1.8;
  }
  float fbm(vec3 p) {
    float s = 0.0, a = 0.5;
    for (int k = 0; k < 4; k++) { s += a * gnoise(p); p *= 2.03; a *= 0.5; }
    return s;
  }
  // Cellular noise: distance to the nearest and second-nearest moving cell centre.
  vec2 cells(vec3 p, float t) {
    vec3 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    for (int z = -1; z <= 1; z++)
      for (int y = -1; y <= 1; y++)
        for (int x = -1; x <= 1; x++) {
          vec3 g = vec3(float(x), float(y), float(z));
          vec3 h = hash3(i + g);
          vec3 o = 0.5 + 0.35 * sin(t * (0.6 + h) + 6.2831 * h); // cells drift and churn
          float d = length(g + o - f);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
    return vec2(d1, d2);
  }
`;

const surfaceVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 vDir;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  void main() {
    vDir = normalize(position);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mv.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }
`;

const surfaceFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform float uTime;
  varying vec3 vDir;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  ${NOISE}
  // Cell layer: bright centres, darker lanes between cells; faded out where cells are under a few px.
  // 'lanes' sets how sharp the lanes are (granules) versus soft blotches (supergranules).
  float cellLayer(vec3 p, float scale, float t, float pixel, float lanes) {
    float fade = 1.0 - smoothstep(0.08, 0.3, pixel * scale);
    if (fade <= 0.0) return 0.0;
    vec2 c = cells(p * scale, t);
    float lane = smoothstep(0.0, mix(0.9, 0.3, lanes), c.y - c.x); // 0 on the boundary between cells
    return fade * (lane * (1.0 - 0.5 * c.x) - 0.4);
  }
  void main() {
    #include <logdepthbuf_fragment>
    float t = uTime;
    vec3 p = normalize(vDir);
    float pixel = length(fwidth(p)); // surface units per pixel
    float mu = clamp(dot(normalize(vNormalView), normalize(-vViewPos)), 0.0, 1.0);

    // Large-scale mottling, always visible; supergranulation and granulation as you zoom in.
    float mottle = fbm(p * 3.0 + vec3(0.0, 0.0, t * 0.02));
    float detail = 0.35 * cellLayer(p, 18.0, t * 0.08, pixel, 0.0) + 0.45 * cellLayer(p, 140.0, t * 0.3, pixel, 1.0);
    // A few faint spots: low-frequency noise peaks, kept to mid latitudes.
    float spotN = fbm(p * 5.0 + 11.0 + vec3(t * 0.004));
    float spot = smoothstep(0.42, 0.55, spotN) * (1.0 - smoothstep(0.3, 0.75, abs(p.y)));

    float heat = 0.86 + 0.1 * mottle + 0.2 * detail;
    heat *= 1.0 - 0.75 * spot;
    // Limb darkening (linear law, u ≈ 0.6 in the visible) and a redder limb.
    heat *= 1.0 - 0.5 * (1.0 - mu) * (1.0 - mu) - 0.15 * (1.0 - mu);
    vec3 cool = vec3(0.85, 0.32, 0.05), warm = vec3(1.0, 0.72, 0.30), hot = vec3(1.0, 0.97, 0.86);
    vec3 col = heat < 0.6 ? mix(cool, warm, smoothstep(0.2, 0.6, heat)) : mix(warm, hot, smoothstep(0.6, 1.0, heat));
    col *= 0.6 + 0.6 * heat;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const coronaVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec2 vUv;
  void main() {
    vUv = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const coronaFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform float uTime;
  uniform float uExtent; // plane half-size in solar radii
  varying vec2 vUv;
  ${NOISE}
  void main() {
    #include <logdepthbuf_fragment>
    float r = length(vUv) * uExtent; // in solar radii
    if (r < 0.98 || r > uExtent) discard;
    float ang = atan(vUv.y, vUv.x);
    vec2 a = vec2(cos(ang), sin(ang));
    float h = r - 1.0;
    // Streamers: angular structure, slowly evolving, stretched radially.
    float streak = fbm(vec3(a * 3.0, uTime * 0.03) + vec3(0.0, 0.0, h * 0.15));
    float streamers = exp(-h * (2.6 - 1.2 * streak)) * (0.55 + 0.45 * streak);
    // Filaments and flare-like brightenings close to the limb.
    float fil = fbm(vec3(a * 14.0, h * 5.0 - uTime * 0.25));
    float limb = exp(-h * 14.0) * smoothstep(0.1, 0.6, fil) * (0.6 + 0.4 * sin(uTime * 0.7 + ang * 3.0));
    float inner = smoothstep(0.98, 1.02, r);
    float edge = 1.0 - smoothstep(uExtent * 0.7, uExtent, r);
    float i = inner * edge * (0.55 * streamers + 0.9 * limb);
    vec3 col = mix(vec3(1.0, 0.55, 0.2), vec3(1.0, 0.85, 0.6), streamers);
    gl_FragColor = vec4(col * i, i);
  }
`;

export function makeSunSurfaceMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: surfaceVertex,
    fragmentShader: surfaceFragment,
  });
}

/** Camera-facing corona sheet through the Sun's centre; the disc in front hides its middle. */
export class SunCorona {
  readonly mesh: Mesh;
  private readonly material: ShaderMaterial;

  constructor(radiusKm: number, extentRadii = 3.2) {
    this.material = new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uExtent: { value: extentRadii } },
      vertexShader: coronaVertex,
      fragmentShader: coronaFragment,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: DoubleSide,
    });
    const size = 2 * radiusKm * extentRadii;
    this.mesh = new Mesh(new PlaneGeometry(size, size), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** Face the camera (the corona is a sheet, not a shell; its parent must be unrotated) and animate. */
  update(time: number, camera: PerspectiveCamera): void {
    this.material.uniforms.uTime.value = time;
    this.mesh.quaternion.copy(camera.quaternion);
  }
}
