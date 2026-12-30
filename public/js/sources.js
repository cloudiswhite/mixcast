import { uid, Emitter, toast } from './util.js';
import { pcmPlayer } from './audio.js';
import { keyed } from './chroma.js';

export const FX = { fit: 'cover', zoom: 1, panX: 0, panY: 0, mirror: false, bright: 1, contrast: 1, sat: 1, key: false, keyColor: '#00b140', keySim: .18, keySmooth: .08, keySpill: .1 };
const S = (x, y, w, h) => ({ x, y, w, h });
// Tiap tata letak punya susunan mendatar dan tegak.
export const LAYOUTS = {
  pip: { label: 'Gambar dalam gambar', n: 2, wide: [S(0, 0, 1, 1), S(.68, .06, .28, .28)], tall: [S(0, 0, 1, 1), S(.54, .08, .4, .22)] },
  side: { label: 'Berdampingan', n: 2, wide: [S(.02, .14, .475, .72), S(.505, .14, .475, .72)], tall: [S(0, 0, 1, .498), S(0, .502, 1, .498)] },
  present: { label: 'Presentasi + pembicara', n: 2, wide: [S(.02, .1, .7, .7), S(.735, .1, .245, .7)], tall: [S(0, .02, 1, .36), S(0, .39, 1, .61)] },
  three: { label: 'Satu besar, dua kecil', n: 3, wide: [S(.02, .06, .63, .88), S(.665, .06, .315, .43), S(.665, .51, .315, .43)], tall: [S(0, 0, 1, .55), S(0, .555, .497, .445), S(.503, .555, .497, .445)] },
  quad: { label: 'Empat kotak', n: 4, wide: [S(0, 0, .498, .497), S(.502, 0, .498, .497), S(0, .503, .498, .497), S(.502, .503, .498, .497)], tall: [S(0, 0, .497, .498), S(.503, 0, .497, .498), S(0, .502, .497, .498), S(.503, .502, .497, .498)] },
};
export const KIND = { camera: 'Kamera', screen: 'Layar', media: 'Media', image: 'Gambar', phone: 'HP', ndi: 'NDI', url: 'Jaringan', layout: 'Tata letak', color: 'Warna', bars: 'Pola uji', mic: 'Mikrofon' };

export class Sources extends Emitter {
  constructor(audio, bridge) {
    super(); this.audio = audio; this.bridge = bridge; this.list = [];
    bridge.on('ingest-ready', m => this.#openNet(m.id));
    bridge.on('ingest-status', ({ status: s }) => { const x = this.get(s.id); if (x) { x.status = s.state; x.error = s.error; this.emit('change'); } });
    bridge.on('online', on => { for (const s of this.list) if (s.kind === 'ndi' || s.kind === 'url') on ? this.#askNet(s) : (s.status = 'retry', s.error = 'Bridge terputus'); this.emit('change'); });
  }
  get(id) { return this.list.find(s => s.id === id); }
  get video() { return this.list.filter(s => s.kind !== 'mic'); }
  #add(s, node) {
    const src = { id: uid(), name: KIND[s.kind], status: 'live', error: '', ...s, fx: { ...FX, ...s.fx } };
    this.list.push(src);
    if (node) this.audio.add(src.id, node, { mode: src.kind === 'mic' ? 'on' : 'afv', ...s.audio });
    this.emit('change'); return src;
  }
  remove(id) {
    const s = this.get(id); if (!s) return;
    this.list = this.list.filter(x => x !== s);
    s.stream?.getTracks().forEach(t => t.stop()); if (s.el?.tagName === 'VIDEO') { s.el.pause(); s.el.srcObject = null; s.el.removeAttribute('src'); }
    if (s.blob) URL.revokeObjectURL(s.blob); s.ws?.close(); s.bitmap?.close?.(); if (s.kind === 'ndi' || s.kind === 'url') this.bridge.send({ t: 'ingest-drop', id });
    for (const l of this.list) if (l.slots) l.slots = l.slots.map(x => x === id ? null : x);
    this.audio.remove(id); this.emit('removed', id); this.emit('change');
  }
  move(id, d) { const i = this.list.findIndex(s => s.id === id), j = i + d; if (j < 0 || j >= this.list.length) return; [this.list[i], this.list[j]] = [this.list[j], this.list[i]]; this.emit('change'); }

  #video(stream) { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; v.srcObject = stream; v.play().catch(() => {}); return v; }
  #ended(src, stream) { stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (this.get(src.id) && src.stream === stream) { src.status = 'error'; src.error = src.kind === 'screen' ? 'Berbagi layar dihentikan' : 'Perangkat terputus'; this.emit('change'); } }); }
  #node(stream) { return stream?.getAudioTracks().length ? this.audio.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())) : null; }

  async camera({ deviceId, audioId, height = 1080, fps = 30, ...rest }) {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, height: { ideal: height }, width: { ideal: height * 16 / 9 }, frameRate: { ideal: fps } },
      audio: audioId ? { deviceId: { exact: audioId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false });
    const s = this.#add({ name: stream.getVideoTracks()[0].label || 'Kamera', ...rest, kind: 'camera', opts: { deviceId, audioId, height, fps }, stream, el: this.#video(stream) }, this.#node(stream));
    this.#ended(s, stream); return s;
  }
  async mic({ audioId, voice, ...rest }) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: audioId ? { exact: audioId } : undefined, echoCancellation: !!voice, noiseSuppression: !!voice, autoGainControl: false } });
    return this.#add({ name: stream.getAudioTracks()[0].label || 'Mikrofon', ...rest, kind: 'mic', opts: { audioId, voice }, stream }, this.#node(stream));
  }
  async screen({ name, app } = {}) {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false }, systemAudio: 'include', surfaceSwitching: 'include', selfBrowserSurface: 'exclude' });
    const s = this.#add({ kind: 'screen', name: name || 'Layar', app, stream, el: this.#video(stream), fx: { fit: 'blur' } }, this.#node(stream));
    this.#ended(s, stream); return s;
  }
  file(f) {
    const blob = URL.createObjectURL(f), name = f.name.replace(/\.[^.]+$/, '');
    if (f.type.startsWith('image/')) { const el = new Image(); el.src = blob; return this.#add({ kind: 'image', name, blob, el, fx: { fit: 'blur' } }); }
    if (!/^(video|audio)\//.test(f.type)) { toast(`${f.name}: format tidak didukung`, true); return null; }
    const v = document.createElement('video'); v.playsInline = true; v.loop = true; v.src = blob;
    const s = this.#add({ kind: 'media', name, blob, el: v, fx: { fit: 'blur' }, restart: true }, this.audio.ctx.createMediaElementSource(v));
    v.onerror = () => { s.status = 'error'; s.error = 'File tidak bisa diputar'; this.emit('change'); }; return s;
  }
  phone(device, name, stream) {
    let s = this.list.find(x => x.kind === 'phone' && x.device === device);
    if (!s) s = this.#add({ kind: 'phone', name: name || `HP ${this.list.filter(x => x.kind === 'phone').length + 1}`, device });
    s.stream = stream; s.el = this.#video(stream); s.status = 'live'; s.error = '';
    const n = this.#node(stream); if (n) this.audio.ch.has(s.id) ? this.audio.input(s.id, n) : this.audio.add(s.id, n, { mode: 'off' });
    this.emit('change'); return s;
  }
  net(kind, { url, listen, ...rest }) {
    const pcm = pcmPlayer(this.audio.ctx);
    const s = this.#add({ name: kind === 'ndi' ? url : 'Sumber jaringan', ...rest, kind, opts: { url, listen }, pcm, status: 'connecting' }, pcm.node);
    this.#askNet(s); return s;
  }
  #askNet(s) { this.bridge.send({ t: 'ingest', id: s.id, kind: s.kind, ...s.opts }); }
  #openNet(id) {
    const s = this.get(id); if (!s) return;
    s.ws?.close(); const ws = s.ws = this.bridge.socket('/ws/source?id=' + encodeURIComponent(id)); let busy = false;
    ws.onmessage = async e => {
      const type = new Uint8Array(e.data, 0, 1)[0];
      if (type === 2) return s.pcm.push(e.data.slice(4));
      if (busy) return; busy = true;
      try { const b = await createImageBitmap(new Blob([new Uint8Array(e.data, 4)], { type: 'image/jpeg' })); s.bitmap?.close(); s.bitmap = b; } catch {} busy = false;
    };
  }
  layout(preset, slots, rest = {}) { return this.#add({ kind: 'layout', name: LAYOUTS[preset].label, bg: '#12161b', ...rest, preset, slots }); }
  color(color, rest = {}) { return this.#add({ kind: 'color', name: 'Warna', ...rest, color }); }
  bars(rest = {}) { return this.#add({ kind: 'bars', name: 'Pola uji', ...rest }); }

  save() {
    return this.list.filter(s => ['camera', 'mic', 'ndi', 'url', 'layout', 'color', 'bars'].includes(s.kind)).map(s => { const a = this.audio.ch.get(s.id);
      return { id: s.id, kind: s.kind, name: s.name, fx: s.fx, opts: s.opts, preset: s.preset, slots: s.slots, bg: s.bg, color: s.color, audio: a && { vol: a.vol, mode: a.mode, delay: a.delay } }; });
  }
  async restore(items) {
    const lost = [];
    for (const { opts, kind, preset, slots, color, ...rest } of items) {
      try {
        if (kind === 'camera') await this.camera({ ...rest, ...opts }); else if (kind === 'mic') await this.mic({ ...rest, ...opts });
        else if (kind === 'ndi' || kind === 'url') this.net(kind, { ...rest, ...opts }); else if (kind === 'layout' && LAYOUTS[preset]) this.layout(preset, slots, rest);
        else if (kind === 'color') this.color(color, rest); else if (kind === 'bars') this.bars(rest);
      } catch { lost.push(rest.name); }
    }
    if (lost.length) toast('Tidak bisa dibuka lagi: ' + lost.join(', '), true);
  }

  picture(s) {
    if (s.bitmap) return [s.bitmap, s.bitmap.width, s.bitmap.height];
    const e = s.el; if (!e || s.status === 'error') return null;
    if (e.tagName === 'VIDEO') return e.readyState >= 2 && e.videoWidth ? [e, e.videoWidth, e.videoHeight] : null;
    return e.complete && e.naturalWidth ? [e, e.naturalWidth, e.naturalHeight] : null;
  }
  draw(c, s, x, y, w, h, now, depth = 0) {
    if (!s) return;
    if (s.kind === 'color') { c.fillStyle = s.color; c.fillRect(x, y, w, h); return; }
    if (s.kind === 'bars') return bars(c, x, y, w, h, now);
    if (s.kind === 'layout') {
      c.fillStyle = s.bg; c.fillRect(x, y, w, h); if (depth > 1) return;
      LAYOUTS[s.preset][h > w ? 'tall' : 'wide'].forEach((r, i) => this.draw(c, this.get(s.slots[i]), x + r.x * w, y + r.y * h, r.w * w, r.h * h, now, depth + 1)); return;
    }
    const pic = this.picture(s); if (!pic) return;
    let [img, iw, ih] = pic; const f = s.fx;
    if (f.key) img = keyed(s, img, iw, ih, f, now, this.maxKey || 1280), iw = img.width || iw, ih = img.height || ih;
    if (f.fit === 'blur' && Math.abs(iw / ih - w / h) > .02) { // gambar mungil yang dibesarkan: latar buram tanpa filter mahal
      const b = s.blur ||= Object.assign(document.createElement('canvas'), { width: 20, height: 20 }), g = s.blurCtx ||= b.getContext('2d', { alpha: false });
      g.drawImage(img, 0, 0, 20, 20); const z = Math.max(w / iw, h / ih), bw = iw * z, bh = ih * z;
      c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); c.imageSmoothingQuality = 'high'; c.drawImage(b, x + (w - bw) / 2, y + (h - bh) / 2, bw, bh); c.fillStyle = 'rgba(0,0,0,.4)'; c.fillRect(x, y, w, h); c.restore();
    }
    const k = Math[f.fit === 'cover' ? 'max' : 'min'](w / iw, h / ih) * f.zoom, dw = iw * k, dh = ih * k;
    const dx = x + (w - dw) / 2 + f.panX * Math.abs(dw - w) / 2, dy = y + (h - dh) / 2 + f.panY * Math.abs(dh - h) / 2;
    c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip();
    if (f.bright !== 1 || f.contrast !== 1 || f.sat !== 1) c.filter = `brightness(${f.bright}) contrast(${f.contrast}) saturate(${f.sat})`;
    if (f.mirror) { c.translate(x * 2 + w, 0); c.scale(-1, 1); }
    c.drawImage(img, dx, dy, dw, dh); c.restore();
  }
}
const BAR = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
function bars(c, x, y, w, h, now) {
  BAR.forEach((k, i) => { c.fillStyle = k; c.fillRect(Math.floor(x + i * w / 7), y, Math.ceil(w / 7) + 1, h * .75); });
  const g = c.createLinearGradient(x, 0, x + w, 0); g.addColorStop(0, '#000'); g.addColorStop(1, '#fff'); c.fillStyle = g; c.fillRect(x, y + h * .75, w, h * .25);
  c.fillStyle = '#fff'; c.fillRect(x + (now / 2000 % 1) * w, y + h * .7, Math.max(2, w * .006), h * .05);
}
