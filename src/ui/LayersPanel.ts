/** Bottom-right panel with one tab per data layer (small bodies, satellites). */
export class LayersPanel {
  readonly el: HTMLElement;
  private readonly tabs = new Map<string, { button: HTMLButtonElement; body: HTMLElement }>();
  active = '';

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'hud hud-layers';
    this.el.innerHTML = '<div class="tab-row"></div>';
    root.append(this.el);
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
    this.el.append(body);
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
