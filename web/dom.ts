// Ayudas mínimas de DOM. Todo texto va por textContent: nunca innerHTML con datos del proyecto.

type Attrs = Record<string, string | boolean | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** Rehace el contenido sin perder el foco: el control con el mismo `data-key` lo recupera. */
export function preserveFocus(container: HTMLElement, rebuild: () => void): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && container.contains(active) ? active.dataset['key'] : undefined;
  rebuild();
  if (key === undefined) return;
  const next = [...container.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.dataset['key'] === key);
  next?.focus({ preventScroll: true });
}

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden']);

/** ¿Es un campo donde se escribe? (puro: etiqueta, `type` del input, contentEditable) */
export function isTextEntry(tag: string, type: string, editable: boolean): boolean {
  if (editable) return true;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has(type.toLowerCase());
}

/** ¿El evento de teclado viene de un campo donde se escribe? */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  return isTextEntry(target.tagName, target.getAttribute('type') ?? '', target.isContentEditable);
}

export const platform = (): string => (/Mac/i.test(navigator.userAgent) ? 'darwin' : 'other');
