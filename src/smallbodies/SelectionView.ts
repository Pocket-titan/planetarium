import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Line,
  LineBasicMaterial,
  Sphere,
  Vector3,
} from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

const MAX_POINTS = 1024;

/**
 * Writes the orbit path into `out` (xyz triplets, in km, relative to the body's current
 * position) and returns the number of points written.
 */
export type PathFiller = (out: Float32Array) => number;

/** Marker, label and orbit path for the selected small object (asteroid, comet, satellite). */
export class SelectionView {
  readonly root = new Group();
  private readonly label: CSS2DObject;
  private readonly nameEl: HTMLSpanElement;
  private readonly dotEl: HTMLSpanElement;
  private readonly positions = new Float32Array(MAX_POINTS * 3);
  private readonly path: Line;
  private readonly material = new LineBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false });
  private active = false;

  constructor() {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.positions, 3));
    g.boundingSphere = new Sphere(new Vector3(), 1e12);
    this.path = new Line(g, this.material);
    this.path.frustumCulled = false;
    this.root.add(this.path);

    const labelEl = document.createElement('div');
    labelEl.className = 'body-label selection-label focused';
    this.dotEl = document.createElement('span');
    this.dotEl.className = 'dot ring';
    this.nameEl = document.createElement('span');
    this.nameEl.className = 'name';
    labelEl.append(this.dotEl, this.nameEl);
    this.label = new CSS2DObject(labelEl);
    this.label.center.set(0, 0.5);
    this.root.add(this.label);
    this.hide();
  }

  get visible(): boolean {
    return this.active;
  }

  show(color: string, name: string): void {
    this.material.color = new Color(color);
    this.dotEl.style.borderColor = color;
    this.nameEl.textContent = name;
    this.active = this.root.visible = this.label.visible = true;
  }

  setName(name: string): void {
    this.nameEl.textContent = name;
  }

  hide(): void {
    // CSS2DRenderer checks the label object itself, not its parents.
    this.active = this.root.visible = this.label.visible = false;
  }

  /**
   * @param bodyMinusOrigin body position relative to the floating origin (km)
   * @param fill writes the orbit path, or null to hide the path
   */
  update(bodyMinusOrigin: Vector3, fill: PathFiller | null): void {
    if (!this.active) return;
    this.root.position.copy(bodyMinusOrigin);
    const n = fill ? fill(this.positions.subarray(0, MAX_POINTS * 3)) : 0;
    this.path.visible = n > 1;
    this.path.geometry.setDrawRange(0, n);
    (this.path.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }
}

export const SELECTION_PATH_POINTS = MAX_POINTS;
