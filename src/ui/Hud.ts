import type { BodyDef, BodyId } from '../ephemeris/bodies';
import { AU_KM, DAY_S, JULIAN_YEAR_S } from '../math/constants';
import { formatSimTime, parseSimTime, precisionForRate, utcMs, type TimeController } from '../time/TimeController';

export interface HudCallbacks {
  onFocus(id: BodyId): void;
  /** Focus the object currently shown in the info panel. */
  onFocusShown(): void;
  /** Reset: time to now at the default rate, view centred on the Sun. */
  onReset(): void;
  /** The info panel's ✕: clears a selection, or hides the panel of the focused body. */
  onClosePanel(): void;
  /** A mission was picked from a body's mission list. */
  onMission(index: number): void;
  /** A button in the mission panel: 'focus', 'launch', 'arrival' or 'close'. */
  onMissionAction(action: string): void;
}

/** One line of a body's mission list. */
export interface MissionItem {
  index: number;
  name: string;
  /** e.g. "Orbiter · 2005" */
  detail: string;
  status: string;
  hasPath: boolean;
  selected: boolean;
}

const ICONS = {
  back: '<svg viewBox="0 0 16 16"><path d="M8 3 2 8l6 5zM14 3 8 8l6 5z"/></svg>',
  forward: '<svg viewBox="0 0 16 16"><path d="m2 3 6 5-6 5zM8 3l6 5-6 5z"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9.5-5.5z"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
};

/** Content of the info panel: label/value rows; a row with an empty value is a sub-heading. */
export interface PanelData {
  title: string;
  /** Where the title links to for more information (opens in a new tab). */
  link?: { url: string; site: string };
  subtitle?: string;
  /** Astronomical symbol shown after the name (☉, ♃, …). */
  symbol?: string;
  color: string;
  rows: [string, string][];
  note?: string;
  canFocus: boolean;
  canClear: boolean;
  /** A two- or three-line description (from Wikipedia), shown under the title. */
  summary?: string;
  /** Missions to this body, if any are known. */
  missions?: MissionItem[];
}

/** Content of the mission panel. */
export interface MissionPanelData {
  title: string;
  subtitle: string;
  link: { url: string; site: string };
  summary?: string;
  rows: [string, string][];
  links: { label: string; url: string }[];
  note?: string;
  /** Buttons shown, by action id → label. */
  actions: [string, string][];
}

/** Plain-DOM heads-up display: clock, time controls, body list and focus info. */
export class Hud {
  private readonly dateEl: HTMLElement;
  private readonly rateEl: HTMLElement;
  private readonly warnEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly infoFocusBtn: HTMLButtonElement;
  private readonly infoPanel: HTMLElement;
  private readonly missionEl: HTMLElement;
  private readonly missionBody: HTMLElement;
  private readonly missionActions: HTMLElement;
  private readonly pauseBtn: HTMLButtonElement;
  private pauseIcon = '';
  private readonly scrub: HTMLInputElement;
  private scrubbing = false;
  private readonly bodyButtons = new Map<BodyId, HTMLButtonElement>();
  private lastMissionsHtml = '';
  private readonly infoMissions: HTMLElement;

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
      <div class="hud-left">
        <div class="hud hud-bodies">
          <div class="section-title">Focus</div>
          <div class="body-list"></div>
        </div>
        <button class="hud reset-btn" title="Back to now, +1 day/s, centred on the Sun">Reset</button>
      </div>
      <div class="hud-right">
        <div class="hud hud-info">
          <button class="panel-close" data-info="close" title="Close panel" aria-label="Close panel">✕</button>
          <div class="info-body"></div>
          <div class="info-missions"></div>
          <div class="info-actions">
            <button data-info="focus">Focus</button>
          </div>
        </div>
        <div class="hud hud-mission" hidden>
          <button class="panel-close" data-action="close" title="Close panel" aria-label="Close panel">✕</button>
          <div class="mission-body"></div>
          <div class="info-actions mission-actions"></div>
        </div>
      </div>
      <div class="hud hud-controls">
        <div class="row">
          <button data-act="slower" class="icon" title="Slower; below real time, runs backwards (← or [)">${ICONS.back}</button>
          <button data-act="pause" class="icon" title="Play / pause (Space)">${ICONS.pause}</button>
          <button data-act="faster" class="icon" title="Faster; while running backwards, slows down (→ or ])">${ICONS.forward}</button>
          <button data-act="now" title="Jump to now and play in real time (N)">Now</button>
          <form class="goto">
            <input name="date" placeholder="e.g. 1969-07-20 or 2030" spellcheck="false" autocomplete="off" />
            <button type="submit">Go</button>
          </form>
        </div>
        <div class="timeline">
          <input class="scrub" type="range" min="0" max="1" step="any" value="0.5"
            aria-label="Date" title="Drag to move through time" />
          <div class="ticks"></div>
        </div>
      </div>
      `,
    );

    const $ = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
    this.dateEl = $('.hud-clock .date');
    this.rateEl = $('.hud-clock .rate');
    this.warnEl = $('.hud-clock .warn');
    this.infoEl = $('.hud-info .info-body');
    this.infoMissions = $('.hud-info .info-missions');
    this.infoFocusBtn = $('[data-info="focus"]');
    this.infoPanel = $('.hud-info');
    this.infoFocusBtn.addEventListener('click', () => cb.onFocusShown());
    $('[data-info="close"]').addEventListener('click', () => cb.onClosePanel());
    this.infoMissions.addEventListener('click', (ev) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>('[data-mission]');
      if (item) cb.onMission(Number(item.dataset.mission));
    });
    this.missionEl = $('.hud-mission');
    this.missionBody = $('.mission-body');
    this.missionActions = $('.mission-actions');
    $('.hud-mission .panel-close').addEventListener('click', () => cb.onMissionAction('close'));
    $('.reset-btn').addEventListener('click', () => cb.onReset());
    this.missionActions.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (btn) cb.onMissionAction(btn.dataset.action!);
    });
    this.pauseBtn = $('[data-act="pause"]');

    const list = $('.body-list');
    for (const def of bodies) {
      const btn = document.createElement('button');
      btn.textContent = def.name;
      btn.style.setProperty('--body-color', def.color);
      btn.addEventListener('click', () => cb.onFocus(def.id));
      list.append(btn);
      this.bodyButtons.set(def.id, btn);
    }
    const actions: Record<string, () => void> = {
      slower: () => time.slower(),
      pause: () => time.togglePause(),
      faster: () => time.faster(),
      now: () => time.now(),
    };
    root.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
      b.addEventListener('click', () => {
        actions[b.dataset.act!]();
        b.blur(); // so Space keeps meaning play/pause rather than "press the last button"
      }),
    );

    const form = $<HTMLFormElement>('.goto');
    const input = form.querySelector('input')!;
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const ms = parseSimTime(input.value);
      input.classList.toggle('invalid', ms === null);
      if (ms !== null) {
        time.seek(ms);
        input.blur();
      }
    });

    // Timeline: linear over the whole supported range, with century labels and a mark at today.
    const { minMs, maxMs } = time.range;
    const frac = (ms: number) => (ms - minMs) / (maxMs - minMs);
    this.scrub = $<HTMLInputElement>('.scrub');
    const ticks = $('.ticks');
    const firstYear = new Date(minMs).getUTCFullYear();
    const lastYear = new Date(maxMs).getUTCFullYear();
    for (let y = Math.ceil(firstYear / 100) * 100; y <= lastYear; y += 100) {
      const el = document.createElement('span');
      el.className = y % 200 === 0 ? 'tick major' : 'tick';
      if (y % 200 === 0) el.innerHTML = `<span class="year">${y}</span>`;
      el.style.left = `${frac(utcMs(y)) * 100}%`;
      ticks.append(el);
    }
    const today = document.createElement('span');
    today.className = 'tick today';
    today.title = 'Today';
    today.style.left = `${frac(Date.now()) * 100}%`;
    ticks.append(today);

    const seek = () => time.seek(minMs + Number(this.scrub.value) * (maxMs - minMs));
    this.scrub.addEventListener('pointerdown', () => (this.scrubbing = true));
    this.scrub.addEventListener('input', seek);
    const done = () => (this.scrubbing = false);
    this.scrub.addEventListener('pointerup', done);
    this.scrub.addEventListener('pointercancel', done);
    this.scrub.addEventListener('change', done);
  }

  setFocus(id: string): void {
    for (const [bid, btn] of this.bodyButtons) btn.classList.toggle('active', bid === id);
  }

  /** @param info the info panel's content, or null to hide it */
  private dateText = '';
  private rateText = '';

  update(_dt: number, info: PanelData | null): void {
    const t = this.time;
    const dateText = formatSimTime(t.timeMs, precisionForRate(t.rate));
    if (dateText !== this.dateText) {
      // " UTC" in its own span: phones hide it to keep the clock narrow.
      this.dateText = dateText;
      this.dateEl.innerHTML = dateText.replace(/ UTC$/, '<span class="utc"> UTC</span>');
    }
    const icon = t.paused ? 'play' : 'pause';
    if (icon !== this.pauseIcon) {
      this.pauseIcon = icon;
      this.pauseBtn.innerHTML = ICONS[icon];
      this.pauseBtn.title = t.paused ? 'Play (Space)' : 'Pause (Space)';
    }
    if (!this.scrubbing) {
      const f = String(((t.targetMs ?? t.timeMs) - t.range.minMs) / (t.range.maxMs - t.range.minMs));
      if (this.scrub.value !== f) this.scrub.value = f;
    }

    let warn = '';
    if (t.hitLimit || t.timeMs <= t.range.minMs || t.timeMs >= t.range.maxMs) warn = 'Reached the edge of the supported range (1550–2650)';
    const [source, note] = this.ephemerisNote(t.targetMs ?? t.timeMs);
    if (!warn && !t.seeking) warn = note;
    const rateText = `${t.paused ? `Paused (${t.rateLabel()})` : t.rateLabel()}<span class="rate-source"> · ${source}</span>`;
    if (rateText !== this.rateText) {
      this.rateText = rateText; // the ephemeris source is hidden on phones
      this.rateEl.innerHTML = rateText;
    }
    if (this.warnEl.textContent !== warn) this.warnEl.textContent = warn;

    this.infoPanel.hidden = !info;
    if (!info) return;
    patchPanel(this.infoEl, info);
    // The mission list changes rarely while the rows above it change every frame: render it on its
    // own, so redraws don't reset its scroll position.
    const missions = info.missions?.length ? renderMissions(info.missions) : '';
    if (missions !== this.lastMissionsHtml) {
      const list = this.infoMissions.querySelector('.mission-list');
      const keep = list && missions ? list.scrollTop : 0;
      this.infoMissions.innerHTML = missions;
      this.lastMissionsHtml = missions;
      const fresh = this.infoMissions.querySelector('.mission-list');
      if (fresh) fresh.scrollTop = keep;
    }
    this.infoFocusBtn.parentElement!.style.display = info.canFocus ? '' : 'none';
  }


  /** Show (or with null, hide) the mission panel. */
  updateMission(data: MissionPanelData | null): void {
    this.missionEl.hidden = !data;
    if (!data) return;
    const links = data.links.length
      ? `<div class="mission-links">${data.links.map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(l.label)}${EXTERNAL_ICON}</a>`).join('')}</div>`
      : '';
    patchPanel(
      this.missionBody,
      { title: data.title, subtitle: data.subtitle, link: data.link, summary: data.summary, color: '#ffb454', rows: data.rows, note: data.note, canFocus: false, canClear: false },
      links,
    );
    const actions = data.actions.map(([id, label]) => `<button data-action="${id}"${id === 'close' ? ' title="Close (Esc)"' : ''}>${escapeHtml(label)}</button>`).join('');
    if (this.missionActions.innerHTML !== actions) this.missionActions.innerHTML = actions;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const EXTERNAL_ICON =
  '<svg class="ext" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 2h5v5M14 2 7 9M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5"/></svg>';

function renderHead(p: PanelData): string {
  const symbol = p.symbol ? ` <span class="info-symbol" aria-hidden="true">${escapeHtml(p.symbol)}</span>` : '';
  const title = p.link
    ? `<a href="${escapeHtml(p.link.url)}" target="_blank" rel="noopener" title="More about ${escapeHtml(p.title)} on ${escapeHtml(p.link.site)}">${escapeHtml(p.title)}${symbol}${EXTERNAL_ICON}</a>`
    : escapeHtml(p.title) + symbol;
  return (
    `<div class="info-title" style="--body-color:${p.color}">${title}</div>` +
    (p.subtitle ? `<div class="info-subtitle">${escapeHtml(p.subtitle)}</div>` : '') +
    (p.summary ? `<p class="info-summary">${escapeHtml(p.summary)}</p>` : '')
  );
}

function renderRows(rows: [string, string][]): string {
  return rows
    .map(([k, v]) =>
      v === ''
        ? `<div class="info-sub">${escapeHtml(k)}</div>`
        : `<div class="info-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`,
    )
    .join('');
}

const panelState = new WeakMap<HTMLElement, { head: string; keys: string; tail: string }>();

/**
 * Update a panel in place. The rows' numbers change every frame; rebuilding the whole panel would
 * replace the title link 60 times a second (hover flicker, lost clicks) and wipe any text
 * selection. So: the header and tail are only rewritten when they change, and when the set of rows
 * is unchanged only the changed value texts are updated.
 */
function patchPanel(el: HTMLElement, p: PanelData, tailHtml = ''): void {
  let st = panelState.get(el);
  if (!st) {
    el.innerHTML = '<div class="p-head"></div><div class="p-rows"></div><div class="p-tail"></div>';
    st = { head: '', keys: '', tail: '' };
    panelState.set(el, st);
  }
  const [head, rows, tail] = Array.from(el.children) as HTMLElement[];
  const headHtml = renderHead(p);
  if (headHtml !== st.head) {
    head.innerHTML = headHtml;
    st.head = headHtml;
  }
  const keys = p.rows.map(([k, v]) => (v === '' ? '#' : '') + k).join('\u0000');
  if (keys !== st.keys) {
    rows.innerHTML = renderRows(p.rows);
    st.keys = keys;
  } else {
    p.rows.forEach(([, v], i) => {
      if (v === '') return;
      const valueEl = rows.children[i]?.lastElementChild;
      if (valueEl && valueEl.textContent !== v) valueEl.textContent = v;
    });
  }
  const t = (p.note ? `<div class="info-note">${escapeHtml(p.note)}</div>` : '') + tailHtml;
  if (t !== st.tail) {
    tail.innerHTML = t;
    st.tail = t;
  }
}

function renderMissions(items: MissionItem[]): string {
  return (
    `<div class="info-sub">Missions (${items.length})</div><div class="mission-list">` +
    items
      .map(
        (m) =>
          `<button class="mission-item${m.selected ? ' active' : ''}" data-mission="${m.index}" title="${m.hasPath ? 'Show the trajectory' : 'No trajectory available'}">` +
          `<span class="status-dot ${m.status.replace(' ', '-')}"></span>` +
          `<span class="m-name">${escapeHtml(m.name)}</span><span class="m-detail">${escapeHtml(m.detail)}</span>` +
          `${m.hasPath ? '<span class="m-path" aria-label="trajectory available">⤳</span>' : ''}</button>`,
      )
      .join('') +
    '</div>'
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
