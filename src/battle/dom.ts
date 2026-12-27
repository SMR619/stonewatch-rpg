type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: Child[]): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  for (const k of kids) if (k) n.append(k);
  return n;
}

export function button(cls: string, onClick: () => void, ...kids: Child[]): HTMLButtonElement {
  const b = el('button', cls, ...kids);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
