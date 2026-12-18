import { SAT_CATEGORIES } from '../satellites/categories';
import type { SatelliteLayer } from '../satellites/SatelliteLayer';

const DAY_MS = 86_400_000;

/** Satellite controls: status / data age, category toggles. */
export class SatellitePanel {
  private readonly countEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly catCountEls = new Map<string, HTMLElement>();
  private countsShown = false;

  constructor(
    el: HTMLElement,
    private readonly layer: SatelliteLayer,
  ) {
    el.innerHTML = `
      <div class="section-title">Satellites <span class="ast-count"></span></div>
      <div class="sat-status"></div>
      <div class="ast-groups"></div>`;
    this.countEl = el.querySelector('.ast-count')!;
    this.statusEl = el.querySelector('.sat-status')!;

    const groups = el.querySelector('.ast-groups')!;
    for (const c of SAT_CATEGORIES) {
      const row = document.createElement('label');
      row.className = 'ast-group';
      row.innerHTML = `<input type="checkbox" checked /><span class="swatch" style="background:${c.color}"></span><span class="gname">${c.name}</span><span class="gcount"></span>`;
      const box = row.querySelector('input')!;
      box.addEventListener('change', () => layer.setCategoryVisible(c.id, box.checked));
      this.catCountEls.set(c.id, row.querySelector('.gcount')!);
      groups.append(row);
    }

  }

  update(timeMs: number): void {
    const cat = this.layer.catalog;
    if (this.layer.error) {
      this.statusEl.textContent = this.layer.error;
      this.statusEl.classList.add('warn');
      return;
    }
    if (!cat) {
      this.statusEl.textContent = 'Loading…';
      return;
    }
    if (!this.countsShown) {
      this.countEl.textContent = cat.objects.length.toLocaleString('en-US');
      for (const c of cat.categories) this.catCountEls.get(c.id)!.textContent = c.count.toLocaleString('en-US');
      this.countsShown = true;
    }
    const epochMs = cat.medianEpoch ? Date.parse(`${cat.medianEpoch}Z`) : NaN;
    const days = (timeMs - epochMs) / DAY_MS;
    const epochText = cat.medianEpoch ? cat.medianEpoch.slice(0, 10) : '?';
    const status = this.layer.ready ? `Element sets from ${epochText} · SGP4` : 'Starting SGP4 workers…';
    // Far from the element epoch the positions aren't meaningful: flag it by colour only.
    this.statusEl.classList.toggle('warn', this.layer.ready && Math.abs(days) > 30);
    this.statusEl.title = Math.abs(days) > 30 ? 'SGP4 positions degrade quickly away from the element epoch' : '';
    if (this.statusEl.textContent !== status) this.statusEl.textContent = status;
  }
}
