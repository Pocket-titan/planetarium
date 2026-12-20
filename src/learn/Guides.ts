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
  varying vec2 vLocal;
  void main() {
    #include <logdepthbuf_fragment>
    float r = length(vLocal) / uAu;
    float fill = 0.05 * (1.0 - smoothstep(${PLANE_RADIUS_AU * 0.6}.0, ${PLANE_RADIUS_AU}.0, r));
    // Faint distance circles: every AU out to 5, then every 10 AU.
    float ring = r < 5.5 ? floor(r + 0.5) : floor(r / 10.0 + 0.5) * 10.0;
    float w = fwidth(r) * 1.2;
    float line = ring > 0.0 ? 1.0 - smoothstep(0.0, w, abs(r - ring)) : 0.0;
    line *= 0.14 * (1.0 - smoothstep(${PLANE_RADIUS_AU * 0.6}.0, ${PLANE_RADIUS_AU}.0, r));
    float a = (fill + line) * uOpacity;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

/** A reference plane (disc through the Sun) with its axis and pole labels. */
class ReferencePlane {
  readonly group = new Group();
  private readonly disc: Mesh;
  private readonly axis: Line;
  private readonly north: CSS2DObject;
  private readonly south: CSS2DObject;
  private readonly normal: Vector3;

  constructor(color: string, normal: Vector3, northText: string, southText: string) {
    this.normal = normal.clone().normalize();
    const c = new Color(color);
    this.disc = new Mesh(
      new CircleGeometry(PLANE_RADIUS_AU * AU_KM, 256),
      new ShaderMaterial({
        uniforms: { uColor: { value: c }, uAu: { value: AU_KM }, uOpacity: { value: 1 } },
        vertexShader: planeVertex,
        fragmentShader: planeFragment,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
      }),
    );
    // Circle lies in local XY; turn local +Z onto the normal.
    this.disc.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), this.normal);
    this.disc.frustumCulled = false;
    this.disc.renderOrder = 4;
    const g = lineGeometry(2);
    this.axis = new Line(g, new LineBasicMaterial({ color: c, transparent: true, opacity: 0.55, depthWrite: false }));
    this.axis.frustumCulled = false;
    this.north = label(northText);
    this.south = label(southText);
    this.north.element.style.color = color;
    this.south.element.style.color = color;
    this.group.add(this.disc, this.axis, this.north, this.south);
  }

  update(center: Vector3, axisHalfKm: number): void {
    this.disc.position.copy(center);
    const p = this.axis.geometry.getAttribute('position') as BufferAttribute;
    const n = this.normal;
    p.setXYZ(0, center.x - n.x * axisHalfKm, center.y - n.y * axisHalfKm, center.z - n.z * axisHalfKm);
    p.setXYZ(1, center.x + n.x * axisHalfKm, center.y + n.y * axisHalfKm, center.z + n.z * axisHalfKm);
    p.needsUpdate = true;
    this.north.position.copy(n).multiplyScalar(axisHalfKm * 1.04).add(center);
    this.south.position.copy(n).multiplyScalar(-axisHalfKm * 1.04).add(center);
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }
}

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

export class Guides {
  readonly group = new Group();
  private readonly ecliptic = new ReferencePlane(ECLIPTIC_COLOR, new Vector3(0, 0, 1), 'Ecliptic north pole', 'Ecliptic south pole');
  private readonly earthAxis = new Group();
  private readonly axisLine: Line;
  private readonly eclNormal: LineSegments;
  private readonly axisN = label('N', 'guide-pole');
  private readonly axisS = label('S', 'guide-pole');
  private readonly shadows = new ShadowCones();
  private readonly align: Line;

  showEcliptic = false;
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
    for (const o of [this.axisLine, this.eclNormal, this.align]) {
      o.frustumCulled = false;
      o.renderOrder = 4;
    }
    this.group.add(this.ecliptic.group, this.earthAxis, this.shadows.group, this.align);
  }

  update(f: GuideFrame): void {
    const sun = new Vector3().subVectors(f.sun, f.origin);
    const earth = new Vector3().subVectors(f.earth, f.origin);
    const moon = new Vector3().subVectors(f.moon, f.origin);

    this.ecliptic.visible = this.showEcliptic;
    if (this.showEcliptic) this.ecliptic.update(sun, 3 * AU_KM);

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
