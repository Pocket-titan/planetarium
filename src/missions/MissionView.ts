import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Sphere,
  Vector3,
} from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { osculatingEllipse } from '../math/kepler';
import type { CraftState, Trajectory } from './MissionCatalog';

export const MISSION_COLOR = '#ffb454';

const MAX_LOCAL = 4096;
/** Angle (rad) above which a path between two samples is subdivided along the two-body arc. */
const MAX_TURN = (1.5 * Math.PI) / 180;

/**
 * The selected mission: a marker on the craft, its cruise path around the Sun (all heliocentric
 * samples, built once) and, when it is near a planet or moon, its path about that body around
 * the current time. Nothing is drawn unless a mission is selected.
 */
export class MissionView {
  readonly root = new Group();
  private readonly label: CSS2DObject;
  private readonly nameEl: HTMLSpanElement;
  private cruise: LineSegments | null = null;
  private cruiseWorld = new Float64Array(0);
  private readonly local: Line;
  private readonly localPos = new Float32Array(MAX_LOCAL * 3);
  private localKey = '';
  private traj: Trajectory | null = null;
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  constructor(onLabelClick: () => void) {
    const el = document.createElement('div');
    el.className = 'body-label mission-label focused';
    const dot = document.createElement('span');
    dot.className = 'dot diamond';
    dot.style.background = MISSION_COLOR;
    this.nameEl = document.createElement('span');
    this.nameEl.className = 'name';
    el.append(dot, this.nameEl);
    el.addEventListener('click', onLabelClick);
    this.label = new CSS2DObject(el);
    this.label.center.set(0, 0.5);
    this.root.add(this.label);

    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.localPos, 3));
    g.boundingSphere = new Sphere(new Vector3(), 1e12);
    this.local = new Line(g, new LineBasicMaterial({ color: MISSION_COLOR, transparent: true, opacity: 0.9, depthWrite: false }));
    this.local.frustumCulled = false;
    this.root.add(this.local);
    this.hide();
  }

  show(name: string, traj: Trajectory | null): void {
    this.nameEl.textContent = name;
    this.traj = traj;
    this.localKey = '';
    if (this.cruise) {
      this.root.remove(this.cruise);
      this.cruise.geometry.dispose();
      this.cruise = null;
    }
    if (traj) this.buildCruise(traj);
    this.root.visible = true;
  }

  hide(): void {
    this.root.visible = false;
    this.traj = null;
  }

  /** Heliocentric samples as line segments, subdivided along the two-body arc where they turn fast (perihelia). */
  private buildCruise(traj: Trajectory): void {
    const pts: number[] = [];
    const a = new Vector3(), b = new Vector3(), p = new Vector3();
    for (let k = 0; k + 1 < traj.count; k++) {
      if (traj.centerId(k) !== 10 || traj.centerId(k + 1) !== 10) continue;
      const dt = traj.t[k + 1] - traj.t[k];
      if (dt > 3) continue; // a gap: the craft was near a planet in between
      traj.sample(k, a);
      traj.sample(k + 1, b);
      const turn = a.angleTo(b);
      const n = Math.min(64, Math.max(1, Math.ceil(turn / MAX_TURN)));
      let prev = a.clone();
      for (let j = 1; j <= n; j++) {
        if (j === n) p.copy(b);
        else traj.propagateSample(k, (dt * j) / n, p);
        pts.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
        prev = p.clone();
      }
    }
    this.cruiseWorld = new Float64Array(pts);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pts.length), 3));
    g.boundingSphere = new Sphere(new Vector3(), 1e12);
    this.cruise = new LineSegments(g, new LineBasicMaterial({ color: MISSION_COLOR, transparent: true, opacity: 0.45, depthWrite: false }));
    this.cruise.frustumCulled = false;
    this.root.add(this.cruise);
  }

  /**
   * @param s the craft's current state (relative to its centre)
   * @param centerScene the centre body's position relative to the floating origin
   * @param origin floating origin (world km; the world frame is heliocentric)
   */
  update(tDays: number, s: CraftState | null, centerScene: Vector3, origin: Vector3): void {
    if (!this.root.visible) return;
    // Cruise path, re-expressed relative to the floating origin (float64 → float32).
    if (this.cruise) {
      const attr = this.cruise.geometry.getAttribute('position') as BufferAttribute;
      const P = attr.array as Float32Array, W = this.cruiseWorld;
      for (let i = 0; i < W.length; i += 3) {
        P[i] = W[i] - origin.x;
        P[i + 1] = W[i + 1] - origin.y;
        P[i + 2] = W[i + 2] - origin.z;
      }
      attr.needsUpdate = true;
    }
    if (!s || !this.traj) {
      this.label.visible = false;
      this.local.visible = false;
      return;
    }
    // Marker.
    const craft = this.tmp.copy(centerScene).add(s.rel);
    this.label.position.copy(craft);
    this.label.visible = true;
    // Local path about a planet or moon.
    this.local.visible = s.centerId !== 10;
    if (this.local.visible) this.updateLocal(tDays, s, centerScene, craft);
  }

  private updateLocal(tDays: number, s: CraftState, centerScene: Vector3, craft: Vector3): void {
    const traj = this.traj!;
    const mu = traj.gm(s.centerId);
    const r = s.rel.length();
    const energy = s.vel.lengthSq() / 2 - mu / r;
    const a = energy < 0 ? -mu / (2 * energy) : Infinity;
    const periodDays = Number.isFinite(a) ? (2 * Math.PI * Math.sqrt((a * a * a) / mu)) / 86400 : Infinity;
    const g = this.local.geometry;
    if (periodDays < 2) {
      // A tight orbit (e.g. around Mars or the Moon): the osculating ellipse, drawn through the craft.
      const n = osculatingEllipse(s.rel, s.vel, mu, this.localPos);
      this.local.position.copy(craft);
      g.setDrawRange(0, n);
      (g.getAttribute('position') as BufferAttribute).needsUpdate = true;
      this.localKey = '';
      return;
    }
    // Longer orbits and flybys: the sampled path around now, about the centre's current position.
    const half = Math.min(Number.isFinite(periodDays) ? periodDays / 2 : 4, 30);
    const k = traj.nearest(tDays);
    const key = `${k}:${s.centerId}:${Math.round(half)}`;
    this.local.position.copy(centerScene);
    if (key === this.localKey) return;
    this.localKey = key;
    let lo = k, hi = k;
    while (lo > 0 && traj.centerId(lo - 1) === s.centerId && traj.t[k] - traj.t[lo - 1] <= half) lo--;
    while (hi + 1 < traj.count && traj.centerId(hi + 1) === s.centerId && traj.t[hi + 1] - traj.t[k] <= half) hi++;
    let n = 0;
    const p = this.tmp2;
    const write = (v: Vector3) => {
      if (n >= MAX_LOCAL) return;
      this.localPos[3 * n] = v.x;
      this.localPos[3 * n + 1] = v.y;
      this.localPos[3 * n + 2] = v.z;
      n++;
    };
    const b = new Vector3();
    for (let i = lo; i <= hi; i++) {
      traj.sample(i, p);
      write(p);
      if (i === hi) break;
      traj.sample(i + 1, b);
      const steps = Math.min(32, Math.max(1, Math.ceil(p.angleTo(b) / MAX_TURN)));
      const dt = traj.t[i + 1] - traj.t[i];
      for (let j = 1; j < steps; j++) write(traj.propagateSample(i, (dt * j) / steps, p));
    }
    g.setDrawRange(0, n);
    (g.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }
}
