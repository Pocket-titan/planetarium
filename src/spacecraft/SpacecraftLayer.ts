import { Group, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

export interface Craft {
  slug: string;
  name: string;
  color: string;
  description: string;
  /** TDB days past J2000. */
  t0: number;
  t1: number;
  /** Records [t, x, y, z, vx, vy, vz]: heliocentric J2000 ecliptic, km and km/s. */
  data: Float64Array;
}

interface CraftView {
  label: CSS2DObject;
  labelEl: HTMLDivElement;
}

const REC = 7;
const DAY_S = 86400;

/**
 * Spacecraft trajectories from JPL Horizons, interpolated with cubic Hermite splines.
 * Each craft is shown as a label (click to select) while it is in flight; trajectories are not drawn.
 */
export class SpacecraftLayer {
  readonly group = new Group();
  craft: Craft[] = [];
  error: string | null = null;
  private views: CraftView[] = [];
  private readonly tmp = new Vector3();
  private readonly tmpV = new Vector3();

  constructor(private readonly baseUrl: string) {}

  async load(onSelect: (index: number) => void): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/manifest.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = (await res.json()) as { craft: Omit<Craft, 'data'>[] & { file: string }[] };
      const list = manifest.craft as (Omit<Craft, 'data'> & { file: string })[];
      const buffers = await Promise.all(list.map((c) => fetch(`${this.baseUrl}/${c.file}`).then((r) => r.arrayBuffer())));
      this.craft = list.map((c, i) => ({ ...c, data: new Float64Array(buffers[i]) }));
    } catch (err) {
      this.error = 'Spacecraft trajectories not built (npm run data:spacecraft).';
      console.warn('[spacecraft]', err);
      return;
    }
    this.craft.forEach((c, i) => this.views.push(this.makeView(c, i, onSelect)));
  }

  private makeView(c: Craft, index: number, onSelect: (index: number) => void): CraftView {
    const labelEl = document.createElement('div');
    labelEl.className = 'body-label craft-label';
    const dot = document.createElement('span');
    dot.className = 'dot diamond';
    dot.style.background = c.color;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = c.name;
    labelEl.append(dot, name);
    labelEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onSelect(index);
    });
    const label = new CSS2DObject(labelEl);
    label.center.set(0, 0.5);
    this.group.add(label);
    return { label, labelEl };
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
    for (const view of this.views) view.label.visible = v && view.label.visible;
  }

  /** Index of the record at or before t (binary search), or −1 outside the span. */
  private recordAt(c: Craft, t: number): number {
    const n = c.data.length / REC;
    if (t < c.data[0] || t > c.data[(n - 1) * REC]) return -1;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c.data[mid * REC] <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Heliocentric state (km, km/s) at TDB days past J2000; false outside the trajectory. */
  state(index: number, tdbDays: number, pos: Vector3, vel?: Vector3): boolean {
    const c = this.craft[index];
    if (!c) return false;
    const k = this.recordAt(c, tdbDays);
    if (k < 0) return false;
    const d = c.data;
    const a = k * REC, b = Math.min(k + 1, d.length / REC - 1) * REC;
    const H = (d[b] - d[a]) * DAY_S;
    if (H <= 0) {
      pos.set(d[a + 1], d[a + 2], d[a + 3]);
      vel?.set(d[a + 4], d[a + 5], d[a + 6]);
      return true;
    }
    const s = ((tdbDays - d[a]) * DAY_S) / H;
    const s2 = s * s, s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
    pos.set(
      h00 * d[a + 1] + h10 * H * d[a + 4] + h01 * d[b + 1] + h11 * H * d[b + 4],
      h00 * d[a + 2] + h10 * H * d[a + 5] + h01 * d[b + 2] + h11 * H * d[b + 5],
      h00 * d[a + 3] + h10 * H * d[a + 6] + h01 * d[b + 3] + h11 * H * d[b + 6],
    );
    if (vel) {
      const g00 = (6 * s2 - 6 * s) / H, g10 = 3 * s2 - 4 * s + 1, g01 = (-6 * s2 + 6 * s) / H, g11 = 3 * s2 - 2 * s;
      vel.set(
        g00 * d[a + 1] + g10 * d[a + 4] + g01 * d[b + 1] + g11 * d[b + 4],
        g00 * d[a + 2] + g10 * d[a + 5] + g01 * d[b + 2] + g11 * d[b + 5],
        g00 * d[a + 3] + g10 * d[a + 6] + g01 * d[b + 3] + g11 * d[b + 6],
      );
    }
    return true;
  }

  /** Per frame: place each in-flight craft's label. */
  update(tdbDays: number, origin: Vector3): void {
    if (!this.group.visible) return;
    this.craft.forEach((_, i) => {
      const v = this.views[i];
      v.label.visible = this.state(i, tdbDays, this.tmp);
      if (v.label.visible) v.label.position.subVectors(this.tmp, origin);
    });
  }

  /** Speed (km/s) helper for the info panel. */
  speed(index: number, tdbDays: number): number {
    return this.state(index, tdbDays, this.tmp, this.tmpV) ? this.tmpV.length() : 0;
  }
}
