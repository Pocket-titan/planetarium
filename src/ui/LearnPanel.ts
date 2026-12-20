import { SMALL_SCREEN } from './LayersPanel';
import { EVENT_TYPES, type EventGroup, type EventHit, type EventType, previousEvent } from '../learn/events';

/**
 * "Learn" panel (left column, under Reset): events to jump to — the previous and next of each
 * type relative to the simulation time — and guide toggles. Starts collapsed.
 */

export interface LearnCallbacks {
  /** Jump to an event (time and camera). */
  onEvent(type: EventType, hit: EventHit): void;
  /** The active event's explanation was closed. */
  onCloseEvent(): void;
  onGuide(id: GuideId, on: boolean): void;
  /** Enter or leave the view from Earth. */
  onSkyView(on: boolean): void;
}

export type GuideId = 'ecliptic' | 'equatorial' | 'galactic' | 'earth-axis';

const GUIDES: { id: GuideId; label: string; swatch: string; title: string }[] = [
  {
    id: 'ecliptic',
    label: 'Ecliptic',
    swatch: '#6f9dff',
    title: 'The plane of Earth’s orbit (through the Sun), its axis and poles, and its circle on the sky: the Sun’s yearly path among the stars. Ecliptic coordinates: longitude along it, latitude from it.',
  },
  {
    id: 'equatorial',
    label: 'Celestial equator · RA/Dec',
    swatch: '#ffb454',
    title: 'Earth’s equator extended into space, its poles (Polaris marked) and the right ascension / declination grid of date. Where it crosses the ecliptic are the equinox points. Earth’s axis precesses, so the grid slowly turns against the stars (one circuit in ~26,000 years).',
  },
  {
    id: 'galactic',
    label: 'Galactic plane',
    swatch: '#d78bff',
    title: 'The plane of the Milky Way (through the Sun), its poles and the direction of the Galactic centre. Tilted about 60° to the ecliptic.',
  },
  { id: 'earth-axis', label: 'Earth’s axis', swatch: '#ffe2b8', title: 'Earth’s rotation axis; dashed: the ecliptic’s north, 23.4° away' },
];

const fmtDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const fmtFull = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

interface Row {
  type: EventType;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  prevHit: EventHit | null;
  nextHit: EventHit | null;
  /** Times bracketing the cached hits; outside it they are recomputed. */
  validFrom: number;
  validTo: number;
}

export class LearnPanel {
  readonly el: HTMLElement;
  private readonly rows: Row[] = [];
  private readonly active: HTMLElement;
  private open = false;
  private readonly toggle: HTMLButtonElement;

  constructor(parent: HTMLElement, private readonly cb: LearnCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'hud learn-panel collapsed';
    this.el.innerHTML = `
      <button class="learn-toggle" aria-expanded="false">Learn</button>
      <div class="learn-active" hidden></div>
      <div class="learn-content">
        <div class="learn-heading">Events <span class="learn-hint">previous · next</span></div>
        <div class="learn-events"></div>
        <div class="learn-heading">Guides</div>
        <div class="learn-guides"></div>
        <button class="learn-sky" title="Stand at Earth’s centre and look out: the Sun moving along the ecliptic, the planets’ loops, the sky grids. Drag to look around, scroll to zoom, Esc to leave.">View the sky from Earth</button>
        <div class="learn-sky-hint" hidden>Drag to look around · scroll to zoom · Esc to leave</div>
      </div>`;
    this.active = this.el.querySelector('.learn-active')!;
    const toggle = this.el.querySelector<HTMLButtonElement>('.learn-toggle')!;
    this.toggle = toggle;
    toggle.addEventListener('click', () => this.setOpen(!this.open));

    const events = this.el.querySelector('.learn-events')!;
    let group: EventGroup | null = null;
    for (const type of EVENT_TYPES) {
      if (type.group !== group) {
        group = type.group;
        const h = document.createElement('div');
        h.className = 'learn-group';
        h.textContent = group;
        events.append(h);
      }
      const row = document.createElement('div');
      row.className = 'learn-row';
      const name = document.createElement('span');
      name.className = 'learn-name';
      name.textContent = type.name;
      const prev = document.createElement('button');
      const next = document.createElement('button');
      prev.className = next.className = 'learn-date';
      row.append(name, prev, next);
      events.append(row);
      const r: Row = { type, prev, next, prevHit: null, nextHit: null, validFrom: Infinity, validTo: -Infinity };
      prev.addEventListener('click', () => r.prevHit && this.choose(type, r.prevHit));
      next.addEventListener('click', () => r.nextHit && this.choose(type, r.nextHit));
      this.rows.push(r);
    }

    const guides = this.el.querySelector('.learn-guides')!;
    for (const g of GUIDES) {
      const lab = document.createElement('label');
      lab.className = 'learn-guide';
      lab.title = g.title;
      lab.innerHTML = `<input type="checkbox"><span class="swatch" style="background:${g.swatch}"></span>${g.label}`;
      lab.querySelector('input')!.addEventListener('change', (ev) => cb.onGuide(g.id, (ev.target as HTMLInputElement).checked));
      guides.append(lab);
    }
    this.skyButton = this.el.querySelector<HTMLButtonElement>('.learn-sky')!;
    this.skyHint = this.el.querySelector<HTMLElement>('.learn-sky-hint')!;
    this.skyButton.addEventListener('click', () => cb.onSkyView(!this.skyOn));
    parent.append(this.el);
  }

  private readonly skyButton: HTMLButtonElement;
  private readonly skyHint: HTMLElement;
  private skyOn = false;

  /** Reflect the sky-view state (it can also be left by focusing something or Esc). */
  setSkyView(on: boolean): void {
    this.skyOn = on;
    this.skyButton.textContent = on ? 'Leave the view from Earth' : 'View the sky from Earth';
    this.skyButton.classList.toggle('active', on);
    this.skyHint.hidden = !on;
  }

  private setOpen(open: boolean): void {
    this.open = open;
    this.el.classList.toggle('collapsed', !open);
    this.toggle.setAttribute('aria-expanded', String(open));
  }

  private choose(type: EventType, hit: EventHit): void {
    // On phones the list would cover the view: fold it away, keeping the explanation.
    if (matchMedia(SMALL_SCREEN).matches) this.setOpen(false);
    this.el.classList.add('has-active');
    this.active.hidden = false;
    this.active.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'learn-active-title';
    title.textContent = `${hit.detail && type.group === 'Eclipses' ? `${hit.detail} ` : ''}${hit.detail && type.group === 'Eclipses' ? type.name.toLowerCase() : type.name}`;
    const when = document.createElement('div');
    when.className = 'learn-active-when';
    when.textContent = fmtFull(hit.ms) + (hit.detail && type.group !== 'Eclipses' ? ` · ${hit.detail}` : '');
    const text = document.createElement('div');
    text.className = 'learn-explain';
    text.textContent = type.explain;
    const close = document.createElement('button');
    close.className = 'learn-close';
    close.setAttribute('aria-label', 'Close');
    close.textContent = '×';
    close.addEventListener('click', () => this.clearActive(true));
    this.active.append(close, title, when, text);
    this.cb.onEvent(type, hit);
  }

  /** Hide the explanation (e.g. on Reset); `notify` tells the app to drop the overlay. */
  clearActive(notify = false): void {
    this.active.hidden = true;
    this.el.classList.remove('has-active');
    if (notify) this.cb.onCloseEvent();
  }

  /**
   * Call regularly with the simulation time. Rows whose cached previous/next no longer bracket the
   * time are recomputed — at most a few per call, so a fast-running clock never stalls a frame.
   */
  update(timeMs: number): void {
    if (!this.open) return;
    let budget = 3;
    for (const r of this.rows) {
      if (timeMs > r.validFrom && timeMs < r.validTo) continue;
      if (budget-- <= 0) break;
      try {
        r.nextHit = r.type.next(timeMs);
        r.prevHit = previousEvent(r.type, timeMs);
      } catch {
        r.nextHit = r.prevHit = null;
      }
      r.validFrom = r.prevHit?.ms ?? timeMs;
      r.validTo = r.nextHit?.ms ?? timeMs;
      this.label(r.prev, r.prevHit, '‹ ');
      this.label(r.next, r.nextHit, '', ' ›');
    }
  }

  private label(b: HTMLButtonElement, hit: EventHit | null, pre: string, post = ''): void {
    b.disabled = !hit;
    b.textContent = hit ? `${pre}${fmtDay(hit.ms)}${post}` : '—';
    b.title = hit ? fmtFull(hit.ms) + (hit.detail ? ` · ${hit.detail}` : '') : '';
  }
}
