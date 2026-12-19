import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  LineBasicMaterial,
  Line,
  Mesh,
  MeshBasicMaterial,
  ShaderMaterial,
  MeshStandardMaterial,
  type PerspectiveCamera,
  Matrix4,
  RingGeometry,
  Sphere,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { BodyDef } from '../ephemeris/bodies';
import type { Orientation, State } from '../ephemeris/types';
import { DEG } from '../math/constants';
import { osculatingEllipse } from '../math/kepler';
import { makeSunSurfaceMaterial, SunCorona } from './sunMaterial';
import { hasDetails, type Lighting, PlanetDetails } from './planetDetails';

const ORBIT_MAX_POINTS = 1024;
/** Render layer for depth-only copies of the spheres, used to hide the asteroid glow behind bodies. */
export const OCCLUDER_LAYER = 1;
const DEPTH_ONLY = new MeshBasicMaterial({ colorWrite: false });
const _basis = new Matrix4();
const _east = new Vector3();
const _zAxis = new Vector3();
const _relPos = new Vector3();
const _relVel = new Vector3();

export interface BodyFrame {
  state: State;
  /** Parent's heliocentric state (Sun = zeros). */
  parentState: State;
  orientation: Orientation;
  /** Current floating origin (world km). */
  origin: Vector3;
  /** The Sun's heliocentric position (for lighting details). */
  sunPos: Vector3;
}

/**
 * Everything drawn for one body. `root` sits at (body − origin) in scene space, which is the
 * floating origin: positions are subtracted in float64 on the CPU, so the GPU only ever sees
 * small numbers near the camera.
 */
export class BodyView {
  readonly root = new Group();
  /** Rotates with the body (pole + spin); holds the sphere and rings. */
  readonly oriented = new Group();
  readonly label: CSS2DObject;
  readonly labelEl: HTMLDivElement;
  private readonly dotEl: HTMLSpanElement;
  private readonly orbit: Line | null = null;
  private readonly orbitPositions: Float32Array | null = null;
  private readonly orbitMaterial: LineBasicMaterial | null = null;

  /** The Sun's animated corona (null for every other body). */
  private readonly corona: SunCorona | null = null;
  private readonly sunMaterial: ShaderMaterial | null = null;

  /** Night lights, clouds, atmosphere rims, ring shadows (see planetDetails.ts). */
  private readonly details: PlanetDetails | null = null;
  private readonly lighting: Lighting = { sunDir: new Vector3(1, 0, 0), center: new Vector3(), north: new Vector3(0, 0, 1) };

  /** Starts the texture download (set until it has been called). */
  private loadTexture: (() => void) | null = null;

  /** Projected radius of the sphere in pixels, updated each frame. */
  pixelRadius = 0;
  /** Distance from camera in km, updated each frame. */
  cameraDistance = 0;

  constructor(
    readonly def: BodyDef,
    onSelect: (def: BodyDef) => void,
  ) {
    const color = new Color(def.color);
    const isSun = def.id === 'sun';

    const geometry = new SphereGeometry(def.radiusKm, 96, 48);
    if (isSun) this.sunMaterial = makeSunSurfaceMaterial();
    const material = isSun
      ? this.sunMaterial!
      : new MeshStandardMaterial({ color: def.texture ? 0xffffff : color, roughness: 1, metalness: 0 });
    if (def.texture && material instanceof MeshStandardMaterial) {
      this.loadTexture = () => {
        this.loadTexture = null;
        if (def.shape) void applyShape(geometry, def.shape);
        new TextureLoader().load(def.texture!, (tex) => {
          tex.colorSpace = SRGBColorSpace;
          tex.anisotropy = 8;
          material.map = tex;
          material.color.setScalar(def.brightness ?? 1);
          material.needsUpdate = true;
        });
      };
      // Planets load straight away; moons once they are big enough on screen to show it.
      if (!def.lazyTexture) this.loadTexture();
      else material.color.set(color);
    }
    const mesh = new Mesh(geometry, material);
    mesh.name = def.name;
    this.oriented.add(mesh);
    const occluder = new Mesh(geometry, DEPTH_ONLY);
    occluder.layers.set(OCCLUDER_LAYER);
    this.oriented.add(occluder);
    this.root.add(this.oriented);

    if (isSun) {
      this.root.add(makeGlow(def.radiusKm));
      this.corona = new SunCorona(def.radiusKm);
      this.root.add(this.corona.mesh); // in root, not `oriented`: it turns to face the camera
    }
    const rings = def.rings ? makeRings(def.rings.innerKm, def.rings.outerKm, color) : null;
    if (rings) this.oriented.add(rings);
    if (!isSun && hasDetails(def.id, !!rings)) {
      this.details = new PlanetDetails(
        def.id,
        def.radiusKm,
        mesh as Mesh<SphereGeometry, MeshStandardMaterial>,
        this.oriented,
        this.lighting,
        import.meta.env.BASE_URL,
        rings && def.rings ? { mesh: rings, innerKm: def.rings.innerKm, outerKm: def.rings.outerKm } : null,
      );
    }

    if (def.parent) {
      this.orbitPositions = new Float32Array(ORBIT_MAX_POINTS * 3);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(this.orbitPositions, 3));
      g.boundingSphere = new Sphere(new Vector3(), 1e12);
      this.orbitMaterial = new LineBasicMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false });
      this.orbit = new Line(g, this.orbitMaterial);
      this.orbit.frustumCulled = false;
      this.root.add(this.orbit);
    }

    this.labelEl = document.createElement('div');
    this.labelEl.className = 'body-label';
    this.dotEl = document.createElement('span');
    this.dotEl.className = 'dot';
    this.dotEl.style.background = def.color;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = def.name;
    this.labelEl.append(this.dotEl, name);
    this.labelEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onSelect(def);
    });
    this.label = new CSS2DObject(this.labelEl);
    this.label.center.set(0, 0.5);
    this.root.add(this.label);
  }

  update(frame: BodyFrame, camera: PerspectiveCamera, viewportHeight: number): void {
    const { state, parentState, orientation, origin, sunPos } = frame;
    this.root.position.subVectors(state.pos, origin);
    if (this.details) {
      this.lighting.sunDir.subVectors(sunPos, state.pos).normalize();
      this.lighting.center.copy(this.root.position);
      this.lighting.north.copy(orientation.north);
    }

    // three.js spheres: local +Y = north pole, +X = 0° longitude, −Z = 90°E (equirectangular UVs).
    _east.crossVectors(orientation.north, orientation.meridian);
    _zAxis.copy(_east).negate();
    _basis.makeBasis(orientation.meridian, orientation.north, _zAxis);
    this.oriented.quaternion.setFromRotationMatrix(_basis);

    if (this.orbit && this.orbitPositions) {
      _relPos.subVectors(state.pos, parentState.pos);
      _relVel.subVectors(state.vel, parentState.vel);
      const n = osculatingEllipse(_relPos, _relVel, this.def.muKm3s2, this.orbitPositions);
      this.orbit.visible = n > 1;
      this.orbit.geometry.setDrawRange(0, n);
      (this.orbit.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    }

    this.cameraDistance = camera.position.distanceTo(this.root.position);
    const fovScale = Math.tan((camera.fov * DEG) / 2);
    this.pixelRadius = (this.def.radiusKm / Math.max(this.cameraDistance, 1e-9) / fovScale) * (viewportHeight / 2);
    // Once the sphere is a few pixels wide the marker dot only gets in the way.
    this.dotEl.style.visibility = this.pixelRadius > 3 ? 'hidden' : 'visible';
    if (this.loadTexture && this.pixelRadius > 6) this.loadTexture();
    this.details?.update(this.pixelRadius);
    if (this.corona && this.sunMaterial) {
      const t = performance.now() / 1000;
      this.sunMaterial.uniforms.uTime.value = t;
      this.corona.update(t, camera);
    }
  }

  setLabelVisible(visible: boolean): void {
    // CSS2DRenderer owns style.display (frustum culling), so toggle the object instead.
    this.label.visible = visible;
  }

  setOrbitVisible(visible: boolean): void {
    if (this.orbit) this.orbit.visible = this.orbit.visible && visible;
  }

  setFocused(focused: boolean): void {
    this.labelEl.classList.toggle('focused', focused);
    if (this.orbitMaterial) this.orbitMaterial.opacity = focused ? 0.8 : 0.45;
  }
}

function makeGlow(radiusKm: number): Sprite {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,240,200,1)');
  g.addColorStop(0.12, 'rgba(255,220,150,0.8)');
  g.addColorStop(0.3, 'rgba(255,180,90,0.25)');
  g.addColorStop(1, 'rgba(255,150,50,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const sprite = new Sprite(
    new SpriteMaterial({ map: new CanvasTexture(canvas), blending: AdditiveBlending, depthWrite: false, transparent: true }),
  );
  sprite.scale.setScalar(radiusKm * 9);
  return sprite;
}

/** Ring in the body's equatorial plane, with radial banding from a 1-D canvas texture. */
function makeRings(innerKm: number, outerKm: number, tint: Color): Mesh {
  const geometry = new RingGeometry(innerKm, outerKm, 256, 1);
  // Remap UVs so u = radial fraction, letting a 1-D texture provide the bands.
  const pos = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - innerKm) / (outerKm - innerKm), 0.5);
  }
  geometry.rotateX(-Math.PI / 2); // ring normal → local +Y = body's north pole

  const w = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = 1;
  const ctx = canvas.getContext('2d')!;
  for (let x = 0; x < w; x++) {
    const f = x / w;
    // Rough C ring / B ring / Cassini division / A ring / Encke gap profile.
    let a = f < 0.22 ? 0.25 : f < 0.55 ? 0.9 : f < 0.6 ? 0.05 : f < 0.93 ? 0.7 : 0.4;
    if (f > 0.88 && f < 0.89) a = 0.05;
    a *= 0.85 + 0.15 * Math.sin(x * 1.7) * Math.sin(x * 0.31);
    ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
    ctx.fillRect(x, 0, 1, 1);
  }
  const material = new MeshStandardMaterial({
    map: new CanvasTexture(canvas),
    color: tint,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    roughness: 1,
    metalness: 0,
  });
  return new Mesh(geometry, material);
}

/**
 * Deform a sphere into a shape model: `url` holds a lat/lon grid of radii (km) in the body-fixed
 * frame (+X prime meridian, +Z north, east longitude). Sphere vertices keep their UVs, so the
 * equirectangular texture still maps by latitude and longitude.
 */
async function applyShape(geometry: SphereGeometry, url: string): Promise<void> {
  let grid: { latStepDeg: number; lat0: number; lon0: number; radiiKm: number[][] };
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    grid = await res.json();
  } catch (err) {
    console.warn('[shape]', url, err);
    return;
  }
  const { latStepDeg: step, lat0, lon0, radiiKm: R } = grid;
  const rows = R.length, cols = R[0].length;
  const radius = (latDeg: number, lonDeg: number) => {
    const fy = Math.min(rows - 1.000001, Math.max(0, (latDeg - lat0) / step));
    const fx = Math.min(cols - 1.000001, Math.max(0, (lonDeg - lon0) / step));
    const i = Math.floor(fy), j = Math.floor(fx), ty = fy - i, tx = fx - j;
    return (R[i][j] * (1 - tx) + R[i][j + 1] * tx) * (1 - ty) + (R[i + 1][j] * (1 - tx) + R[i + 1][j + 1] * tx) * ty;
  };
  const pos = geometry.getAttribute('position') as BufferAttribute;
  const v = new Vector3();
  for (let k = 0; k < pos.count; k++) {
    v.fromBufferAttribute(pos, k).normalize();
    // three.js sphere axes: +Y north, +X 0° longitude, −Z 90°E.
    const lat = Math.asin(Math.max(-1, Math.min(1, v.y))) / DEG;
    const lon = Math.atan2(-v.z, v.x) / DEG;
    v.multiplyScalar(radius(lat, lon));
    pos.setXYZ(k, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
}
