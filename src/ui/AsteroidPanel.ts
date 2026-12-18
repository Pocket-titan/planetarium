import type { AsteroidLayer } from '../smallbodies/AsteroidLayer';
import { CLASS_GROUPS } from '../smallbodies/classes';
import { COMET_COLOR, type CometLayer } from '../smallbodies/CometLayer';

/** Small-body controls: loading status, class toggles, comets, brightness and size limits. */
export class AsteroidPanel {
  private readonly countEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly cometCountEl: HTMLElement;
  private readonly groupCountEls = new Map<string, HTMLElement>();

  constructor(
    el: HTMLElement,
    private readonly layer: AsteroidLayer,
    private readonly comets: CometLayer,
    /** Initial size limit (H); 30 = all. Lower values download fewer chunks. */
    initialMaxH = 30,
  ) {
    el.innerHTML = `
      <div class="section-title">Asteroids <span class="ast-count"></span></div>
      <div class="sat-status"></div>
      <div class="ast-groups"></div>
      <label class="ast-group comet-row">
        <input type="checkbox" checked /><span class="swatch" style="background:${COMET_COLOR}"></span>
        <span class="gname">Comets</span><span class="gcount comet-count"></span>
      </label>
      <label class="ast-mag ast-glow">
        <span>Point brightness <span class="ast-glow-value"></span></span>
        <input type="range" min="19" max="31" step="0.25" value="25.5" />
      </label>
      <label class="ast-mag ast-size">
        <span>Size limit <span class="ast-mag-value"></span></span>
        <input type="range" min="4" max="30" step="0.5" value="${initialMaxH}" />
      </label>`;
    this.countEl = el.querySelector('.ast-count')!;
    this.statusEl = el.querySelector('.sat-status')!;
    this.cometCountEl = el.querySelector('.comet-count')!;

    const groups = el.querySelector('.ast-groups')!;
    for (const g of CLASS_GROUPS) {
      const row = document.createElement('label');
      row.className = 'ast-group';
      row.innerHTML = `<input type="checkbox" checked /><span class="swatch" style="background:${g.color}"></span><span class="gname">${g.name}</span><span class="gcount"></span>`;
      const box = row.querySelector('input')!;
      box.addEventListener('change', () => layer.setGroupVisible(g.id, box.checked));
      this.groupCountEls.set(g.id, row.querySelector('.gcount')!);
      groups.append(row);
    }

    const cometBox = el.querySelector<HTMLInputElement>('.comet-row input')!;
    cometBox.addEventListener('change', () => comets.setVisible(cometBox.checked));

    const glow = el.querySelector<HTMLInputElement>('.ast-glow input')!;
    const glowValue = el.querySelector('.ast-glow-value')!;
    const applyGlow = () => {
      layer.setLimitMag(Number(glow.value));
      comets.setLimitMag(Number(glow.value));
      glowValue.textContent = `(limit mag ${Number(glow.value).toFixed(1)})`;
    };
    glow.addEventListener('input', applyGlow);
    applyGlow();

    // H ≤ x keeps objects larger than roughly D = 1329 km / sqrt(albedo) · 10^(−H/5).
    const mag = el.querySelector<HTMLInputElement>('.ast-size input')!;
    const magValue = el.querySelector('.ast-mag-value')!;
    const applyMag = () => {
      const h = Number(mag.value);
      layer.setMaxH(h >= 30 ? 99 : h);
      const km = (1329 / Math.sqrt(0.14)) * Math.pow(10, -h / 5);
      magValue.textContent =
        h >= 30 ? '(all)' : `H ≤ ${h.toFixed(1)} (≳ ${km >= 1 ? km.toFixed(km < 10 ? 1 : 0) + ' km' : Math.round(km * 1000) + ' m'})`;
    };
    mag.addEventListener('input', applyMag);
    applyMag();
  }

  update(): void {
    const errors = [this.layer.error, this.comets.error].filter(Boolean).join(' ');
    if (this.statusEl.textContent !== errors) this.statusEl.textContent = errors;
    if (this.cometCountEl.textContent === '' && this.comets.count) this.cometCountEl.textContent = this.comets.count.toLocaleString('en-US');
    const m = this.layer.manifest;
    if (!m) return;
    const n = (x: number) => x.toLocaleString('en-US');
    const { loaded } = this.layer;
    const text =
      loaded < this.layer.wanted
        ? `loading ${n(loaded)} / ${n(this.layer.wanted)}`
        : loaded < m.count
          ? `${n(loaded)} of ${n(m.count)}`
          : n(m.count);
    if (this.countEl.textContent !== text) {
      this.countEl.textContent = text;
      for (const g of CLASS_GROUPS) {
        const n = m.classes.filter((c) => (g.codes as string[]).includes(c.code)).reduce((s, c) => s + c.count, 0);
        this.groupCountEls.get(g.id)!.textContent = n.toLocaleString('en-US');
      }
    }
  }
}
