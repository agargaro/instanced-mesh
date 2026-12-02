let tooltip: HTMLElement | null = null;
let owner: HTMLElement | null = null;

function getTooltip(): HTMLElement {
  if (tooltip === null) {
    tooltip = document.createElement('div');
    tooltip.className = 'tooltip';
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
  }
  return tooltip;
}

function show(icon: HTMLElement, text: string): void {
  const element = getTooltip();
  element.textContent = text;
  element.hidden = false;
  owner = icon;
  element.style.left = '0px';
  element.style.top = '0px';
  // Beside the panel that holds the icon, on the side facing the page center, level with the icon, clamped to the window.
  const rect = icon.getBoundingClientRect();
  const panel = (icon.closest('.lil-gui.root, .panel') ?? icon).getBoundingClientRect();
  const width = element.offsetWidth;
  const left = panel.left > window.innerWidth / 2 ? panel.left - width - 8 : panel.right + 8;
  element.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
  element.style.top = `${Math.max(8, Math.min(rect.top + rect.height / 2 - element.offsetHeight / 2, window.innerHeight - element.offsetHeight - 8))}px`;
}

function hide(icon: HTMLElement): void {
  if (owner !== icon) return;
  getTooltip().hidden = true;
  owner = null;
}

/** Adds a "?" icon to a control that explains it on hover, focus or tap. Returns the controller. */
export function hint<T extends { $name: HTMLElement }>(controller: T, text: string): T {
  const icon = document.createElement('span');
  icon.className = 'hint';
  icon.textContent = '?';
  icon.tabIndex = 0;
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', text);
  icon.addEventListener('pointerenter', () => {
    show(icon, text);
  });
  icon.addEventListener('pointerleave', () => {
    hide(icon);
  });
  icon.addEventListener('focus', () => {
    show(icon, text);
  });
  icon.addEventListener('blur', () => {
    hide(icon);
  });
  // A tap toggles the tooltip without changing the control.
  icon.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (owner === icon) hide(icon);
    else show(icon, text);
  });
  controller.$name.appendChild(icon);
  return controller;
}
