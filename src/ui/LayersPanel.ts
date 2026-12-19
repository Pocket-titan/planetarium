/**
 * Bottom-right panel with one tab per data layer (small bodies, satellites) and the data credits.
 * On small screens it starts collapsed behind a "Layers" button.
 */
export class LayersPanel {
  readonly el: HTMLElement;
  private readonly content: HTMLElement;
  private readonly credits: HTMLElement;
  private readonly tabs = new Map<string, { button: HTMLButtonElement; body: HTMLElement }>();
  active = '';

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'hud hud-layers';
    this.el.innerHTML = `
      <button class="layers-toggle" aria-expanded="true">Layers</button>
      <div class="layers-content">
        <div class="tab-row"></div>
        <div class="credits-line">Data: NASA/JPL, CelesTrak, Space-Track.org · Textures: NASA, Solar System Scope (CC BY 4.0) · Stars: ESA Hipparcos ·
          <button class="link-button about-open">About &amp; credits</button></div>
      </div>`;
    this.content = this.el.querySelector('.layers-content')!;
    this.credits = this.el.querySelector('.credits-line')!;
    const toggle = this.el.querySelector<HTMLButtonElement>('.layers-toggle')!;
    const setCollapsed = (c: boolean) => {
      this.el.classList.toggle('collapsed', c);
      toggle.setAttribute('aria-expanded', String(!c));
    };
    toggle.addEventListener('click', () => setCollapsed(!this.el.classList.contains('collapsed')));
    setCollapsed(matchMedia(SMALL_SCREEN).matches);
    root.append(this.el);
    // Panels in the right column stop above this one.
    new ResizeObserver(() =>
      document.documentElement.style.setProperty('--layers-h', `${this.el.offsetHeight + 24}px`),
    ).observe(this.el);
  }

  /** Add a tab and return its content element. */
  add(id: string, label: string): HTMLElement {
    const button = document.createElement('button');
    button.className = 'tab';
    button.textContent = label;
    button.addEventListener('click', () => this.show(id));
    this.el.querySelector('.tab-row')!.append(button);
    const body = document.createElement('div');
    body.className = 'tab-body';
    this.content.insertBefore(body, this.credits);
    this.tabs.set(id, { button, body });
    if (!this.active) this.show(id);
    else body.style.display = 'none';
    return body;
  }

  show(id: string): void {
    this.active = id;
    for (const [tid, t] of this.tabs) {
      t.button.classList.toggle('active', tid === id);
      t.body.style.display = tid === id ? '' : 'none';
    }
  }
}

/** Must match the small-screen media query in style.css. */
export const SMALL_SCREEN = '(max-width: 900px)';
