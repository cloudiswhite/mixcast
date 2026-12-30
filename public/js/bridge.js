import { Emitter } from './util.js';
export class Bridge extends Emitter {
  constructor() { super(); this.on_ = false; this.tries = 0; 
    // Dibuka dari bridge sendiri, atau dari web (GitHub Pages) dengan bridge di komputer ini.
    this.hosted = !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(location.origin);
    this.host = this.hosted ? 'localhost:8787' : location.host;
    if (!this.hosted || localStorage.getItem('mixcast.bridge') === '1') this.connect(); }
  // Dari web, Chrome menanyakan izin jaringan lokal, jadi sambungan pertama harus lewat klik.
  pair() { this.tries = 0; clearTimeout(this.timer); this.pairing = true; this.ws?.close(); this.connect(); }
  get online() { return this.on_; }
  connect() {
    const ws = this.ws = new WebSocket(`ws://${this.host}/ws/studio`);
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'hello') { this.on_ = true; this.tries = 0; this.pairing = false; if (this.hosted) localStorage.setItem('mixcast.bridge', '1'); this.info = m; this.emit('online', true); } if (m.t === 'replaced') this.replaced = true; this.emit(m.t, m); };
    ws.onclose = () => { if (this.ws !== ws) return; if (this.on_) { this.on_ = false; this.emit('online', false); } if (this.pairing) { this.pairing = false; this.emit('pair-fail'); return; } if (!this.replaced) this.timer = setTimeout(() => this.connect(), Math.min(5000, 500 * 2 ** this.tries++)); };
  }
  send(m) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
  socket(path) { const w = new WebSocket(`ws://${this.host}${path}`); w.binaryType = 'arraybuffer'; return w; }
}
