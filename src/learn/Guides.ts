import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  ShaderMaterial,
  Vector3,
} from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { AU_KM } from '../math/constants';

/**
 * Visual guides for learning: reference planes and axes, and per-event overlays (eclipse shadow
 * cones, alignment lines). Colours code the reference frame: ecliptic = blue, Earth's own axis =
 * warm white. Everything lives in scene space (world − floating origin), updated each frame.
 */

export const ECLIPTIC_COLOR = '#6f9dff';
const AXIS_COLOR = '#ffe2b8';
const PLANE_RADIUS_AU = 50;

export interface GuideFrame {
  origin: Vector3;
  sun: Vector3; // world km
  earth: Vector3;
  earthNorth: Vector3; // unit, world
  earthRadiusKm: number;
  moon: Vector3;
  moonRadiusKm: number;
  sunRadiusKm: number;
  /** Planet for the alignment overlay, world km. */
  planet: Vector3 | null;
}

export type Overlay = 'none' | 'solar-eclipse' | 'lunar-eclipse' | 'alignment' | 'apsis' | 'season';

function label(text: string, cls = ''): CSS2DObject {
  const el = document.createElement('div');
  el.className = `guide-label ${cls}`;
  el.textContent = text;
  const o = new CSS2DObject(el);
  o.center.set(0.5, 0.5);
  return o;
}

function lineGeometry(points: number): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(points * 3), 3));
  return g;
}

const planeVertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec2 vLocal;
  void main() {
    vLocal = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const planeFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uColor;
  uniform float uAu;
  uniform float uOpacity;
  uniform float uRings;
  varying vec2 vLocal;
  void main() {
    #include <logdepthbuf_fragment>
    float r = length(vLocal) / uAu;
    float fill = 0.06 * (1.0 - smoothstep(${PLANE_RADIUS_AU * 0.6}.0, ${PLANE_RADIUS_AU}.0, r));
    // Faint distance circles: every AU out to 5, then every 10 AU.
    float ring = r < 5.5 ? floor(r + 0.5) : floor(r / 10.0 + 0.5) * 10.0;
    float w = fwidth(r) * 1.2;
    float line = ring > 0.0 ? 1.0 - smoothstep(0.0, w, abs(r - ring)) : 0.0;
    line *= 0.14 * (1.0 - smoothstep(${PLANE_RADIUS_AU * 0.6}.0, ${PLANE_RADIUS_AU}.0, r));
    float a = (fill + line * uRings) * uOpacity;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

/** A reference plane (a faint disc with distance circles) and its axis, centred on a point. */
class ReferencePlane {
  readonly group = new Group();
  private readonly disc: Mesh;
  private readonly axis: Line;
  private readonly normal = new Vector3(0, 0, 1);
  private static readonly Z = new Vector3(0, 0, 1);

  /** `rings`: faint distance circles (AU) on the plane. */
  constructor(color: string, rings: boolean) {
    const c = new Color(color);
    this.disc = new Mesh(
      new CircleGeometry(PLANE_RADIUS_AU * AU_KM, 256),
      new ShaderMaterial({
        uniforms: { uColor: { value: c }, uAu: { value: AU_KM }, uOpacity: { value: 1 }, uRings: { value: rings ? 1 : 0 } },
        vertexShader: planeVertex,
        fragmentShader: planeFragment,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
      }),
    );
    this.disc.frustumCulled = false;
    this.disc.renderOrder = 4;
    this.axis = new Line(lineGeometry(2), new LineBasicMaterial({ color: c, transparent: true, opacity: 0.55, depthWrite: false }));
    this.axis.frustumCulled = false;
    this.group.add(this.disc, this.axis);
  }

  /** `normal` (unit, world) can change over time (precession). */
  update(center: Vector3, normal: Vector3, axisHalfKm: number): void {
    if (!this.normal.equals(normal)) {
      this.normal.copy(normal);
      this.disc.quaternion.setFromUnitVectors(ReferencePlane.Z, normal); // circle lies in local XY
    }
    this.disc.position.copy(center);
    const p = this.axis.geometry.getAttribute('position') as BufferAttribute;
    const n = this.normal;
    p.setXYZ(0, center.x - n.x * axisHalfKm, center.y - n.y * axisHalfKm, center.z - n.z * axisHalfKm);
    p.setXYZ(1, center.x + n.x * axisHalfKm, center.y + n.y * axisHalfKm, center.z + n.z * axisHalfKm);
    p.needsUpdate = true;
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }
}

/** Radius of the sky sphere the coordinate grids are drawn on (km, around the camera). */
const SKY_R = 1e11;

/**
 * A coordinate system drawn on the sky (directions, at infinity): its great circle, optional
 * latitude/longitude grid, and labelled points. Built in a local frame (x = longitude 0,
 * z = north pole) and turned into place each frame, so it can precess.
 */
class SkyFrame {
  readonly group = new Group();
  private readonly frame = new Group();
  private readonly basis = new Matrix4();

  constructor(color: string, opts: { grid?: { lonStepDeg: number; latStepDeg: number }; labels: { text: string; lonDeg: number; latDeg: number; cls?: string }[] }) {
    const c = new Color(color);
    const circle = (latDeg: number, lonFrom = 0, lonTo = 360, steps = 360): number[] => {
      const out: number[] = [];
      const lat = (latDeg * Math.PI) / 180;
      for (let i = 0; i < steps; i++) {
        for (const k of [i, i + 1]) {
          const lon = ((lonFrom + ((lonTo - lonFrom) * k) / steps) * Math.PI) / 180;
          out.push(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
        }
      }
      return out;
    };
    const meridian = (lonDeg: number): number[] => {
      const out: number[] = [];
      const lon = (lonDeg * Math.PI) / 180;
      const steps = 80;
      for (let i = 0; i < steps; i++) {
        for (const k of [i, i + 1]) {
          const lat = ((-80 + (160 * k) / steps) * Math.PI) / 180;
          out.push(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
        }
      }
      return out;
    };
    const segs = (pts: number[], strength: number) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pts.map((v) => v * SKY_R)), 3));
      // Drawn like the stars: in the opaque pass, before the bodies (which cover it), added light.
      const m = new LineBasicMaterial({ color: c.clone().multiplyScalar(strength), transparent: false, depthTest: false, depthWrite: false, blending: AdditiveBlending });
      const l = new LineSegments(g, m);
      l.frustumCulled = false;
      l.renderOrder = -1;
      return l;
    };
    this.frame.add(segs(circle(0), 0.75));
    if (opts.grid) {
      const pts: number[] = [];
      for (let lat = -90 + opts.grid.latStepDeg; lat < 90; lat += opts.grid.latStepDeg) if (lat !== 0) pts.push(...circle(lat));
      for (let lon = 0; lon < 360; lon += opts.grid.lonStepDeg) pts.push(...meridian(lon));
      this.frame.add(segs(pts, 0.28));
    }
    for (const l of opts.labels) {
      const o = label(l.text, l.cls);
      o.element.style.color = color;
      const lat = (l.latDeg * Math.PI) / 180, lon = (l.lonDeg * Math.PI) / 180;
      o.position.set(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)).multiplyScalar(SKY_R);
      this.frame.add(o);
    }
    this.group.add(this.frame);
  }

  /** x: direction of longitude 0, z: north pole (unit, world). The frame sits on the camera. */
  orient(x: Vector3, z: Vector3): void {
    const y = new Vector3().crossVectors(z, x);
    this.basis.makeBasis(x, y, z);
    this.frame.quaternion.setFromRotationMatrix(this.basis);
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }
}

/** Equatorial J2000 (RA, Dec in degrees) → unit vector in the J2000 ecliptic frame. */
function eqToEcl(raDeg: number, decDeg: number): Vector3 {
  const ra = (raDeg * Math.PI) / 180, dec = (decDeg * Math.PI) / 180;
  const e = (23.4392911 * Math.PI) / 180;
  const x = Math.cos(dec) * Math.cos(ra), y = Math.cos(dec) * Math.sin(ra), z = Math.sin(dec);
  return new Vector3(x, y * Math.cos(e) + z * Math.sin(e), -y * Math.sin(e) + z * Math.cos(e));
}

/** Galactic frame (IAU 1958, J2000 values): north galactic pole and the centre (l = 0, b = 0). */
const GAL_NORTH = eqToEcl(192.85948, 27.12825);
const GAL_CENTER = eqToEcl(266.405, -28.93617);
GAL_CENTER.addScaledVector(GAL_NORTH, -GAL_CENTER.dot(GAL_NORTH)).normalize();

/** Shadow cone (umbra) and frustum (penumbra) behind an occluding sphere. */
class ShadowCones {
  readonly group = new Group();
  private readonly umbra: Mesh;
  private readonly penumbra: Mesh;
  private static readonly SEG = 96;

  constructor() {
    const make = (opacity: number, color: string) => {
      const n = ShadowCones.SEG + 1;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(n * 2 * 3), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(n * 2 * 3), 3));
      const idx: number[] = [];
      for (let i = 0; i < ShadowCones.SEG; i++) idx.push(i, i + 1, n + i, i + 1, n + i + 1, n + i);
      g.setIndex(idx);
      const m = new Mesh(
        g,
        new ShaderMaterial({
          uniforms: { uColor: { value: new Color(color) }, uOpacity: { value: opacity } },
          vertexShader: /* glsl */ `
            #include <common>
            #include <logdepthbuf_pars_vertex>
            varying vec3 vN;
            varying vec3 vV;
            void main() {
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vN = normalize(normalMatrix * normal);
              vV = -mv.xyz;
              gl_Position = projectionMatrix * mv;
              #include <logdepthbuf_vertex>
            }`,
          fragmentShader: /* glsl */ `
            #include <logdepthbuf_pars_fragment>
            uniform vec3 uColor;
            uniform float uOpacity;
            varying vec3 vN;
            varying vec3 vV;
            void main() {
              #include <logdepthbuf_fragment>
              float edge = 1.0 - abs(dot(normalize(vN), normalize(vV)));
              float a = uOpacity * (0.35 + 0.65 * pow(edge, 3.0));
              gl_FragColor = vec4(uColor * a, a);
            }`,
          transparent: true,
          depthWrite: false,
          side: DoubleSide,
          blending: AdditiveBlending,
        }),
      );
      m.frustumCulled = false;
      m.renderOrder = 4;
      return m;
    };
    this.umbra = make(0.5, '#ffd0a8');
    this.penumbra = make(0.16, '#a8c0ff');
    this.group.add(this.umbra, this.penumbra);
  }

  /** Occluder at `o` (scene), Sun at `s` (scene); cones drawn to `lengthKm` behind the occluder. */
  update(o: Vector3, r: number, s: Vector3, sunR: number, lengthKm: number): void {
    const axis = new Vector3().subVectors(o, s);
    const D = axis.length();
    axis.divideScalar(D);
    const umbraLen = Math.min((r * D) / (sunR - r), lengthKm);
    // Frustum radii at the occluder and at the far end (small-angle tangents).
    this.fill(this.umbra, o, axis, r, umbraLen, r - (umbraLen * (sunR - r)) / D);
    this.fill(this.penumbra, o, axis, r, lengthKm, r + (lengthKm * (sunR + r)) / D);
  }

  private fill(mesh: Mesh, o: Vector3, axis: Vector3, r0: number, len: number, r1: number): void {
    const n = ShadowCones.SEG + 1;
    const p = mesh.geometry.getAttribute('position') as BufferAttribute;
    const nn = mesh.geometry.getAttribute('normal') as BufferAttribute;
    const a = Math.abs(axis.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    const u = new Vector3().crossVectors(axis, a).normalize();
    const v = new Vector3().crossVectors(axis, u);
    const dir = new Vector3();
    for (let i = 0; i < n; i++) {
      const t = (i / ShadowCones.SEG) * Math.PI * 2;
      dir.copy(u).multiplyScalar(Math.cos(t)).addScaledVector(v, Math.sin(t));
      p.setXYZ(i, o.x + dir.x * r0, o.y + dir.y * r0, o.z + dir.z * r0);
      p.setXYZ(n + i, o.x + axis.x * len + dir.x * r1, o.y + axis.y * len + dir.y * r1, o.z + axis.z * len + dir.z * r1);
      nn.setXYZ(i, dir.x, dir.y, dir.z);
      nn.setXYZ(n + i, dir.x, dir.y, dir.z);
    }
    p.needsUpdate = true;
    nn.needsUpdate = true;
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }
}

export const EQUATORIAL_COLOR = '#ffb454';
export const GALACTIC_COLOR = '#d78bff';

export class Guides {
  readonly group = new Group();
  private readonly ecliptic = new ReferencePlane(ECLIPTIC_COLOR, true);
  private readonly equatorial = new ReferencePlane(EQUATORIAL_COLOR, false);
  private readonly galactic = new ReferencePlane(GALACTIC_COLOR, false);
  private readonly eclipticSky = new SkyFrame(ECLIPTIC_COLOR, {
    labels: [
      { text: 'Ecliptic north pole', lonDeg: 0, latDeg: 90 },
      { text: 'Ecliptic south pole', lonDeg: 0, latDeg: -90 },
      { text: 'Ecliptic', lonDeg: 135, latDeg: 1.5 },
      { text: 'Ecliptic', lonDeg: 315, latDeg: 1.5 },
    ],
  });
  private readonly equatorialSky = new SkyFrame(EQUATORIAL_COLOR, {
    grid: { lonStepDeg: 30, latStepDeg: 30 },
    labels: [
      { text: 'North celestial pole', lonDeg: 0, latDeg: 90 },
      { text: 'South celestial pole', lonDeg: 0, latDeg: -90 },
      { text: '♈\uFE0E March equinox · RA 0h', lonDeg: 0, latDeg: 0, cls: 'guide-key' },
      { text: '6h', lonDeg: 90, latDeg: 0 },
      { text: '♎\uFE0E September equinox · 12h', lonDeg: 180, latDeg: 0, cls: 'guide-key' },
      { text: '18h', lonDeg: 270, latDeg: 0 },
      { text: 'Dec +30°', lonDeg: 45, latDeg: 30 },
      { text: 'Dec +60°', lonDeg: 45, latDeg: 60 },
      { text: 'Dec −30°', lonDeg: 45, latDeg: -30 },
      { text: 'Dec −60°', lonDeg: 45, latDeg: -60 },
      { text: 'Celestial equator', lonDeg: 135, latDeg: 1.5 },
    ],
  });
  private readonly galacticSky = new SkyFrame(GALACTIC_COLOR, {
    labels: [
      { text: 'Galactic centre', lonDeg: 0, latDeg: 0, cls: 'guide-key' },
      { text: 'Galactic north pole', lonDeg: 0, latDeg: 90 },
      { text: 'Galactic south pole', lonDeg: 0, latDeg: -90 },
      { text: 'Galactic equator', lonDeg: 120, latDeg: 1.5 },
    ],
  });
  /** Where the ecliptic and the (Earth-centred) equatorial plane cross: the line of equinoxes. */
  private readonly equinoxLine: Line;
  private readonly equinoxLabels = [label('♈\uFE0E March equinox direction', 'guide-key'), label('♎\uFE0E September equinox direction', 'guide-key')];
  private readonly polaris = label('Polaris', 'guide-star');
  private readonly earthAxis = new Group();
  private readonly axisLine: Line;
  private readonly eclNormal: LineSegments;
  private readonly axisN = label('N', 'guide-pole');
  private readonly axisS = label('S', 'guide-pole');
  private readonly shadows = new ShadowCones();
  private readonly align: Line;

  showEcliptic = false;
  showEquatorial = false;
  showGalactic = false;
  showEarthAxis = false;
  overlay: Overlay = 'none';

  constructor() {
    this.axisLine = new Line(lineGeometry(2), new LineBasicMaterial({ color: AXIS_COLOR, transparent: true, opacity: 0.9, depthWrite: false }));
    // Dashed reference: the ecliptic's north direction through Earth's centre (23.4° from the axis).
    const dashes = 14;
    this.eclNormal = new LineSegments(lineGeometry(dashes * 2), new LineBasicMaterial({ color: ECLIPTIC_COLOR, transparent: true, opacity: 0.8, depthWrite: false }));
    this.axisN.element.style.color = AXIS_COLOR;
    this.axisS.element.style.color = AXIS_COLOR;
    this.earthAxis.add(this.axisLine, this.eclNormal, this.axisN, this.axisS);
    this.align = new Line(lineGeometry(3), new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.45, depthWrite: false }));
    this.equinoxLine = new Line(lineGeometry(2), new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.6, depthWrite: false }));
    for (const o of [this.axisLine, this.eclNormal, this.align, this.equinoxLine]) {
      o.frustumCulled = false;
      o.renderOrder = 4;
    }
    this.polaris.element.style.color = EQUATORIAL_COLOR;
    this.polaris.position.copy(eqToEcl(37.954, 89.264)).multiplyScalar(SKY_R);
    this.galacticSky.orient(GAL_CENTER, GAL_NORTH);
    this.eclipticSky.orient(new Vector3(1, 0, 0), new Vector3(0, 0, 1));
    this.group.add(
      this.ecliptic.group, this.equatorial.group, this.galactic.group,
      this.eclipticSky.group, this.equatorialSky.group, this.galacticSky.group,
      this.equinoxLine, ...this.equinoxLabels, this.polaris,
      this.earthAxis, this.shadows.group, this.align,
    );
  }

  update(f: GuideFrame): void {
    const sun = new Vector3().subVectors(f.sun, f.origin);
    const earth = new Vector3().subVectors(f.earth, f.origin);
    const moon = new Vector3().subVectors(f.moon, f.origin);
    const Z = new Vector3(0, 0, 1);
    // Equatorial frame of date: Earth's axis (precessing) and the March equinox direction, where
    // the celestial equator crosses the ecliptic going north.
    const pole = f.earthNorth;
    const equinox = new Vector3().crossVectors(pole, Z).normalize(); // +x at J2000

    this.ecliptic.visible = this.eclipticSky.visible = this.showEcliptic;
    if (this.showEcliptic) this.ecliptic.update(sun, Z, 3 * AU_KM);
    this.equatorial.visible = this.equatorialSky.visible = this.polaris.visible = this.showEquatorial;
    if (this.showEquatorial) {
      this.equatorial.update(earth, pole, 3 * AU_KM); // Earth's equator, extended
      this.equatorialSky.orient(equinox, pole);
    }
    this.galactic.visible = this.galacticSky.visible = this.showGalactic;
    if (this.showGalactic) this.galactic.update(sun, GAL_NORTH, 3 * AU_KM);

    const both = this.showEcliptic && this.showEquatorial;
    this.equinoxLine.visible = both;
    for (const l of this.equinoxLabels) l.visible = both;
    if (both) {
      const L = 2.2 * AU_KM;
      const p = this.equinoxLine.geometry.getAttribute('position') as BufferAttribute;
      p.setXYZ(0, earth.x - equinox.x * L, earth.y - equinox.y * L, earth.z - equinox.z * L);
      p.setXYZ(1, earth.x + equinox.x * L, earth.y + equinox.y * L, earth.z + equinox.z * L);
      p.needsUpdate = true;
      this.equinoxLabels[0].position.copy(equinox).multiplyScalar(L * 1.05).add(earth);
      this.equinoxLabels[1].position.copy(equinox).multiplyScalar(-L * 1.05).add(earth);
    }

    const axisOn = this.showEarthAxis || this.overlay === 'season';
    this.earthAxis.visible = axisOn;
    if (axisOn) {
      const L = f.earthRadiusKm * 1.9;
      const n = f.earthNorth;
      const p = this.axisLine.geometry.getAttribute('position') as BufferAttribute;
      p.setXYZ(0, earth.x - n.x * L, earth.y - n.y * L, earth.z - n.z * L);
      p.setXYZ(1, earth.x + n.x * L, earth.y + n.y * L, earth.z + n.z * L);
      p.needsUpdate = true;
      this.axisN.position.copy(n).multiplyScalar(L * 1.08).add(earth);
      this.axisS.position.copy(n).multiplyScalar(-L * 1.08).add(earth);
      const q = this.eclNormal.geometry.getAttribute('position') as BufferAttribute;
      const dashes = q.count / 2;
      for (let i = 0; i < dashes; i++) {
        const a = -L + (2 * L * i) / dashes;
        const b = a + (L * 2) / dashes / 2;
        q.setXYZ(2 * i, earth.x, earth.y, earth.z + a);
        q.setXYZ(2 * i + 1, earth.x, earth.y, earth.z + b);
      }
      q.needsUpdate = true;
    }

    const solar = this.overlay === 'solar-eclipse';
    const lunar = this.overlay === 'lunar-eclipse';
    this.shadows.visible = solar || lunar;
    if (solar) this.shadows.update(moon, f.moonRadiusKm, sun, f.sunRadiusKm, moon.distanceTo(earth) * 1.1);
    if (lunar) this.shadows.update(earth, f.earthRadiusKm, sun, f.sunRadiusKm, moon.distanceTo(earth) * 1.25);

    const line = this.overlay === 'alignment' || this.overlay === 'apsis';
    this.align.visible = line;
    if (line) {
      const end = this.overlay === 'apsis' || !f.planet ? earth : new Vector3().subVectors(f.planet, f.origin);
      // Sun → Earth → planet (or Sun → planet → Earth): one line through all three, a little beyond.
      const far = end.distanceTo(sun) >= earth.distanceTo(sun) ? end : earth;
      const tip = new Vector3().subVectors(far, sun).multiplyScalar(1.08).add(sun);
      const p = this.align.geometry.getAttribute('position') as BufferAttribute;
      p.setXYZ(0, sun.x, sun.y, sun.z);
      p.setXYZ(1, far.x, far.y, far.z);
      p.setXYZ(2, tip.x, tip.y, tip.z);
      p.needsUpdate = true;
    }
  }
}
