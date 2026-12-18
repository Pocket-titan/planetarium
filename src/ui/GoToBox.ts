export interface GoToResult {
  key: string;
  name: string;
  /** e.g. "Planet", "Moon", "Asteroid", "Comet", "Satellite", "Spacecraft". */
  kind: string;
  color: string;
}

const MAX_RESULTS = 5;

/**
 * "Go to" box at the top of the screen: one search over everything (bodies, moons,
 * comets, asteroids, satellites) with fuzzy autocompletion. ↑/↓ choose, Enter flies there.
 */
export class GoToBox {
  private readonly input: HTMLInputElement;
  private readonly list: HTMLElement;
  private results: GoToResult[] = [];
  private active = 0;
  private timer = 0;

  constructor(
    root: HTMLElement,
    private readonly search: (query: string, limit: number) => GoToResult[],
    private readonly onPick: (key: string) => void,
    onFirstFocus: () => Promise<void>,
  ) {
    const el = document.createElement('div');
    el.className = 'hud hud-goto';
    el.innerHTML = `
      <input placeholder="Go to…  Mars, Moon, ISS, Halley   ( / )" spellcheck="false" autocomplete="off" />
      <div class="goto-results"></div>`;
    root.append(el);
    this.input = el.querySelector('input')!;
    this.list = el.querySelector('.goto-results')!;

    let loaded = false;
    this.input.addEventListener('focus', () => {
      if (!loaded) {
        loaded = true;
        onFirstFocus().then(() => this.refresh());
      }
      this.refresh();
    });
    this.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.refresh(), 60);
    });
    this.input.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (this.results.length) {
          this.active = (this.active + (ev.key === 'ArrowDown' ? 1 : -1) + this.results.length) % this.results.length;
          this.render();
        }
      } else if (ev.key === 'Enter') {
        clearTimeout(this.timer);
        this.refresh();
        const r = this.results[this.active];
        if (r) this.pick(r);
      } else if (ev.key === 'Escape') {
        this.input.blur();
      }
    });
    this.input.addEventListener('blur', () => setTimeout(() => (this.list.innerHTML = ''), 150));
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  private refresh(): void {
    if (document.activeElement !== this.input) return;
    const q = this.input.value.trim();
    this.results = q ? this.search(q, MAX_RESULTS) : [];
    this.active = 0;
    this.render();
  }

  private render(): void {
    this.list.innerHTML = '';
    if (this.input.value.trim() && this.results.length === 0) {
      this.list.innerHTML = '<div class="goto-empty">No matches</div>';
      return;
    }
    this.results.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = `goto-row${i === this.active ? ' active' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'goto-dot';
      dot.style.background = r.color;
      const name = document.createElement('span');
      name.className = 'goto-name';
      name.textContent = r.name;
      const kind = document.createElement('span');
      kind.className = 'goto-kind';
      kind.textContent = r.kind;
      row.append(dot, name, kind);
      row.addEventListener('mousedown', (ev) => {
        ev.preventDefault(); // keep focus until picked
        this.pick(r);
      });
      row.addEventListener('mousemove', () => {
        if (this.active !== i) {
          this.active = i;
          this.render();
        }
      });
      this.list.append(row);
    });
  }

  private pick(r: GoToResult): void {
    this.onPick(r.key);
    this.input.value = '';
    this.results = [];
    this.input.blur();
  }
}
