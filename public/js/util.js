export const $ = (s, r = document) => r.querySelector(s);
export function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(e.style, v);
    else if (k in e && k !== 'list' && k !== 'form') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
export const uid = () => Math.random().toString(36).slice(2, 10);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const ease = p => p < .5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
export const pad = n => String(n).padStart(2, '0');
export const hms = s => { s = Math.max(0, Math.floor(s)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
export const rupiah = v => { const n = Number(String(v).replace(/[^\d]/g, '')); return n ? 'Rp' + n.toLocaleString('id-ID') : ''; };
export class Emitter {
  #m = new Map();
  on(k, f) { (this.#m.get(k) || this.#m.set(k, []).get(k)).push(f); }
  emit(k, v) { (this.#m.get(k) || []).forEach(f => f(v)); }
}
let box;
export function toast(text, bad = false) {
  box ||= document.body.appendChild(h('div.toasts', { role: 'status' }));
  const t = h(bad ? 'div.toast.bad' : 'div.toast', {}, text);
  box.append(t); while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => t.remove(), bad ? 8000 : 4000);
}
