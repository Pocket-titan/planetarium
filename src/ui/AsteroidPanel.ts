import type { AsteroidLayer } from '../smallbodies/AsteroidLayer';
import { CLASS_GROUPS } from '../smallbodies/classes';
import { COMET_COLOR, type CometLayer } from '../smallbodies/CometLayer';
import { COMPOSITIONS } from '../smallbodies/composition';

export const LIMIT_MAG = 25.0;

/** Small-body controls: loading status, class toggles and comets. */
export class AsteroidPanel {
  private readonly countEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly cometCountEl: HTMLElement;
  private readonly groupCountEls = new Map<string, HTMLElement>();

  constructor(
    el: HTMLElement,
    private readonly layer: AsteroidLayer,
    private readonly comets: CometLayer,
    /** Size limit (H); 30 = all. Phones use a lower one: fewer chunks to download and draw. */
    maxH = 30,
  ) {
    el.innerHTML = `
      <div class="section-title">Asteroids <span class="ast-count"></span></div>
      <div class="sat-status"></div>
      <div class="color-mode" role="group" aria-label="Colour asteroids by">
        <span>Colour</span><button data-mode="composition" class="active">Composition</button><button data-mode="class">Orbit class</button>
      </div>
      <div class="comp-legend" title="Measured spectral type or albedo where known (~9%); otherwise the belt's typical composition at that distance from the Sun">
        ${COMPOSITIONS.map((c) => `<span><i style="background:${c.color}"></i>${c.id === 'DP' ? 'D/P' : c.id}</span>`).join('')}
      </div>
      <div class="ast-groups"></div>
      <label class="ast-group comet-row">
        <input type="checkbox" checked /><span class="swatch" style="background:${COMET_COLOR}"></span>
        <span class="gname">Comets</span><span class="gcount comet-count"></span>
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

    const legend = el.querySelector<HTMLElement>('.comp-legend')!;
    const modeButtons = [...el.querySelectorAll<HTMLButtonElement>('.color-mode button')];
    for (const b of modeButtons)
      b.addEventListener('click', () => {
        const mode = b.dataset.mode as 'class' | 'composition';
        layer.setColorMode(mode);
        for (const o of modeButtons) o.classList.toggle('active', o === b);
        legend.hidden = mode !== 'composition';
        el.classList.toggle('by-composition', mode === 'composition');
      });
    el.classList.add('by-composition');

    const cometBox = el.querySelector<HTMLInputElement>('.comet-row input')!;
    cometBox.addEventListener('change', () => comets.setVisible(cometBox.checked));

    // Fixed point brightness (limiting magnitude) and size limit.
    layer.setLimitMag(LIMIT_MAG);
    comets.setLimitMag(LIMIT_MAG);
    layer.setMaxH(maxH >= 30 ? 99 : maxH);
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
