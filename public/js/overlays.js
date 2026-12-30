import { ease, clamp, hms, rupiah, pad } from './util.js';
const FONT = '"Barlow Semi Condensed", system-ui, sans-serif';
export const TYPES = {
  lower: { label: 'Nama / lower third', make: () => ({ title: 'Nama pembicara', sub: 'Jabatan atau topik', color: '#1f6feb' }) },
  product: { label: 'Kartu produk', make: () => ({ color: '#d6336c', index: 0, note: 'Klik keranjang untuk beli', items: [{ name: 'Nama produk', price: '99000', was: '149000', img: '' }] }) },
  ticker: { label: 'Teks berjalan', make: () => ({ text: 'Selamat datang di siaran langsung', color: '#b42318', speed: 1 }) },
  timer: { label: 'Hitung mundur', make: () => ({ title: 'Segera dimulai', mins: 5, end: 0, color: '#0f766e' }) },
  clock: { label: 'Jam', make: () => ({ color: '#111418' }) },
  logo: { label: 'Logo', make: () => ({ img: '', pos: 'kanan atas', size: 14, opacity: 1 }) },
};
const images = new Map();
function image(src) { if (!src) return null; let i = images.get(src); if (!i) { i = new Image(); i.src = src; images.set(src, i); if (images.size > 80) images.delete(images.keys().next().value); } return i.complete && i.naturalWidth ? i : null; }
function text(c, s, x, y, size, weight, color, max, align = 'left') {
  c.font = `${weight} ${size}px ${FONT}`; c.fillStyle = color; c.textAlign = align; c.textBaseline = 'alphabetic';
  if (max && c.measureText(s).width > max) { while (s.length > 1 && c.measureText(s + '…').width > max) s = s.slice(0, -1); s += '…'; }
  c.fillText(s, x, y); return c.measureText(s).width;
}
function wrap(c, s, size, weight, max, lines) {
  c.font = `${weight} ${size}px ${FONT}`; const out = ['']; 
  for (const w of String(s).split(/\s+/)) { const t = (out.at(-1) + ' ' + w).trim(); if (c.measureText(t).width <= max || !out.at(-1)) out[out.length - 1] = t; else out.push(w); }
  if (out.length > lines) { out.length = lines; out[lines - 1] += '…'; } return out;
}
const ink = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return r * .299 + g * .587 + b * .114 > 150 ? '#111418' : '#ffffff'; };

// p = 0..1 kemajuan animasi masuk. u = satuan tinggi relatif, sama besar di 16:9 dan 9:16.
export function drawOverlay(c, W, H, o, now, p) {
  const tall = H > W, u = tall ? W / 640 : H / 720, e = ease(p), m = 40 * u;
  c.save(); c.globalAlpha = clamp(p * 1.5, 0, 1);
  const bottom = H - (tall ? H * .2 : 56 * u); // area bawah vertikal dipakai chat/keranjang platform
  if (o.type === 'lower') {
    const w1 = (c.font = `600 ${38 * u}px ${FONT}`, c.measureText(o.title).width), w2 = (c.font = `500 ${24 * u}px ${FONT}`, c.measureText(o.sub).width);
    const w = Math.min(W - m * 2, Math.max(w1, w2) + 48 * u), hh = (o.sub ? 100 : 66) * u, y = bottom - hh;
    c.beginPath(); c.rect(m, y, w * e, hh); c.clip();
    c.fillStyle = '#ffffff'; c.fillRect(m, y, w, hh); c.fillStyle = o.color; c.fillRect(m, y, w, 62 * u);
    text(c, o.title, m + 24 * u, y + 44 * u, 38 * u, 600, ink(o.color), w - 40 * u);
    if (o.sub) text(c, o.sub, m + 24 * u, y + 88 * u, 24 * u, 500, '#1b1f24', w - 40 * u);
  } else if (o.type === 'product') {
    const it = o.items[o.index % o.items.length]; if (!it) { c.restore(); return; }
    const w = (tall ? 420 : 330) * u, img = image(it.img), ih = img ? w * (tall ? .42 : .72) : 0;
    const names = wrap(c, it.name, 28 * u, 600, w - 40 * u, 2), hh = ih + (names.length * 32 + 88 + (o.note ? 34 : 0)) * u;
    const x = tall ? m : W - w - m, y = tall ? bottom - hh - 116 * u : (H - hh) / 2; c.translate((tall ? -1 : 1) * (1 - e) * (w + m), 0);
    c.beginPath(); c.roundRect(x, y, w, hh, 10 * u); c.fillStyle = '#fff'; c.fill(); c.clip();
    if (img) { const s = Math.max(w / img.naturalWidth, ih / img.naturalHeight), sw = w / s, sh = ih / s; c.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, ih); }
    let ty = y + ih + 38 * u; for (const n of names) { text(c, n, x + 20 * u, ty, 28 * u, 600, '#14171a'); ty += 32 * u; }
    const pw = text(c, rupiah(it.price), x + 20 * u, ty + 14 * u, 42 * u, 700, o.color, w - 40 * u), was = rupiah(it.was);
    c.font = `500 ${22 * u}px ${FONT}`;
    if (was && pw + c.measureText(was).width + 52 * u < w) { const wx = x + 32 * u + pw, ww = text(c, was, wx, ty + 12 * u, 22 * u, 500, '#5c6670'); c.fillRect(wx, ty + 5 * u, ww, 1.6 * u); }
    if (o.note) { c.fillStyle = o.color; c.fillRect(x, y + hh - 42 * u, w, 42 * u); text(c, o.note, x + 20 * u, y + hh - 14 * u, 21 * u, 600, ink(o.color), w - 40 * u); }
  } else if (o.type === 'ticker') {
    const hh = 46 * u, y = H - hh * e - (tall ? H * .14 : 0); c.fillStyle = o.color; c.fillRect(0, y, W, hh);
    const s = o.text + '      •      '; c.font = `600 ${25 * u}px ${FONT}`; const tw = Math.max(1, c.measureText(s).width);
    let x = -((now / 1000 * 90 * u * o.speed) % tw); for (; x < W; x += tw) text(c, s, x, y + 32 * u, 25 * u, 600, ink(o.color));
  } else if (o.type === 'timer') {
    const left = o.end ? Math.ceil((o.end - Date.now()) / 1000) : o.mins * 60, s = Math.max(0, left), big = 150 * u, y = H / 2;
    const t = s >= 3600 ? hms(s) : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
    c.font = `700 ${big}px ${FONT}`; const cell = c.measureText('0').width, chars = [...t], w = chars.reduce((a, k) => a + (k === ':' ? cell * .55 : cell), 0);
    const bw = Math.min(W - m, w + 100 * u); c.fillStyle = o.color; c.beginPath(); c.roundRect((W - bw) / 2, y - 130 * u, bw, 230 * u, 12 * u); c.fill();
    text(c, o.title, W / 2, y - 80 * u, 32 * u, 600, ink(o.color), bw - 40 * u, 'center');
    let x = (W - w) / 2; for (const k of chars) { const cw = k === ':' ? cell * .55 : cell; text(c, k, x + cw / 2, y + 60 * u, big, 700, ink(o.color), 0, 'center'); x += cw; }
  } else if (o.type === 'clock') {
    const d = new Date(), t = `${pad(d.getHours())}:${pad(d.getMinutes())}`; c.fillStyle = o.color; c.beginPath(); c.roundRect(m, m, 112 * u, 50 * u, 6 * u); c.fill();
    text(c, t, m + 56 * u, m + 37 * u, 34 * u, 600, ink(o.color), 0, 'center');
  } else if (o.type === 'logo') {
    const img = image(o.img); if (img) { const w = W * o.size / 100 * (tall ? 1.6 : 1), hh = w * img.naturalHeight / img.naturalWidth; c.globalAlpha *= o.opacity; c.drawImage(img, /kanan/.test(o.pos) ? W - w - m : m, /bawah/.test(o.pos) ? bottom - hh : m, w, hh); }
  }
  c.restore();
}
