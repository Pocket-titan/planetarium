import type { BodyDef, BodyId } from '../ephemeris/bodies';
import { AU_KM, DAY_S, JULIAN_YEAR_S } from '../math/constants';
import { formatSimTime, parseSimTime, precisionForRate, type TimeController } from '../time/TimeController';

export type ViewPreset = 'earth' | 'inner' | 'outer';

export interface HudCallbacks {
  onFocus(id: BodyId): void;
  onView(preset: ViewPreset): void;
  /** Focus the object currently shown in the info panel. */
  onFocusShown(): void;
  onClearSelection(): void;
  /** URL of the current view, for the Share button. */
  shareLink(): Promise<string>;
}

/** Content of the info panel: label/value rows; a row with an empty value is a sub-heading. */
export interface PanelData {
  title: string;
  subtitle?: string;
  color: string;
  rows: [string, string][];
  note?: string;
  canFocus: boolean;
  canClear: boolean;
}

/** Plain-DOM heads-up display: clock, time controls, body list and focus info. */
export class Hud {
  private readonly dateEl: HTMLElement;
  private readonly rateEl: HTMLElement;
  private readonly warnEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly infoFocusBtn: HTMLButtonElement;
  private readonly infoClearBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly reverseBtn: HTMLButtonElement;
  private readonly bodyButtons = new Map<BodyId, HTMLButtonElement>();
  private lastInfoHtml = '';

  constructor(
    root: HTMLElement,
    private readonly time: TimeController,
    bodies: BodyDef[],
    /** Ephemeris status for the clock panel: [source label, warning or ''] at a time. */
    private readonly ephemerisNote: (timeMs: number) => [string, string],
    cb: HudCallbacks,
  ) {
    root.insertAdjacentHTML(
      'beforeend',
      `
      <div class="hud hud-clock">
        <div class="date"></div>
        <div class="rate"></div>
        <div class="warn"></div>
      </div>
      <div class="hud hud-bodies">
        <div class="section-title">Focus</div>
        <div class="body-list"></div>
        <div class="section-title">Views</div>
        <div class="view-list">
          <button data-view="earth">Earth orbit</button>
          <button data-view="inner">Inner system</button>
          <button data-view="outer">Outer system</button>
        </div>
      </div>
      <div class="hud hud-info">
        <div class="info-body"></div>
        <div class="info-actions">
          <button data-info="focus">Focus</button>
          <button data-info="clear" title="Clear selection (Esc)">✕</button>
        </div>
      </div>
      <div class="hud hud-controls">
        <div class="row">
          <button data-act="reverse" title="Reverse direction (R)">⇄</button>
          <button data-act="slower" title="Slower ([)">«</button>
          <button data-act="pause" title="Play / pause (Space)">❚❚</button>
          <button data-act="faster" title="Faster (])">»</button>
          <button data-act="now" title="Jump to now (N)">Now</button>
          <button class="share" title="Copy a link to this view (time, target, speed)">Share</button>
          <form class="goto">
            <input name="date" placeholder="YYYY-MM-DD [HH:MM]" spellcheck="false" autocomplete="off" />
            <button type="submit">Go</button>
          </form>
        </div>
        <div class="row jog-row">
          <span class="jog-label">past</span>
          <input class="jog" type="range" min="-1" max="1" step="0.001" value="0"
            title="Drag to scrub: further = faster (1 hour/s … 1000 years/s)" />
          <span class="jog-label">future</span>
        </div>
      </div>
      <div class="credits-line">Data: NASA/JPL, CelesTrak · Textures: NASA, Solar System Scope (CC BY 4.0) ·
        <button class="link-button about-open">About &amp; credits</button></div>
      `,
    );

    const $ = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
    this.dateEl = $('.hud-clock .date');
    this.rateEl = $('.hud-clock .rate');
    this.warnEl = $('.hud-clock .warn');
    this.infoEl = $('.hud-info .info-body');
    this.infoFocusBtn = $('[data-info="focus"]');
    this.infoClearBtn = $('[data-info="clear"]');
    this.infoFocusBtn.addEventListener('click', () => cb.onFocusShown());
    this.infoClearBtn.addEventListener('click', () => cb.onClearSelection());
    this.pauseBtn = $('[data-act="pause"]');
    this.reverseBtn = $('[data-act="reverse"]');

    const list = $('.body-list');
    for (const def of bodies) {
      const btn = document.createElement('button');
      btn.textContent = def.name;
      btn.style.setProperty('--body-color', def.color);
      btn.addEventListener('click', () => cb.onFocus(def.id));
      list.append(btn);
      this.bodyButtons.set(def.id, btn);
    }
    root.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
      b.addEventListener('click', () => cb.onView(b.dataset.view as ViewPreset)),
    );

    const actions: Record<string, () => void> = {
      reverse: () => time.reverse(),
      slower: () => time.slower(),
      pause: () => time.togglePause(),
      faster: () => time.faster(),
      now: () => time.now(),
    };
    root.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
      b.addEventListener('click', () => actions[b.dataset.act!]()),
    );

    const shareBtn = $<HTMLButtonElement>('.hud-controls .share');
    shareBtn.addEventListener('click', async () => {
      const url = await cb.shareLink();
      history.replaceState(null, '', url); // the address bar shows it too
      let copied = false;
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        // No clipboard access (e.g. insecure context): the URL is still in the address bar.
      }
      shareBtn.textContent = copied ? 'Copied!' : 'Link in address bar';
      setTimeout(() => (shareBtn.textContent = 'Share'), 1600);
    });

    const form = $<HTMLFormElement>('.goto');
    const input = form.querySelector('input')!;
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const ms = parseSimTime(input.value);
      input.classList.toggle('invalid', ms === null);
      if (ms !== null) {
        time.setTime(ms);
        input.blur();
      }
    });

    const jog = $<HTMLInputElement>('.jog');
    jog.addEventListener('input', () => time.setJog(Number(jog.value)));
    const release = () => {
      jog.value = '0';
      time.setJog(0);
    };
    jog.addEventListener('pointerup', release);
    jog.addEventListener('change', release);
    jog.addEventListener('blur', release);
  }

  setFocus(id: string): void {
    for (const [bid, btn] of this.bodyButtons) btn.classList.toggle('active', bid === id);
  }

  update(_dt: number, info: PanelData): void {
    const t = this.time;
    const dateText = formatSimTime(t.timeMs, precisionForRate(t.rate));
    if (this.dateEl.textContent !== dateText) this.dateEl.textContent = dateText;
    this.pauseBtn.textContent = t.paused && t.jog === 0 ? '▶' : '❚❚';
    this.reverseBtn.classList.toggle('active', t.direction === -1);

    let warn = '';
    if (t.hitLimit || t.timeMs <= t.range.minMs || t.timeMs >= t.range.maxMs) warn = 'Reached the edge of the supported time range';
    const [source, note] = this.ephemerisNote(t.timeMs);
    if (!warn) warn = note;
    const rateText = `${t.rateLabel()} · ${source}`;
    if (this.rateEl.textContent !== rateText) this.rateEl.textContent = rateText;
    if (this.warnEl.textContent !== warn) this.warnEl.textContent = warn;

    const html = renderPanel(info);
    if (html !== this.lastInfoHtml) {
      this.infoEl.innerHTML = html;
      this.lastInfoHtml = html;
    }
    this.infoFocusBtn.style.display = info.canFocus ? '' : 'none';
    this.infoClearBtn.style.display = info.canClear ? '' : 'none';
  }

}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function renderPanel(p: PanelData): string {
  return (
    `<div class="info-title" style="--body-color:${p.color}">${escapeHtml(p.title)}</div>` +
    (p.subtitle ? `<div class="info-subtitle">${escapeHtml(p.subtitle)}</div>` : '') +
    p.rows
      .map(([k, v]) =>
        v === ''
          ? `<div class="info-sub">${escapeHtml(k)}</div>`
          : `<div class="info-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`,
      )
      .join('') +
    (p.note ? `<div class="info-note">${escapeHtml(p.note)}</div>` : '')
  );
}

export function formatDistance(km: number): string {
  if (Math.abs(km) < 1e7) return `${Math.round(km).toLocaleString('en-US')} km`;
  return `${(km / AU_KM).toFixed(Math.abs(km) < 100 * AU_KM ? 4 : 2)} AU`;
}

export function formatPeriod(s: number): string {
  if (!Number.isFinite(s)) return '—';
  if (s < 2 * JULIAN_YEAR_S) return `${(s / DAY_S).toFixed(2)} days`;
  return `${(s / JULIAN_YEAR_S).toFixed(2)} years`;
}
