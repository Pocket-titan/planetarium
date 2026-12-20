import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  LinearFilter,
  Mesh,
  Points,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
} from 'three';

/**
 * The background sky, infinitely far away: a sphere around the camera (which sits at the scene
 * origin) showing the Milky Way, plus every Hipparcos star brighter than Hp 8.5 (~57k) as a point
 * sized and coloured by its magnitude and B−V colour. Data from tools/build_sky.py.
 */

const RADIUS = 1e9; // km; well inside the far plane, far beyond anything else drawn
const EPS = (23.4392911 * Math.PI) / 180; // J2000 obliquity

const skyVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const skyFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform sampler2D tMap;
  uniform float uIntensity;
  uniform float uCosEps;
  uniform float uSinEps;
  varying vec3 vDir;
  void main() {
    #include <logdepthbuf_fragment>
    vec3 d = normalize(vDir);
    // Ecliptic → equatorial (rotate about x by the obliquity), then RA/Dec into the NASA map:
    // plate carrée, 0h at the centre, RA increasing to the left.
    vec3 q = vec3(d.x, uCosEps * d.y - uSinEps * d.z, uSinEps * d.y + uCosEps * d.z);
    float ra = atan(q.y, q.x);
    float dec = asin(clamp(q.z, -1.0, 1.0));
    vec2 uv = vec2(fract(0.5 - ra / 6.28318530718), 0.5 + dec / 3.14159265359);
    gl_FragColor = vec4(texture2D(tMap, uv).rgb * uIntensity, 1.0);
  }
`;

const starVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float aSize;
  attribute vec4 aColor;
  varying vec4 vColor;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize;
    vColor = aColor;
    #include <logdepthbuf_vertex>
  }
`;

const starFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  varying vec4 vColor;
  void main() {
    #include <logdepthbuf_fragment>
    vec2 c = gl_PointCoord - 0.5;
    float a = vColor.a * exp(-dot(c, c) * 14.0);
    gl_FragColor = vec4(vColor.rgb * a, a);
  }
`;

export class Sky {
  readonly milkyWay: Mesh;
  stars: Points | null = null;
  private readonly skyMaterial: ShaderMaterial;

  constructor(
    private readonly base: string,
    private readonly pixelRatio: number,
    /** Milky Way brightness (it is a backdrop, not the subject). */
    intensity = 1.0, // the map is stretched for display in tools/build_sky.py
  ) {
    this.skyMaterial = new ShaderMaterial({
      uniforms: { tMap: { value: null }, uIntensity: { value: 0 }, uCosEps: { value: Math.cos(EPS) }, uSinEps: { value: Math.sin(EPS) } },
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.milkyWay = new Mesh(new SphereGeometry(RADIUS, 64, 32), this.skyMaterial);
    this.milkyWay.frustumCulled = false;
    this.milkyWay.renderOrder = -3;
    this.milkyWay.visible = false;
    new TextureLoader().load(`${base}sky/milkyway.jpg`, (tex) => {
      tex.colorSpace = SRGBColorSpace;
      // No mipmaps: the u = 0/1 seam would otherwise pick the smallest mip in a one-pixel line.
      tex.generateMipmaps = false;
      tex.minFilter = LinearFilter;
      this.skyMaterial.uniforms.tMap.value = tex;
      this.skyMaterial.uniforms.uIntensity.value = intensity;
      this.milkyWay.visible = true;
    });
  }

  /** Download and build the star points; resolves with the Points object to add to the scene. */
  async loadStars(): Promise<Points> {
    const buf = await (await fetch(`${this.base}sky/stars.bin`)).arrayBuffer();
    const view = new DataView(buf);
    if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'STR1') throw new Error('stars.bin: bad magic');
    const n = view.getUint32(4, true);
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const color = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = 8 + i * 8;
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = (view.getInt16(o + 2 * k, true) / 32767) * RADIUS;
      const mag = view.getUint8(o + 6) / 20 - 2;
      const bvCode = view.getUint8(o + 7);
      // Flux relative to a 6th-magnitude star (naked-eye limit).
      const b = Math.pow(10, -0.4 * (mag - 6));
      size[i] = Math.min(6, 1.5 + 0.9 * Math.log2(1 + b)) * this.pixelRatio;
      const [r, g, bl] = bvToRgb(bvCode === 255 ? 0.6 : bvCode / 100 - 0.5);
      const alpha = Math.min(1, 0.12 + 0.55 * Math.sqrt(b));
      color.set([r, g, bl, alpha], i * 4);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    geometry.setAttribute('aSize', new BufferAttribute(size, 1));
    geometry.setAttribute('aColor', new BufferAttribute(color, 4));
    const stars = new Points(
      geometry,
      // Not `transparent`: three draws transparent objects after all opaque ones, and with no depth
      // test the stars would then paint over the planets. Additive blending works without it.
      new ShaderMaterial({ vertexShader: starVertex, fragmentShader: starFragment, transparent: false, depthTest: false, depthWrite: false, blending: AdditiveBlending }),
    );
    stars.frustumCulled = false;
    stars.renderOrder = -2;
    this.stars = stars;
    return stars;
  }
}

/**
 * B−V colour index → display RGB: temperature from Ballesteros (2012), then a blackbody colour
 * approximation, desaturated, since stars look nearly white to the eye with only a hint of colour.
 */
function bvToRgb(bv: number): [number, number, number] {
  const t = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  const k = t / 100;
  let r: number, g: number, b: number;
  if (k <= 66) {
    r = 255;
    g = 99.47 * Math.log(k) - 161.12;
    b = k <= 19 ? 0 : 138.52 * Math.log(k - 10) - 305.04;
  } else {
    r = 329.7 * Math.pow(k - 60, -0.1332);
    g = 288.12 * Math.pow(k - 60, -0.0755);
    b = 255;
  }
  const c = [r, g, b].map((v) => Math.min(255, Math.max(0, v)) / 255);
  const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  return c.map((v) => l + (v - l) * 0.55) as [number, number, number];
}
